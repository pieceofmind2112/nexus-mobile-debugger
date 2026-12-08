/**
 * One capture on one iPhone: `idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics -x`,
 * pid attribution through devicectl, optional relaunch with -FIRDebugEnabled,
 * disconnect / unexpected-exit handling. An iOS capture changes nothing on the
 * device by itself; only the opt-in relaunch does (it turns on Firebase debug
 * mode in the app, which persists).
 *
 * Disconnects: the syslog relay sends only records logged while a connection
 * is open (there is no `logcat -T` equivalent), so records logged while the
 * phone was unplugged are lost. Each gap is recorded as a diagnostic. Records
 * are never de-duplicated across connections, and never by timestamp.
 */
import {
  IosBundleIdSchema,
  IOS_PARSER_VERSION,
  type AgentNotification,
  type CaptureStatusInfo,
  type DevicectlAvailability,
  type IngestCounts,
  type IosCaptureMode,
  type IosObservedDebug,
  type IosProcessInfo,
  type StopReport,
  type SyslogClock,
} from "@nexus-mobile/event-engine";
import { newId, type Repository, type SessionStatus } from "../../db/repository.ts";
import { ChildCollector } from "../collector.ts";
import { CaptureError, DEFAULT_TIMING, type CaptureTiming, type DeviceCapture } from "../types.ts";
import { checkCanPause, checkCanResume, PauseGate } from "../pause.ts";
import { PidResolver, type ResolverTiming } from "./attribution.ts";
import { parseDevicectlApps, parseDevicectlDevices, parseLaunchResult, parseUdids, trustFrom, type InstalledApp } from "./devices.ts";
import { IosIngest } from "./ios-ingest.ts";
import { devicectlDisplay, iosCmd, type IosLaunchArgument, type IosToolbox } from "./tools.ts";

export interface IosCaptureOptions {
  platform: "ios";
  serial: string;
  /** Bundle id. */
  packageName: string;
  mode: IosCaptureMode;
  /** Required for mode "launch_debug". */
  acknowledgeProductionImpact?: boolean;
}

export const IOS_DEBUG_DESCRIPTION =
  "iOS logs Firebase Analytics events ONLY while the app is in Firebase debug mode. " +
  "Debug mode is a launch argument (-FIRDebugEnabled): the agent relaunches the app with it via devicectl (Developer Mode required), which terminates the running app. " +
  "Debug mode sends debug_mode events to the app's PRODUCTION GA4 property (they appear in DebugView and still land in the BigQuery export), and it persists in the app. " +
  "On Firebase iOS SDK 12.12.0, -FIRDebugDisabled turns it off for that one launch only: the next plain launch is back in debug mode. " +
  "The agent cannot turn it off permanently.";

/** What the log says about debug mode for the target app's latest launch. */
export function observedDebug(processes: readonly IosProcessInfo[], bundleId: string): IosObservedDebug {
  const mine = processes.filter((p) => p.bundleId === bundleId);
  const latest = mine.at(-1);
  if (!latest) {
    return { state: "unknown", pid: null, at: null, detail: `No launch of ${bundleId} has been seen in this capture yet. Open the app (or relaunch it with debug mode) while capturing.` };
  }
  if (latest.debugLogging === false) {
    return { state: "off", pid: latest.pid, at: latest.firstSeenAt, detail: `pid ${latest.pid} started with debug logging OFF (I-ACS023008): it logs no events. Relaunch with -FIRDebugEnabled to capture.` };
  }
  if (latest.debugLogging === true || latest.debugModeMarked) {
    return {
      state: "on", pid: latest.pid, at: latest.firstSeenAt,
      detail: latest.debugModeMarked
        ? `pid ${latest.pid} marks its events debug + real-time (I-ACS023073): debug mode is on and its events go to the production GA4 property as debug_mode events.`
        : `pid ${latest.pid} started with debug logging on (I-ACS023009).`,
    };
  }
  return { state: "unknown", pid: latest.pid, at: latest.firstSeenAt, detail: `pid ${latest.pid} has not printed its debug state (the SDK prints it at launch, and marks events only in debug mode).` };
}

export class IosCapture implements DeviceCapture {
  readonly platform = "ios" as const;
  readonly sessionId = newId("ses");
  readonly serial: string;
  readonly packageName: string;
  state: SessionStatus = "starting";
  private readonly tb: IosToolbox;
  private readonly repo: Repository;
  private readonly opts: IosCaptureOptions;
  private readonly timing: CaptureTiming;
  private readonly resolverTiming?: Partial<ResolverTiming>;
  private readonly onChange: (c: IosCapture) => void;
  private readonly notify?: (n: AgentNotification) => void;
  private ingest: IosIngest | null = null;
  private resolver: PidResolver | null = null;
  private collector: ChildCollector | null = null;
  private devicectl: DevicectlAvailability | null = null;
  private devicectlId: string | null = null;
  private startedAt = new Date().toISOString();
  private collectorCommand: string[] = [];
  private restartTimes: number[] = [];
  private restarts = 0;
  private gaps = 0;
  private launchedPid: number | null = null;
  private lastError: string | null = null;
  private stderrTail = "";
  private timer: NodeJS.Timeout | null = null;
  private stopping: Promise<StopReport> | null = null;
  /** Milestone 7: drops lines while paused. */
  private readonly gate = new PauseGate();
  /** A pause or resume in progress. */
  private transition: Promise<unknown> | null = null;

  constructor(deps: {
    tb: IosToolbox;
    repo: Repository;
    options: IosCaptureOptions;
    timing?: Partial<CaptureTiming>;
    resolverTiming?: Partial<ResolverTiming>;
    onChange?: (c: IosCapture) => void;
    notify?: (n: AgentNotification) => void;
  }) {
    this.tb = deps.tb;
    this.repo = deps.repo;
    this.opts = deps.options;
    this.serial = deps.options.serial;
    this.packageName = deps.options.packageName;
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.resolverTiming = deps.resolverTiming;
    this.onChange = deps.onChange ?? (() => {});
    this.notify = deps.notify;
  }

  // --- start -----------------------------------------------------------------

  async start(): Promise<void> {
    const { serial: udid, packageName: bundleId } = this;
    const bundle = IosBundleIdSchema.safeParse(bundleId);
    if (!bundle.success) throw new CaptureError("invalid_bundle_id", 400, `${JSON.stringify(bundleId)} is not a bundle ID`);
    const tools = await this.tb.tools();
    if (!tools.idevicesyslog || !tools.ideviceId || !tools.idevicepair) {
      throw new CaptureError("ios_tools_missing", 503, "libimobiledevice was not found (idevicesyslog, idevice_id, idevicepair). Install it: brew install libimobiledevice");
    }
    if (!(await this.deviceListed())) throw new CaptureError("device_not_ready", 409, `iPhone ${udid} is not connected over USB`);
    const trust = trustFrom(await this.tb.run("idevicepair", iosCmd.validatePairing(udid), { timeoutMs: 10_000 }));
    if (trust.trust !== "trusted") {
      throw new CaptureError("device_not_ready", 409, `iPhone ${udid} is not trusted by this Mac: unlock it and tap Trust. (${trust.detail})`, { trust });
    }

    // devicectl: Developer Mode, the app's installation and version, and the data attribution needs.
    this.devicectl = await this.tb.devicectlAvailability();
    let developerMode: string | null = null;
    let apps: InstalledApp[] | null = null;
    let marketingName: string | null = null;
    if (this.devicectl.available) {
      const list = await this.tb.devicectl(iosCmd.listDevices(), { timeoutMs: 15_000 });
      const dc = parseDevicectlDevices(list.json).find((d) => d.udid === udid);
      if (dc) {
        this.devicectlId = dc.identifier;
        developerMode = dc.developerModeStatus;
        marketingName = dc.marketingName;
        const a = await this.tb.devicectl(iosCmd.apps(dc.identifier), { timeoutMs: 30_000 });
        const parsed = parseDevicectlApps(a.json);
        if (a.outcome === "success" && parsed.length > 0) apps = parsed;
      }
    }
    const app = apps?.find((x) => x.bundleId === bundleId) ?? null;
    if (apps && !app) throw new CaptureError("app_not_installed", 404, `${bundleId} is not installed on this iPhone (devicectl device info apps --include-all-apps)`);
    if (this.opts.mode === "launch_debug") {
      if (!this.opts.acknowledgeProductionImpact) {
        throw new CaptureError("acknowledgement_required", 400, "Relaunching with debug mode is an explicit opt-in. Send acknowledgeProductionImpact: true after showing the user what it does.", { description: IOS_DEBUG_DESCRIPTION });
      }
      if (!this.devicectlId || !this.devicectl.available) throw new CaptureError("devicectl_unavailable", 409, `cannot relaunch the app: ${this.devicectl.explanation}`);
      if (developerMode !== "enabled") throw new CaptureError("developer_mode_disabled", 409, "cannot relaunch the app: Developer Mode is not enabled on the iPhone (Settings › Privacy & Security › Developer Mode)");
    }

    const [type, ver] = await Promise.all([
      this.tb.run("ideviceinfo", iosCmd.deviceInfoKey(udid, "ProductType"), { timeoutMs: 5_000 }),
      this.tb.run("ideviceinfo", iosCmd.deviceInfoKey(udid, "ProductVersion"), { timeoutMs: 5_000 }),
    ]);
    const productType = type.code === 0 ? type.stdout.trim() : "";
    const osVersion = ver.code === 0 && ver.stdout.trim() ? `iOS ${ver.stdout.trim()}` : undefined;
    const model = marketingName ? `${marketingName}${productType ? ` (${productType})` : ""}` : productType || undefined;
    const clock = await this.readClock();

    const now = new Date().toISOString();
    this.startedAt = now;
    this.collectorCommand = [tools.idevicesyslog, ...iosCmd.syslog(udid)];
    this.repo.upsertDevice({ id: udid, platform: "ios", model, osVersion }, now);
    this.repo.createSession({
      id: this.sessionId, deviceId: udid, platform: "ios", appIdentifier: bundleId, appVersion: app?.version ?? undefined, appVersionCode: app?.bundleVersion ?? undefined,
      androidUser: null, startedAt: now, deviceStartEpochMs: clock.source === "device_clock" ? clock.referenceEpochMs : null,
      collectorCommand: this.collectorCommand, parserVersion: IOS_PARSER_VERSION, logTagsBefore: null, captureMode: this.opts.mode,
      platformDetails: {
        idevicesyslogVersion: tools.idevicesyslog ? tools.version : null,
        devicectlVersion: this.devicectl.version, developerDir: this.devicectl.developerDir, devicectlHow: this.devicectl.how,
        devicectlId: this.devicectlId, developerMode, appInstalledCheck: apps ? "devicectl" : "not_checked",
        appBuiltByDeveloper: app?.builtByDeveloper ?? null,
        clock: { source: clock.source, referenceEpochMs: clock.referenceEpochMs, utcOffsetMinutes: clock.utcOffsetMinutes },
      },
    });
    const device = { id: udid, ...(model ? { model } : {}), ...(osVersion ? { osVersion } : {}) };
    this.resolver = new PidResolver({
      tb: this.tb, devicectlId: this.devicectlId, apps,
      unavailableReason: this.devicectl.available ? "devicectl does not list this iPhone" : "devicectl is not available, so pids cannot be resolved to apps",
      onResolved: (pids) => {
        try {
          this.ingest?.release(pids);
        } catch (e) {
          this.lastError = `attribution failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
      timing: this.resolverTiming,
    });
    this.ingest = new IosIngest(
      this.repo,
      {
        sessionId: this.sessionId, bundleId, device,
        app: { packageName: bundleId, ...(app?.version ? { versionName: app.version } : {}), ...(app?.bundleVersion ? { versionCode: app.bundleVersion } : {}) },
        clock,
      },
      this.resolver,
      this.notify,
    );
    const ing = this.ingest;
    ing.agentDiagnostic("ios_capture_started", "info",
      `mode ${this.opts.mode}; device clock ${clock.source === "device_clock" ? "read from the iPhone" : "not readable, host clock used"} (UTC offset ${clock.utcOffsetMinutes} min): syslog headers have no year or zone, so both are inferred`);
    if (!this.devicectl.available) {
      ing.agentDiagnostic("devicectl_unavailable", "warning", `${this.devicectl.explanation} Every event will be marked "ambiguous": the log alone cannot say which app logged it.`);
    } else if (!this.devicectlId) {
      ing.agentDiagnostic("devicectl_device_missing", "warning", "devicectl does not list this iPhone, so pids cannot be resolved: events will be marked ambiguous");
    }
    if (!apps) ing.agentDiagnostic("app_not_checked", "warning", `could not check that ${bundleId} is installed (devicectl unavailable)`);

    try {
      this.spawnCollector();
      if (this.opts.mode === "launch_debug") await this.launch("-FIRDebugEnabled");
      else {
        ing.agentDiagnostic("stream_only", "info",
          "stream only: the app was not relaunched. Events appear only if the app is already in Firebase debug mode; the agent reports its debug state when the log shows it.");
      }
      this.setState("running");
    } catch (e) {
      await this.shutdownInternal("failed", `start failed: ${e instanceof Error ? e.message : String(e)}`);
      throw e instanceof CaptureError ? e : new CaptureError("start_failed", 500, String(e instanceof Error ? e.message : e));
    }
  }

  /** Device clock and zone through lockdown; host clock as a fallback. */
  private async readClock(): Promise<SyslogClock> {
    const [t, z] = await Promise.all([
      this.tb.run("ideviceinfo", iosCmd.deviceInfoKey(this.serial, "TimeIntervalSince1970"), { timeoutMs: 5_000 }),
      this.tb.run("ideviceinfo", iosCmd.deviceInfoKey(this.serial, "TimeZoneOffsetFromUTC"), { timeoutMs: 5_000 }),
    ]);
    const secs = Number(t.stdout.trim());
    const off = Number(z.stdout.trim());
    if (t.code === 0 && z.code === 0 && Number.isFinite(secs) && secs > 1e9 && Number.isInteger(off) && Math.abs(off) <= 14 * 3600) {
      return { referenceEpochMs: Math.round(secs * 1000), utcOffsetMinutes: Math.round(off / 60), source: "device_clock" };
    }
    return { referenceEpochMs: Date.now(), utcOffsetMinutes: -new Date().getTimezoneOffset(), source: "host_clock" };
  }

  // --- relaunch (opt-in) --------------------------------------------------------

  /**
   * `devicectl device process launch --terminate-existing … <bundle> -- <arg>`.
   * Used for mode launch_debug and the debug-mode actions.
   */
  async launch(arg: IosLaunchArgument): Promise<{ pid: number | null; executable: string | null; command: string[]; output: string }> {
    if (!this.devicectlId || !this.devicectl?.available) throw new CaptureError("devicectl_unavailable", 409, "devicectl is not available for this iPhone");
    const res = await launchApp(this.tb, this.devicectl, this.devicectlId, this.packageName, arg);
    const at = new Date().toISOString();
    if (res.pid !== null) {
      this.launchedPid = res.pid;
      this.resolver?.markLaunched(res.pid, this.packageName, res.executable, at);
    }
    this.ingest?.agentDiagnostic(
      res.ok ? "app_launched" : "app_launch_failed",
      res.ok ? "warning" : "error",
      res.ok
        ? `relaunched ${this.packageName} with ${arg}${res.pid !== null ? ` (pid ${res.pid}, read from ${res.pidPath} in devicectl's JSON)` : " (devicectl's JSON had no pid)"}: ${res.display}` +
            (arg === "-FIRDebugEnabled" ? ". Firebase debug mode is now on for this app and persists: its events go to the production GA4 property as debug_mode events." : ". Debug mode is off for this launch only.")
        : `launch failed: ${res.output}`,
    );
    if (!res.ok) throw new CaptureError("launch_failed", 502, `devicectl could not launch ${this.packageName}: ${res.output}`);
    this.onChange(this);
    return { pid: res.pid, executable: res.executable, command: res.command, output: res.output };
  }

  // --- collector -------------------------------------------------------------

  private spawnCollector() {
    const args = iosCmd.syslog(this.serial);
    // A `[disconnected:…]` line from this collector is a real disconnect until the agent stops it.
    this.ingest!.expectRelayEnd(false);
    const collector: ChildCollector = new ChildCollector(this.tb.spawnSyslog(args), {
      onLines: (all, at) => {
        if (this.collector !== collector) return;
        const lines = this.gate.filter(all);
        try {
          this.ingest!.handleLines(lines, at);
        } catch (e) {
          this.lastError = `ingest failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
      onStderr: (chunk) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-4096);
      },
      onError: (err) => {
        this.lastError = `collector spawn error: ${err.message}`;
      },
      onExit: (code, signal, tail) => this.onCollectorExit(collector, code, signal, tail),
    });
    this.collector = collector;
    // Recorded so a later agent can stop it if this one is killed (SIGKILL does not reach children).
    if (collector.pid) this.repo.setCollectorPid(this.sessionId, collector.pid, new Date().toISOString());
  }

  private onCollectorExit(collector: ChildCollector, code: number | null, signal: NodeJS.Signals | null, tail: string | null) {
    if (this.collector !== collector) return;
    this.collector = null;
    if (this.gate.paused) {
      // Stopped by a pause: the tail arrived after the pause began, and pause() cuts the open record itself.
      if (tail !== null) this.gate.drop();
      return;
    }
    if (tail !== null) this.ingest!.handlePartial(tail);
    // Nothing on a new connection can continue a record that was open on this one.
    this.ingest!.connectionLost();
    if (this.stopping || this.state === "stopping" || this.state === "stopped" || this.state === "failed") return;
    const stderr = this.stderrTail.trim();
    this.lastError = `idevicesyslog exited (code ${code}, signal ${signal})${stderr ? `: ${stderr.slice(-500)}` : ""}`;
    this.ingest!.agentDiagnostic("collector_exited", "warning", this.lastError);
    void this.recover();
  }

  private async recover() {
    const present = await this.deviceListed();
    if (this.stopping || this.gate.paused) return;
    if (!present) {
      this.setState("device_disconnected");
      this.gaps++;
      this.ingest!.agentDiagnostic("device_disconnected", "warning",
        `iPhone ${this.serial} disconnected at ${new Date().toISOString()}. Waiting for it. Records it logs while unplugged cannot be recovered (the syslog relay sends only new records).`);
      this.pollForDevice();
      return;
    }
    const now = Date.now();
    this.restartTimes = this.restartTimes.filter((t) => now - t < this.timing.restartWindowMs);
    if (this.restartTimes.length >= this.timing.maxRestarts) {
      this.ingest!.agentDiagnostic("collector_failed", "error", `idevicesyslog exited ${this.restartTimes.length + 1} times within ${this.timing.restartWindowMs} ms; capture stopped`);
      await this.shutdownInternal("failed", "collector kept exiting");
      return;
    }
    this.restartTimes.push(now);
    this.restarts++;
    this.gaps++;
    this.setState("restarting");
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopping || this.gate.paused) return;
      this.reconnect("collector_restarted");
    }, this.timing.restartBaseDelayMs * this.restartTimes.length);
  }

  private pollForDevice() {
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.stopping || this.gate.paused) return;
      const present = await this.deviceListed();
      if (this.stopping || this.gate.paused) return;
      if (!present) return this.pollForDevice();
      const trust = trustFrom(await this.tb.run("idevicepair", iosCmd.validatePairing(this.serial), { timeoutMs: 10_000 }));
      if (this.stopping || this.gate.paused) return;
      if (trust.trust !== "trusted") {
        this.lastError = `iPhone is back but not trusted: ${trust.detail}`;
        return this.pollForDevice();
      }
      this.reconnect("device_reconnected");
    }, this.timing.reconnectPollMs);
  }

  private reconnect(code: string) {
    // The exit is recorded as a diagnostic; once running again it is no longer the current error.
    this.lastError = null;
    this.stderrTail = "";
    this.spawnCollector();
    this.ingest!.agentDiagnostic(code, "warning",
      `idevicesyslog reconnected at ${new Date().toISOString()}. Records logged between the last line received and now are not in this session (no resume point exists on iOS); nothing is de-duplicated across connections.`);
    this.setState("running");
  }

  private async deviceListed(): Promise<boolean> {
    const r = await this.tb.run("idevice_id", iosCmd.listUdids(), { timeoutMs: 5_000 });
    return r.code === 0 && parseUdids(r.stdout).includes(this.serial);
  }

  // --- pause (Milestone 7) ---------------------------------------------------

  async pause(): Promise<CaptureStatusInfo> {
    checkCanPause(this.serial, this.state, this.transition !== null);
    const p = this.pauseInner();
    this.transition = p;
    try {
      return await p;
    } finally {
      this.transition = null;
    }
  }

  private async pauseInner(): Promise<CaptureStatusInfo> {
    const at = new Date().toISOString();
    // From here on nothing that reaches the agent is stored.
    this.gate.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.repo.beginPause(this.sessionId, at);
    const c = this.collector;
    // idevicesyslog prints `[disconnected:<udid>]` on SIGTERM; the gate drops it anyway while paused.
    this.ingest!.expectRelayEnd(true);
    if (c) await c.kill(this.timing.killGraceMs);
    this.repo.addPauseDroppedLines(this.sessionId, this.gate.takeDropped());
    // No collector runs while paused: nothing for a later agent to stop.
    this.repo.clearCollectorPid(this.sessionId);
    if (this.stopping) return this.status();
    this.ingest!.cutForPause(at);
    this.ingest!.agentDiagnostic("capture_paused", "info",
      `capture paused at ${at}: idevicesyslog is stopped and nothing the iPhone logs is stored until the capture is resumed. ` +
        `The relay sends only new records, so records logged while paused cannot be recovered.`,
      [], at);
    this.setState("paused");
    return this.status();
  }

  async resume(): Promise<CaptureStatusInfo> {
    checkCanResume(this.serial, this.state, this.transition !== null);
    const p = this.resumeInner();
    this.transition = p;
    try {
      return await p;
    } finally {
      this.transition = null;
    }
  }

  private async resumeInner(): Promise<CaptureStatusInfo> {
    if (!(await this.deviceListed())) {
      throw new CaptureError("device_not_ready", 409, `iPhone ${this.serial} is not connected; the capture stays paused`);
    }
    const trust = trustFrom(await this.tb.run("idevicepair", iosCmd.validatePairing(this.serial), { timeoutMs: 10_000 }));
    if (trust.trust !== "trusted") {
      throw new CaptureError("device_not_ready", 409, `iPhone ${this.serial} is not trusted (${trust.detail}); the capture stays paused`, { trust: trust.trust });
    }
    if (this.stopping) return this.status();
    const at = new Date().toISOString();
    this.repo.endPause(this.sessionId, { at, reason: "resumed" });
    this.gate.paused = false;
    this.gate.takeDropped();
    this.restartTimes = [];
    this.lastError = null;
    this.stderrTail = "";
    // A new relay connection sends only records logged from now on.
    this.spawnCollector();
    this.ingest!.agentDiagnostic("capture_resumed", "info",
      `capture resumed at ${at}: idevicesyslog reconnected; nothing logged while paused is in this session`, [], at);
    this.setState("running");
    return this.status();
  }

  // --- stop ------------------------------------------------------------------

  stop(reason = "user_requested"): Promise<StopReport> {
    return this.shutdownInternal("stopped", reason);
  }

  private shutdownInternal(final: "stopped" | "failed", reason: string): Promise<StopReport> {
    if (!this.stopping) this.stopping = this.doShutdown(final, reason);
    return this.stopping;
  }

  private async doShutdown(final: "stopped" | "failed", reason: string): Promise<StopReport> {
    this.setState("stopping");
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const c = this.collector;
    // idevicesyslog prints `[disconnected:<udid>]` on SIGTERM: stored as a relay status line, not reported as a disconnect.
    this.ingest?.expectRelayEnd(true);
    if (c) await c.kill(this.timing.killGraceMs);
    const stillRunning = c ? !c.hasExited : false;
    if (this.gate.paused) {
      this.repo.addPauseDroppedLines(this.sessionId, this.gate.takeDropped());
      this.repo.endPause(this.sessionId, { at: new Date().toISOString(), reason: "stopped" });
    }
    if (this.ingest) {
      this.ingest.flush();
      // Anything still waiting for its pid is stored as ambiguous rather than lost.
      this.ingest.finish("the capture stopped before the pid was resolved");
    }
    this.resolver?.close();
    const debug = observedDebug(this.processInfo(), this.packageName);
    if (this.ingest) {
      this.ingest.agentDiagnostic("ios_capture_stopped", "info", `idevicesyslog stopped. An iOS capture changes no device setting, so there is nothing to restore.`);
      if (debug.state === "on") {
        this.ingest.agentDiagnostic("debug_mode_still_enabled", "warning",
          `Firebase debug mode was on for ${this.packageName} (seen in the log). It persists in the app: its events keep going to the production GA4 property as debug_mode events. ` +
            `-FIRDebugDisabled turns it off for one launch only on SDK 12.12.0.`);
      }
      this.repo.endSession(this.sessionId, { status: final, endedAt: new Date().toISOString(), reason, logTagsAfter: null, restored: null, cleanupPending: false });
    }
    this.setState(final);
    return {
      sessionId: this.sessionId,
      status: final,
      reason,
      logTags: { restored: false, after: null, cleanupPending: false, notApplicable: true },
      debugMode: {
        value: null,
        enabled: debug.state === "on",
        ...(debug.state === "on"
          ? { warning: `Firebase debug mode is on for ${this.packageName} (seen in the log). It persists in the app; -FIRDebugDisabled turns it off for one launch only.` }
          : {}),
      },
      ios: { debug, collectorStillRunning: stillRunning },
      counts: this.ingest?.counts ?? emptyCounts(),
    };
  }

  killNow() {
    this.collector?.killNow();
  }

  // --- status ------------------------------------------------------------------

  processInfo(): IosProcessInfo[] {
    if (!this.resolver || !this.ingest) return [];
    return this.resolver.all().map((p) => {
      const st = this.ingest!.processes.get(p.pid)?.state ?? null;
      return {
        pid: p.pid,
        processName: p.processName,
        bundleId: p.status === "resolved" ? p.bundleId : null,
        executable: p.executable,
        attribution: p.status === "pending" ? "pending" : p.status === "ambiguous" ? "ambiguous" : (p.source ?? "pid_process_list"),
        isTarget: p.status === "resolved" ? p.bundleId === this.packageName : null,
        started: st?.started ?? false,
        debugLogging: st?.debugLogging ?? null,
        debugModeMarked: st?.debugModeMarked ?? false,
        sdkVersion: st?.sdkVersion ?? p.sdkVersion,
        firstSeenAt: p.firstSeenAt,
      };
    });
  }

  private setState(s: SessionStatus) {
    this.state = s;
    if (this.ingest && s !== "starting") this.repo.setSessionStatus(this.sessionId, s);
    this.onChange(this);
  }

  status(): CaptureStatusInfo {
    const processes = this.processInfo();
    return {
      platform: "ios",
      sessionId: this.sessionId,
      deviceId: this.serial,
      packageName: this.packageName,
      state: this.state,
      startedAt: this.startedAt,
      collectorPid: this.collector?.pid ?? null,
      collectorCommand: this.collectorCommand,
      restarts: this.restarts,
      duplicatesDropped: 0,
      lastError: this.lastError,
      stderrTail: this.stderrTail,
      counts: this.ingest?.counts ?? emptyCounts(),
      ios: {
        mode: this.opts.mode,
        processes,
        debug: observedDebug(processes, this.packageName),
        devicectlAvailable: !!this.devicectl?.available && this.devicectlId !== null,
        gaps: this.gaps,
        launchedPid: this.launchedPid,
      },
      pauses: this.repo.pauses(this.sessionId),
    };
  }
}

/** Runs the relaunch. Shared by the capture and by the debug-mode endpoints when no capture runs. */
export async function launchApp(tb: IosToolbox, avail: DevicectlAvailability, devicectlId: string, bundleId: string, arg: IosLaunchArgument) {
  const args = iosCmd.launch(devicectlId, bundleId, arg);
  const r = await tb.devicectl(args, { timeoutMs: 60_000 });
  const { pid, executable, pidPath } = parseLaunchResult(r.json);
  const ok = r.code === 0 && r.outcome !== "failed";
  const output = ok ? (r.stdout.trim() || `launched (${r.outcome ?? "no outcome"})`) : (r.error ?? (r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`));
  return { ok, pid, executable, pidPath, command: ["xcrun", ...r.command], display: devicectlDisplay(args, avail), output: output.slice(0, 2000) };
}

function emptyCounts(): IngestCounts {
  return { rawLines: 0, events: 0, rejected: 0, diagnostics: 0, otherAppEvents: 0, typedUpgrades: 0, lastEventName: null, lastEventAt: null };
}
