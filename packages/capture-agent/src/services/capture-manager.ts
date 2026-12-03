/**
 * Owns all captures, on every platform. Guarantees one collector per device,
 * restores Android log tags left behind by a previous agent process, and stops
 * everything on shutdown. It only sees the DeviceCapture contract; adb and
 * Apple tooling stay in their adapters.
 */
import type { AgentNotification, CaptureStatus, CaptureStatusInfo, IosDebugModeStatus, IosLaunchResult, Platform } from "@ga4md/event-engine";
import { cmd, DEBUG_PROP, FA_TAGS, locateAdb, type Adb } from "../adb/adb.ts";
import { parseAdbDevices } from "../adb/devices.ts";
import type { ResolverTiming } from "../adapters/ios/attribution.ts";
import { listIosDevices, parseDevicectlDevices, parseUdids, type IosDeviceListing } from "../adapters/ios/devices.ts";
import { IOS_DEBUG_DESCRIPTION, IosCapture, launchApp, observedDebug, type IosCaptureOptions } from "../adapters/ios/ios-capture.ts";
import { devicectlDisplay, iosCmd, type IosLaunchArgument, type IosToolbox } from "../adapters/ios/tools.ts";
import type { DeviceCapture } from "../adapters/types.ts";
import type { Repository } from "../db/repository.ts";
import { AndroidCapture, CaptureError, type CaptureOptions, type CaptureTiming, type StopReport } from "./android-capture.ts";

export type AnyCaptureOptions = CaptureOptions | IosCaptureOptions;

export const DEBUG_MODE_DESCRIPTION =
  "Firebase Analytics debug mode (adb shell setprop debug.firebase.analytics.app <package>) makes the app's SDK upload events " +
  "immediately and mark them as debug events, so the Play services log prints typed upload dumps within seconds. " +
  "On a production build it sends debug_mode events to the PRODUCTION GA4 property, and those events still land in the BigQuery export. " +
  "It persists on the device until it is disabled (adb shell setprop debug.firebase.analytics.app .none.). " +
  "It is not needed to capture events: verbose logging alone shows every event in real time.";

export interface ManagerDeps {
  makeAdb: (path: string) => Adb;
  findAdb?: () => string | null;
  repo: Repository;
  timing?: Partial<CaptureTiming>;
  cleanupPollMs?: number;
  /** Apple device tooling. Absent: iOS support is off (no iOS devices are listed). */
  ios?: IosToolbox;
  resolverTiming?: Partial<ResolverTiming>;
  /** Receives event, diagnostic and capture-state notifications (the WebSocket hub listens here). */
  notify?: (n: AgentNotification) => void;
  log?: (msg: string) => void;
}

export class CaptureManager {
  private readonly captures = new Map<string, DeviceCapture>();
  /** Last capture that ended on each device, so a failure stays visible after it leaves `captures`. */
  private readonly ended = new Map<string, CaptureStatusInfo>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly deps: ManagerDeps;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private readonly log: (msg: string) => void;

  constructor(deps: ManagerDeps) {
    this.deps = deps;
    this.log = deps.log ?? (() => {});
  }

  adb(): Adb {
    const path = (this.deps.findAdb ?? (() => locateAdb()))();
    if (!path) throw new CaptureError("adb_missing", 503, "adb was not found. Install Android platform-tools or set GA4MD_ADB.");
    return this.deps.makeAdb(path);
  }

  /** Call once at agent start: sessions left active by a crashed agent may have left log tags VERBOSE. */
  recoverOrphans() {
    const orphans = this.deps.repo.abortOrphanedSessions(new Date().toISOString());
    for (const o of orphans) this.log(`session ${o.id} on ${o.device_id} was left ${o.status} by a previous agent; marked aborted, log tags will be restored`);
    this.scheduleCleanup(0);
  }

  get iosTools(): IosToolbox | null {
    return this.deps.ios ?? null;
  }

  /** Which platform a device id belongs to: a running capture's, else iOS if an iPhone with that UDID is on USB. */
  async platformOf(deviceId: string): Promise<Platform> {
    const c = this.captures.get(deviceId);
    if (c) return c.platform;
    const tb = this.deps.ios;
    if (!tb) return "android";
    const r = await tb.run("idevice_id", iosCmd.listUdids(), { timeoutMs: 5_000 });
    return r.code === 0 && parseUdids(r.stdout).includes(deviceId) ? "ios" : "android";
  }

  async listIos(): Promise<IosDeviceListing | null> {
    return this.deps.ios ? listIosDevices(this.deps.ios) : null;
  }

  start(opts: AnyCaptureOptions): Promise<DeviceCapture> {
    const existing = this.captures.get(opts.serial);
    if (existing || this.starting.has(opts.serial)) {
      return Promise.reject(
        new CaptureError("capture_already_running", 409, `a capture is already running on ${opts.serial}`, existing ? { sessionId: existing.sessionId } : undefined),
      );
    }
    // Reserve the device synchronously, before any await, so two concurrent requests cannot both start.
    const p = this.startInner(opts);
    this.starting.set(opts.serial, p.then(() => {}, () => {}));
    return p.finally(() => this.starting.delete(opts.serial));
  }

  private onCaptureChange = (c: DeviceCapture) => {
    if (c.state === "stopped" || c.state === "failed") {
      if (this.captures.get(c.serial) === c) this.captures.delete(c.serial);
      this.ended.set(c.serial, c.status());
      this.scheduleCleanup(0);
    }
    this.publishStatus();
  };

  private async startInner(opts: AnyCaptureOptions): Promise<DeviceCapture> {
    if (opts.platform === "ios") {
      const tb = this.deps.ios;
      if (!tb) throw new CaptureError("ios_unsupported", 501, "iOS support is not enabled in this agent");
      const capture = new IosCapture({
        tb, repo: this.deps.repo, options: opts, timing: this.deps.timing, resolverTiming: this.deps.resolverTiming,
        notify: this.deps.notify, onChange: this.onCaptureChange,
      });
      this.captures.set(opts.serial, capture);
      try {
        await capture.start();
        return capture;
      } catch (e) {
        if (this.captures.get(opts.serial) === capture) this.captures.delete(opts.serial);
        throw e;
      }
    }
    const adb = this.adb();
    // Restore anything an earlier crashed agent left on this device before reading "before" values.
    await this.runCleanups(adb, opts.serial);
    const capture = new AndroidCapture({
      adb,
      repo: this.deps.repo,
      options: opts,
      timing: this.deps.timing,
      notify: this.deps.notify,
      onChange: this.onCaptureChange,
    });
    this.captures.set(opts.serial, capture);
    try {
      await capture.start();
      return capture;
    } catch (e) {
      if (this.captures.get(opts.serial) === capture) this.captures.delete(opts.serial);
      throw e;
    }
  }

  async stop(serial: string, reason = "user_requested"): Promise<StopReport> {
    await this.starting.get(serial);
    const c = this.captures.get(serial);
    if (!c) throw new CaptureError("no_capture", 404, `no capture is running on ${serial}`);
    return c.stop(reason);
  }

  get(serial: string) {
    return this.captures.get(serial);
  }

  isSessionActive(sessionId: string) {
    return [...this.captures.values()].some((c) => c.sessionId === sessionId);
  }

  /** Sends `capture.status` to listeners. Never throws. */
  publishStatus() {
    if (!this.deps.notify) return;
    try {
      this.deps.notify({ type: "capture.status", payload: this.status() });
    } catch (e) {
      this.log(`status notification failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  status(): CaptureStatus {
    return {
      captures: [...this.captures.values()].map((c) => c.status()),
      ended: [...this.ended.values()],
      pendingCleanups: this.deps.repo.pendingCleanups().map((s) => ({
        sessionId: s.id,
        deviceId: s.device_id,
        reason: "Firebase log tags may still be VERBOSE on this device; they are restored automatically when it is connected",
        manualCommands: FA_TAGS.map((t) => `adb -s ${s.device_id} shell setprop ${t} '""'`),
      })),
    };
  }

  async stopAll(reason: string): Promise<StopReport[]> {
    if (this.cleanupTimer) clearTimeout(this.cleanupTimer);
    this.cleanupTimer = null;
    await Promise.all(this.starting.values());
    return Promise.all([...this.captures.values()].map((c) => c.stop(reason)));
  }

  killAllNow() {
    for (const c of this.captures.values()) c.killNow();
  }

  // --- debug mode (explicit opt-in only) --------------------------------------

  async debugModeStatus(serial: string) {
    const v = (await this.adb().run(cmd.getprop(serial, DEBUG_PROP))).stdout.trim();
    return { property: DEBUG_PROP, value: v, enabledFor: v === "" || v === ".none." ? null : v, description: DEBUG_MODE_DESCRIPTION };
  }

  async enableDebugMode(serial: string, packageName: string) {
    const adb = this.adb();
    await adb.run(cmd.enableDebug(serial, packageName));
    const after = await this.debugModeStatus(serial);
    if (after.enabledFor !== packageName) throw new CaptureError("setprop_failed", 500, `debug mode not set: property is "${after.value}"`);
    return after;
  }

  async disableDebugMode(serial: string) {
    await this.adb().run(cmd.disableDebug(serial));
    const after = await this.debugModeStatus(serial);
    if (after.enabledFor !== null) throw new CaptureError("setprop_failed", 500, `debug mode still set: property is "${after.value}"`);
    return after;
  }

  // --- iOS debug mode: observed from the log; changed only by relaunching (explicit opt-in) ---------

  private async iosDevice(udid: string) {
    const tb = this.deps.ios;
    if (!tb) throw new CaptureError("ios_unsupported", 501, "iOS support is not enabled in this agent");
    const avail = await tb.devicectlAvailability();
    let devicectlId: string | null = null;
    let developerMode: string | null = null;
    if (avail.available) {
      const d = parseDevicectlDevices((await tb.devicectl(iosCmd.listDevices(), { timeoutMs: 15_000 })).json).find((x) => x.udid === udid);
      devicectlId = d?.identifier ?? null;
      developerMode = d?.developerModeStatus ?? null;
    }
    return { tb, avail, devicectlId, developerMode };
  }

  /** The target's debug state in the running capture, else the last ended one on this device. */
  private observedFor(udid: string, bundleId: string | null) {
    const running = this.captures.get(udid);
    const info = running?.platform === "ios" ? running.status() : this.ended.get(udid);
    const pick = bundleId ?? info?.packageName ?? null;
    if (info?.ios && pick && info.packageName === pick) return observedDebug(info.ios.processes, pick);
    return {
      state: "unknown" as const, pid: null, at: null,
      detail: "iOS has no setting to read: debug mode is only visible in the log. Start a capture and open the app (or relaunch it with debug mode) to see it.",
    };
  }

  async iosDebugModeStatus(udid: string, bundleId: string | null): Promise<IosDebugModeStatus> {
    const { avail, devicectlId, developerMode } = await this.iosDevice(udid);
    const cannot = !avail.available
      ? avail.explanation
      : !devicectlId
        ? "devicectl does not list this iPhone (is it connected and trusted?)"
        : developerMode !== "enabled"
          ? "Developer Mode is not enabled on the iPhone (Settings › Privacy & Security › Developer Mode, then restart the phone)."
          : null;
    const b = bundleId ?? "<bundle-id>";
    const id = devicectlId ?? "<device>";
    return {
      platform: "ios",
      bundleId,
      observed: this.observedFor(udid, bundleId),
      // Device-level: the UI checks the bundle id it would send.
      canLaunch: cannot === null,
      cannotLaunchReason: cannot,
      description: IOS_DEBUG_DESCRIPTION,
      commands: {
        enable: [devicectlDisplay(["device", "process", "launch", "--terminate-existing", "--device", id, b, "--", "-FIRDebugEnabled"], avail)],
        disableOnce: [devicectlDisplay(["device", "process", "launch", "--terminate-existing", "--device", id, b, "--", "-FIRDebugDisabled"], avail)],
      },
    };
  }

  /** Relaunches the app with -FIRDebugEnabled or (once) -FIRDebugDisabled. Terminates the running app. */
  async iosLaunch(udid: string, bundleId: string, arg: IosLaunchArgument): Promise<IosLaunchResult> {
    const running = this.captures.get(udid);
    let res: { pid: number | null; executable: string | null; command: string[]; output: string };
    if (running instanceof IosCapture && running.packageName === bundleId && running.state === "running") {
      // Through the capture, so the new pid is attributed as launch_pid at once.
      res = await running.launch(arg);
    } else {
      const { tb, avail, devicectlId, developerMode } = await this.iosDevice(udid);
      if (!avail.available || !devicectlId) throw new CaptureError("devicectl_unavailable", 409, `cannot relaunch the app: ${avail.available ? "devicectl does not list this iPhone" : avail.explanation}`);
      if (developerMode !== "enabled") throw new CaptureError("developer_mode_disabled", 409, "cannot relaunch the app: Developer Mode is not enabled on the iPhone");
      const r = await launchApp(tb, avail, devicectlId, bundleId, arg);
      if (!r.ok) throw new CaptureError("launch_failed", 502, `devicectl could not launch ${bundleId}: ${r.output}`);
      res = { pid: r.pid, executable: r.executable, command: r.command, output: r.output };
      this.log(`launched ${bundleId} with ${arg} (pid ${r.pid ?? "?"}) on ${udid}`);
    }
    this.publishStatus();
    return { launch: { bundleId, argument: arg, ...res }, debugMode: await this.iosDebugModeStatus(udid, bundleId) };
  }

  // --- pending tag restores -------------------------------------------------

  private scheduleCleanup(delay: number) {
    if (this.cleanupTimer) return;
    if (this.deps.repo.pendingCleanups().length === 0) return;
    this.cleanupTimer = setTimeout(async () => {
      this.cleanupTimer = null;
      try {
        const path = (this.deps.findAdb ?? (() => locateAdb()))();
        if (path) await this.runCleanups(this.deps.makeAdb(path));
      } catch (e) {
        this.log(`cleanup failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      this.scheduleCleanup(this.deps.cleanupPollMs ?? 5_000);
    }, delay);
  }

  private async runCleanups(adb: Adb, onlySerial?: string) {
    const pending = this.deps.repo.pendingCleanups().filter((s) => !onlySerial || s.device_id === onlySerial);
    if (pending.length === 0) return;
    const res = await adb.run(cmd.devices(), { timeoutMs: 10_000 });
    const connected = new Set(parseAdbDevices(res.stdout).filter((d) => d.state === "connected").map((d) => d.serial));
    for (const s of pending) {
      if (!connected.has(s.device_id) || this.captures.has(s.device_id)) continue;
      for (const t of FA_TAGS) await adb.run(cmd.clearTag(s.device_id, t));
      const after: Record<string, string> = {};
      for (const t of FA_TAGS) after[t] = (await adb.run(cmd.getprop(s.device_id, t))).stdout.trim();
      if (Object.values(after).every((v) => v === "")) {
        this.deps.repo.markCleanupDone(s.id, after);
        this.log(`restored Firebase log tags on ${s.device_id} (session ${s.id})`);
      }
    }
  }
}
