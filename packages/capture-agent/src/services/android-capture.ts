/**
 * One capture on one Android device: verbose log tags on, logcat collector,
 * app relaunch, disconnect / unexpected-exit handling, and tag restore on stop.
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { LineSplitter, ResumeDeduper, ANDROID_PARSER_VERSION, type NormalizedEvent } from "@ga4md/event-engine";
import { cmd, DEBUG_PROP, FA_TAGS, parseDeviceEpoch, TARGET_USER, type Adb } from "../adb/adb.ts";
import { parseAdbDevices } from "../adb/devices.ts";
import { newId, type Repository, type SessionStatus } from "../db/repository.ts";
import { SessionIngest } from "./ingest.ts";

export class CaptureError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: unknown;
  constructor(code: string, httpStatus: number, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export interface CaptureOptions {
  serial: string;
  packageName: string;
  /** Force-stop and relaunch the app so its `App measurement enabled …` line is captured. Default true. */
  relaunch: boolean;
}

export interface CaptureTiming {
  /** Poll interval while waiting for a disconnected device. */
  reconnectPollMs: number;
  /** Base delay before restarting a collector that exited on its own. */
  restartBaseDelayMs: number;
  /** Give up after this many unexpected exits within `restartWindowMs`. */
  maxRestarts: number;
  restartWindowMs: number;
  /** SIGTERM -> SIGKILL grace period on stop. */
  killGraceMs: number;
}

export const DEFAULT_TIMING: CaptureTiming = {
  reconnectPollMs: 2_000,
  restartBaseDelayMs: 1_000,
  maxRestarts: 5,
  restartWindowMs: 60_000,
  killGraceMs: 3_000,
};

export interface StopReport {
  sessionId: string;
  status: SessionStatus;
  reason: string;
  logTags: { restored: boolean; after: Record<string, string> | null; cleanupPending: boolean; manualCommands?: string[] };
  debugMode: { value: string | null; enabled: boolean; warning?: string };
  counts: SessionIngest["counts"];
}

export interface CaptureStatusInfo {
  sessionId: string;
  deviceId: string;
  packageName: string;
  state: SessionStatus;
  startedAt: string;
  collectorPid: number | null;
  collectorCommand: string[];
  restarts: number;
  duplicatesDropped: number;
  lastError: string | null;
  stderrTail: string;
  counts: SessionIngest["counts"];
}

const RESTORE_CMDS = (serial: string) => FA_TAGS.map((t) => `adb -s ${serial} shell setprop ${t} '""'`);

export class AndroidCapture {
  readonly sessionId = newId("ses");
  readonly serial: string;
  readonly packageName: string;
  state: SessionStatus = "starting";
  private readonly adb: Adb;
  private readonly repo: Repository;
  private readonly opts: CaptureOptions;
  private readonly timing: CaptureTiming;
  private readonly onChange: (c: AndroidCapture) => void;
  private readonly onEvent?: (e: NormalizedEvent) => void;
  private ingest!: SessionIngest;
  private child: ChildProcessWithoutNullStreams | null = null;
  private splitter = new LineSplitter();
  private readonly dedupe = new ResumeDeduper();
  private startEpochMs = 0;
  private startedAt = new Date().toISOString();
  private collectorCommand: string[] = [];
  private restartTimes: number[] = [];
  private restarts = 0;
  private duplicatesDropped = 0;
  private lastError: string | null = null;
  private stderrTail = "";
  private timer: NodeJS.Timeout | null = null;
  private exitWaiters: Array<() => void> = [];
  private stopping: Promise<StopReport> | null = null;

  constructor(deps: {
    adb: Adb;
    repo: Repository;
    options: CaptureOptions;
    timing?: Partial<CaptureTiming>;
    onChange?: (c: AndroidCapture) => void;
    onEvent?: (e: NormalizedEvent) => void;
  }) {
    this.adb = deps.adb;
    this.repo = deps.repo;
    this.opts = deps.options;
    this.serial = deps.options.serial;
    this.packageName = deps.options.packageName;
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.onChange = deps.onChange ?? (() => {});
    this.onEvent = deps.onEvent;
  }

  // --- start -----------------------------------------------------------------

  async start(): Promise<void> {
    const { serial, packageName } = this;
    const state = await this.deviceState();
    if (state !== "device") {
      throw new CaptureError("device_not_ready", 409, `device ${serial} is ${state ?? "not connected"}`, { rawState: state });
    }
    const path = await this.adb.run(cmd.pmPath(serial, packageName));
    if (path.code !== 0 || !path.stdout.includes("package:")) {
      throw new CaptureError("package_not_installed", 404, `${packageName} is not installed for Android user ${TARGET_USER} on ${serial}`, {
        stderr: path.stderr.trim(),
      });
    }
    const [dump, model, os, epoch] = await Promise.all([
      this.adb.run(cmd.dumpsysPackage(serial, packageName)),
      this.adb.run(cmd.getprop(serial, "ro.product.model")),
      this.adb.run(cmd.getprop(serial, "ro.build.version.release")),
      this.adb.run(cmd.deviceEpoch(serial)),
    ]);
    const versionName = /versionName=(\S+)/.exec(dump.stdout)?.[1];
    const versionCode = /versionCode=(\d+)/.exec(dump.stdout)?.[1];
    const startEpoch = parseDeviceEpoch(epoch.stdout);
    if (startEpoch === null) throw new CaptureError("device_time_unavailable", 500, `could not read device time: ${epoch.stdout.trim() || epoch.stderr.trim()}`);
    this.startEpochMs = startEpoch;

    let component: string | null = null;
    if (this.opts.relaunch) {
      const res = await this.adb.run(cmd.resolveLauncher(serial, packageName));
      component = res.stdout.trim().split(/\r?\n/).at(-1)?.trim() ?? null;
      if (!component || !component.startsWith(`${packageName}/`)) {
        throw new CaptureError("no_launcher_activity", 422, `could not resolve a launcher activity for ${packageName}`, { stdout: res.stdout.trim() });
      }
    }

    const tagsBefore = await this.readTags();
    const device = { id: serial, model: model.stdout.trim() || undefined, osVersion: os.stdout.trim() ? `Android ${os.stdout.trim()}` : undefined };
    const now = new Date().toISOString();
    this.startedAt = now;
    this.collectorCommand = [this.adb.path, ...cmd.logcat(serial, startEpoch)];
    this.repo.upsertDevice({ id: serial, platform: "android", model: device.model, osVersion: device.osVersion }, now);
    this.repo.createSession({
      id: this.sessionId, deviceId: serial, appIdentifier: packageName, appVersion: versionName, appVersionCode: versionCode,
      androidUser: TARGET_USER, startedAt: now, deviceStartEpochMs: startEpoch, collectorCommand: this.collectorCommand,
      parserVersion: ANDROID_PARSER_VERSION, logTagsBefore: tagsBefore,
    });
    this.ingest = new SessionIngest(
      this.repo,
      {
        sessionId: this.sessionId, packageName, androidUser: TARGET_USER,
        device: Object.fromEntries(Object.entries(device).filter(([, v]) => v !== undefined)) as NormalizedEvent["device"],
        app: { packageName, ...(versionName ? { versionName } : {}), ...(versionCode ? { versionCode } : {}) },
      },
      this.onEvent,
    );
    for (const [tag, v] of Object.entries(tagsBefore)) {
      if (v !== "") this.ingest.agentDiagnostic("log_tag_was_set", "warning", `${tag} was "${v}" before capture; stop restores it to empty`);
    }

    try {
      // Verbose logging on, verified.
      for (const t of FA_TAGS) await this.adb.run(cmd.setVerbose(serial, t));
      const after = await this.readTags();
      if (Object.values(after).some((v) => v !== "VERBOSE")) {
        throw new CaptureError("setprop_failed", 500, `could not set Firebase log tags to VERBOSE: ${JSON.stringify(after)}`);
      }
      this.ingest.agentDiagnostic("log_tags_set", "info", `${FA_TAGS.join(", ")} set to VERBOSE`);

      // Collector first, so nothing the relaunched app logs is missed (-T covers any spawn delay).
      this.spawnCollector(startEpoch, false);

      if (component) {
        const stop = await this.adb.run(cmd.forceStop(serial, packageName));
        const start = await this.adb.run(cmd.startActivity(serial, component));
        const ok = stop.code === 0 && start.code === 0 && !/Error/.test(start.stdout + start.stderr);
        this.ingest.agentDiagnostic(
          ok ? "app_relaunched" : "app_relaunch_failed",
          ok ? "info" : "warning",
          ok ? `force-stopped and relaunched ${component} as user ${TARGET_USER}` : `relaunch of ${component} failed: ${(start.stdout + start.stderr).trim().slice(0, 500)}`,
        );
      } else {
        this.ingest.agentDiagnostic("no_relaunch", "warning",
          "app was not relaunched: if it was already running, its 'App measurement enabled' line was missed and events may be attributed only via EES lines");
      }
      this.setState("running");
    } catch (e) {
      // Never leave verbose logging on after a failed start.
      await this.shutdownInternal("failed", `start failed: ${e instanceof Error ? e.message : String(e)}`);
      throw e instanceof CaptureError ? e : new CaptureError("start_failed", 500, String(e instanceof Error ? e.message : e));
    }
  }

  // --- collector -------------------------------------------------------------

  private spawnCollector(fromEpochMs: number, resume: boolean) {
    const args = cmd.logcat(this.serial, fromEpochMs);
    this.collectorCommand = [this.adb.path, ...args];
    this.splitter = new LineSplitter();
    if (resume) this.dedupe.beginReplay();
    const child = this.adb.spawn(args);
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (this.child !== child) return;
      const at = new Date().toISOString();
      const keep: string[] = [];
      for (const line of this.splitter.push(chunk)) {
        if (this.dedupe.isDuplicate(line)) {
          this.duplicatesDropped++;
          continue;
        }
        this.dedupe.seen(line);
        keep.push(line);
      }
      try {
        this.ingest.handleLines(keep, at);
      } catch (e) {
        this.lastError = `ingest failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4096);
    });
    child.on("error", (err) => {
      this.lastError = `collector spawn error: ${err.message}`;
    });
    child.on("close", (code, signal) => this.onCollectorExit(child, code, signal));
  }

  private onCollectorExit(child: ChildProcessWithoutNullStreams, code: number | null, signal: NodeJS.Signals | null) {
    if (this.child !== child) return;
    this.child = null;
    const tail = this.splitter.takeTail();
    if (tail !== null) this.ingest.handlePartial(tail);
    const waiters = this.exitWaiters;
    this.exitWaiters = [];
    waiters.forEach((w) => w());
    if (this.stopping || this.state === "stopping" || this.state === "stopped" || this.state === "failed") return;

    const stderr = this.stderrTail.trim();
    this.lastError = `collector exited (code ${code}, signal ${signal})${stderr ? `: ${stderr.slice(-500)}` : ""}`;
    this.ingest.agentDiagnostic("collector_exited", "warning", this.lastError);
    void this.recover();
  }

  private async recover() {
    const state = await this.deviceState();
    if (this.stopping) return;
    if (state !== "device") {
      this.setState("device_disconnected");
      this.ingest.agentDiagnostic("device_disconnected", "warning", `device ${this.serial} is ${state ?? "not connected"}; waiting for it to come back`);
      this.pollForDevice();
      return;
    }
    const now = Date.now();
    this.restartTimes = this.restartTimes.filter((t) => now - t < this.timing.restartWindowMs);
    if (this.restartTimes.length >= this.timing.maxRestarts) {
      this.ingest.agentDiagnostic("collector_failed", "error", `collector exited ${this.restartTimes.length + 1} times within ${this.timing.restartWindowMs} ms; capture stopped`);
      await this.shutdownInternal("failed", "collector kept exiting");
      return;
    }
    this.restartTimes.push(now);
    this.restarts++;
    this.setState("restarting");
    const delay = this.timing.restartBaseDelayMs * this.restartTimes.length;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopping) return;
      this.resumeCollector("collector_restarted");
    }, delay);
  }

  private pollForDevice() {
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.stopping) return;
      const state = await this.deviceState();
      if (this.stopping) return;
      if (state !== "device") return this.pollForDevice();
      // Props survive a USB disconnect but not a reboot: set them again either way.
      for (const t of FA_TAGS) await this.adb.run(cmd.setVerbose(this.serial, t));
      this.resumeCollector("device_reconnected");
    }, this.timing.reconnectPollMs);
  }

  private resumeCollector(code: string) {
    const from = this.dedupe.resumeFromEpochMs ?? this.startEpochMs;
    this.spawnCollector(from, true);
    this.ingest.agentDiagnostic(code, "info", `collector resumed from device time ${from} (lines already stored are de-duplicated)`);
    this.setState("running");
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
    await this.killCollector();
    this.ingest?.flush();

    const connected = (await this.deviceState()) === "device";
    let after: Record<string, string> | null = null;
    let restored = false;
    if (connected) {
      for (const t of FA_TAGS) await this.adb.run(cmd.clearTag(this.serial, t));
      after = await this.readTags();
      restored = Object.values(after).every((v) => v === "");
    }
    const debug = connected ? (await this.adb.run(cmd.getprop(this.serial, DEBUG_PROP))).stdout.trim() : null;
    const debugEnabled = debug !== null && debug !== "" && debug !== ".none.";
    const cleanupPending = !restored;

    if (this.ingest) {
      this.ingest.agentDiagnostic(
        restored ? "log_tags_restored" : "log_tags_not_restored",
        restored ? "info" : "error",
        restored
          ? `${FA_TAGS.join(", ")} restored to empty (verified with getprop)`
          : connected
            ? `log tags could not be verified as restored: ${JSON.stringify(after)}`
            : `device not connected: log tags are still VERBOSE; they will be restored when the device reconnects to this agent, or run: ${RESTORE_CMDS(this.serial).join(" && ")}`,
      );
      if (debugEnabled) {
        this.ingest.agentDiagnostic("debug_mode_still_enabled", "warning",
          `Firebase debug mode is still enabled for "${debug}" (${DEBUG_PROP}); it persists until disabled: adb -s ${this.serial} shell setprop ${DEBUG_PROP} .none.`);
      }
      this.repo.endSession(this.sessionId, { status: final, endedAt: new Date().toISOString(), reason, logTagsAfter: after, restored: connected ? restored : null, cleanupPending });
    }
    this.setState(final);
    return {
      sessionId: this.sessionId,
      status: final,
      reason,
      logTags: { restored, after, cleanupPending, ...(cleanupPending ? { manualCommands: RESTORE_CMDS(this.serial) } : {}) },
      debugMode: {
        value: debug,
        enabled: debugEnabled,
        ...(debugEnabled ? { warning: `Firebase debug mode is still enabled for ${debug}. It persists until disabled.` } : {}),
      },
      counts: this.ingest?.counts ?? emptyCounts(),
    };
  }

  private killCollector(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(kill);
        resolve();
      };
      this.exitWaiters.push(done);
      const kill = setTimeout(() => child.kill("SIGKILL"), this.timing.killGraceMs);
      child.kill("SIGTERM");
    });
  }

  /** Synchronous last resort for process exit: no adb calls possible here. */
  killNow() {
    this.child?.kill("SIGKILL");
  }

  // --- helpers -----------------------------------------------------------------

  private async deviceState(): Promise<string | null> {
    const res = await this.adb.run(cmd.devices(), { timeoutMs: 10_000 });
    if (res.code !== 0) return null;
    return parseAdbDevices(res.stdout).find((d) => d.serial === this.serial)?.rawState ?? null;
  }

  private async readTags(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const t of FA_TAGS) out[t] = (await this.adb.run(cmd.getprop(this.serial, t))).stdout.trim();
    return out;
  }

  private setState(s: SessionStatus) {
    this.state = s;
    if (this.ingest && s !== "starting") this.repo.setSessionStatus(this.sessionId, s);
    this.onChange(this);
  }

  status(): CaptureStatusInfo {
    return {
      sessionId: this.sessionId,
      deviceId: this.serial,
      packageName: this.packageName,
      state: this.state,
      startedAt: this.startedAt,
      collectorPid: this.child?.pid ?? null,
      collectorCommand: this.collectorCommand,
      restarts: this.restarts,
      duplicatesDropped: this.duplicatesDropped,
      lastError: this.lastError,
      stderrTail: this.stderrTail,
      counts: this.ingest?.counts ?? emptyCounts(),
    };
  }
}

function emptyCounts(): SessionIngest["counts"] {
  return { rawLines: 0, events: 0, rejected: 0, diagnostics: 0, otherAppEvents: 0, typedUpgrades: 0, lastEventName: null, lastEventAt: null };
}
