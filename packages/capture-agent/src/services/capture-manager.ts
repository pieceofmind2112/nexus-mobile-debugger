/**
 * Owns all captures. Guarantees one collector per device, restores log tags
 * left behind by a previous agent process, and stops everything on shutdown.
 */
import type { AgentNotification, CaptureStatus, CaptureStatusInfo } from "@ga4md/event-engine";
import { cmd, DEBUG_PROP, FA_TAGS, locateAdb, type Adb } from "../adb/adb.ts";
import { parseAdbDevices } from "../adb/devices.ts";
import type { Repository } from "../db/repository.ts";
import { AndroidCapture, CaptureError, type CaptureOptions, type CaptureTiming, type StopReport } from "./android-capture.ts";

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
  /** Receives event, diagnostic and capture-state notifications (the WebSocket hub listens here). */
  notify?: (n: AgentNotification) => void;
  log?: (msg: string) => void;
}

export class CaptureManager {
  private readonly captures = new Map<string, AndroidCapture>();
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

  start(opts: CaptureOptions): Promise<AndroidCapture> {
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

  private async startInner(opts: CaptureOptions): Promise<AndroidCapture> {
    const adb = this.adb();
    // Restore anything an earlier crashed agent left on this device before reading "before" values.
    await this.runCleanups(adb, opts.serial);
    const capture = new AndroidCapture({
      adb,
      repo: this.deps.repo,
      options: opts,
      timing: this.deps.timing,
      notify: this.deps.notify,
      onChange: (c) => {
        if (c.state === "stopped" || c.state === "failed") {
          if (this.captures.get(c.serial) === c) this.captures.delete(c.serial);
          this.ended.set(c.serial, c.status());
          this.scheduleCleanup(0);
        }
        this.publishStatus();
      },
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
