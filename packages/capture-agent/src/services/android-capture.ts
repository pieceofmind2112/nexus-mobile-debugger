/**
 * One capture on one Android device: verbose log tags on, logcat collector,
 * app relaunch, disconnect / unexpected-exit handling, a periodic tag check
 * while running, and tag restore on stop (unless the tags were already VERBOSE
 * at start: then another capture may need them, and Stop leaves them on).
 */
import {
  ResumeDeduper,
  ANDROID_PARSER_VERSION,
  logcatLineEpochMs,
  type AgentNotification,
  type CaptureStatusInfo,
  type IngestCounts,
  type NormalizedEvent,
  type StopReport,
} from "@nexus-mobile/event-engine";
import { cmd, DEBUG_PROP, FA_TAGS, parseDeviceEpoch, TARGET_USER, type Adb } from "../adb/adb.ts";
import { parseAdbDevices } from "../adb/devices.ts";
import { newId, type Repository, type SessionStatus } from "../db/repository.ts";
import { ChildCollector } from "../adapters/collector.ts";
import { CaptureError, DEFAULT_TIMING, type CaptureTiming, type DeviceCapture } from "../adapters/types.ts";
import { checkCanPause, checkCanResume, PauseGate } from "../adapters/pause.ts";
import { SessionIngest } from "./ingest.ts";

export { CaptureError, DEFAULT_TIMING, type CaptureTiming } from "../adapters/types.ts";

export interface CaptureOptions {
  serial: string;
  packageName: string;
  /** Force-stop and relaunch the app so its `App measurement enabled …` line is captured. Default true. */
  relaunch: boolean;
  platform?: "android";
}

/** Wire shapes live in @nexus-mobile/event-engine/protocol so the UI shares them. */
export type { CaptureStatusInfo, StopReport };

const RESTORE_CMDS = (serial: string) => FA_TAGS.map((t) => `adb -s ${serial} shell setprop ${t} '""'`);

export class AndroidCapture implements DeviceCapture {
  readonly platform = "android" as const;
  readonly sessionId = newId("ses");
  readonly serial: string;
  readonly packageName: string;
  state: SessionStatus = "starting";
  private readonly adb: Adb;
  private readonly repo: Repository;
  private readonly opts: CaptureOptions;
  private readonly timing: CaptureTiming;
  private readonly onChange: (c: AndroidCapture) => void;
  private readonly notify?: (n: AgentNotification) => void;
  private ingest!: SessionIngest;
  private collector: ChildCollector | null = null;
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
  private stopping: Promise<StopReport> | null = null;
  /** Milestone 7: drops lines while paused. */
  private readonly gate = new PauseGate();
  /** A pause or resume in progress. */
  private transition: Promise<unknown> | null = null;
  /**
   * Device time the latest resume started logcat from. Lines older than this
   * belong to a paused window (logcat -T replay) and are never stored.
   */
  private floorEpochMs: number | null = null;
  /** Lines older than floorEpochMs dropped since the last resume (reported once per resume). */
  private replayDropped = 0;
  /**
   * Milestone 15: either tag was already VERBOSE at start, so another capture
   * (a second agent, Android Studio, adb) may be using this phone. Stop leaves
   * the tags VERBOSE and nothing restores them later.
   */
  private foundVerbose = false;
  /** Milestone 15: the periodic tag check while running. */
  private tagTimer: NodeJS.Timeout | null = null;
  /** The check in progress (a new one is skipped while it runs; Stop waits for it). */
  private tagCheck: Promise<void> | null = null;
  /** When the tags were last seen (or set and verified) VERBOSE. */
  private lastGoodTagCheck = new Date().toISOString();
  /** The tag values of a change already reported, until a check sees the tags VERBOSE again. */
  private reportedTagChange: string | null = null;

  constructor(deps: {
    adb: Adb;
    repo: Repository;
    options: CaptureOptions;
    timing?: Partial<CaptureTiming>;
    onChange?: (c: AndroidCapture) => void;
    notify?: (n: AgentNotification) => void;
  }) {
    this.adb = deps.adb;
    this.repo = deps.repo;
    this.opts = deps.options;
    this.serial = deps.options.serial;
    this.packageName = deps.options.packageName;
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.onChange = deps.onChange ?? (() => {});
    this.notify = deps.notify;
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
      this.notify,
    );
    this.foundVerbose = Object.values(tagsBefore).some((v) => v === "VERBOSE");
    for (const [tag, v] of Object.entries(tagsBefore)) {
      if (v === "") continue;
      this.ingest.agentDiagnostic(
        "log_tag_was_set",
        "warning",
        v === "VERBOSE"
          ? `${tag} was already VERBOSE: another capture (another Nexus Mobile agent, Android Studio or adb) may be using this phone. Stop leaves the tags on so it keeps working.`
          : this.foundVerbose
            ? `${tag} was "${v}" before capture; stop leaves it VERBOSE, since another Firebase log tag was already VERBOSE`
            : `${tag} was "${v}" before capture; stop restores it to empty`,
      );
    }

    try {
      // Verbose logging on, verified.
      for (const t of FA_TAGS) await this.adb.run(cmd.setVerbose(serial, t));
      const after = await this.readTags();
      if (Object.values(after).some((v) => v !== "VERBOSE")) {
        throw new CaptureError("setprop_failed", 500, `could not set Firebase log tags to VERBOSE: ${JSON.stringify(after)}`);
      }
      this.ingest.agentDiagnostic("log_tags_set", "info", `${FA_TAGS.join(", ")} set to VERBOSE`);
      this.lastGoodTagCheck = new Date().toISOString();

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
      this.tagTimer = setInterval(() => void this.checkTags(), this.timing.tagCheckMs);
    } catch (e) {
      // Never leave verbose logging on after a failed start (unless it was on before it).
      await this.shutdownInternal("failed", `start failed: ${e instanceof Error ? e.message : String(e)}`);
      throw e instanceof CaptureError ? e : new CaptureError("start_failed", 500, String(e instanceof Error ? e.message : e));
    }
  }

  // --- collector -------------------------------------------------------------

  private spawnCollector(fromEpochMs: number, resume: boolean) {
    const args = cmd.logcat(this.serial, fromEpochMs);
    this.collectorCommand = [this.adb.path, ...args];
    if (resume) this.dedupe.beginReplay();
    const collector: ChildCollector = new ChildCollector(this.adb.spawn(args), {
      onLines: (all, at) => {
        if (this.collector !== collector) return;
        const lines = this.gate.filter(all);
        const keep: string[] = [];
        for (const line of lines) {
          if (this.floorEpochMs !== null) {
            const ms = logcatLineEpochMs(line);
            if (ms !== null && ms < this.floorEpochMs) {
              this.dropReplayed();
              continue;
            }
          }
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
    if (tail !== null) {
      // An unterminated line at a pause arrived after the pause began: dropped like every other such line.
      if (this.gate.paused) this.gate.drop();
      else this.ingest.handlePartial(tail);
    }
    if (this.gate.paused || this.stopping || this.state === "stopping" || this.state === "stopped" || this.state === "failed") return;

    const stderr = this.stderrTail.trim();
    this.lastError = `collector exited (code ${code}, signal ${signal})${stderr ? `: ${stderr.slice(-500)}` : ""}`;
    this.ingest.agentDiagnostic("collector_exited", "warning", this.lastError);
    void this.recover();
  }

  private async recover() {
    const state = await this.deviceState();
    if (this.stopping || this.gate.paused) return;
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
      if (this.stopping || this.gate.paused) return;
      this.resumeCollector("collector_restarted");
    }, delay);
  }

  private pollForDevice() {
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.stopping || this.gate.paused) return;
      const state = await this.deviceState();
      if (this.stopping || this.gate.paused) return;
      if (state !== "device") return this.pollForDevice();
      // Props survive a USB disconnect but not a reboot: set them again either way.
      for (const t of FA_TAGS) await this.adb.run(cmd.setVerbose(this.serial, t));
      if (this.stopping || this.gate.paused) return;
      this.lastGoodTagCheck = new Date().toISOString();
      this.resumeCollector("device_reconnected");
    }, this.timing.reconnectPollMs);
  }

  private resumeCollector(code: string) {
    // Never from before the latest capture resume: that would replay a paused window.
    const from = Math.max(this.dedupe.resumeFromEpochMs ?? this.startEpochMs, this.floorEpochMs ?? -Infinity);
    this.spawnCollector(from, true);
    this.ingest.agentDiagnostic(code, "info", `collector resumed from device time ${from} (lines already stored are de-duplicated)`);
    this.setState("running");
  }

  private dropReplayed() {
    this.replayDropped++;
    this.repo.addLatestPauseDroppedLines(this.sessionId, 1);
    if (this.replayDropped === 1) {
      this.ingest.agentDiagnostic("pause_replay_dropped", "info",
        `logcat printed lines from before the resume (device time < ${this.floorEpochMs}); they belong to the paused window and are not stored`);
    }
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
    await this.killCollector();
    this.repo.addPauseDroppedLines(this.sessionId, this.gate.takeDropped());
    // No collector runs while paused: nothing for a later agent to stop.
    this.repo.clearCollectorPid(this.sessionId);
    if (this.stopping) return this.status();
    this.ingest.cutForPause(at);
    this.ingest.agentDiagnostic("capture_paused", "info",
      `capture paused at ${at}: adb logcat is stopped and nothing the device logs is stored until the capture is resumed. ` +
        `The Firebase log tags stay VERBOSE (${this.foundVerbose ? "they were VERBOSE before this capture, so stop leaves them on" : "they are restored on stop"}); debug mode is unchanged.`,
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
    const state = await this.deviceState();
    if (state !== "device") {
      throw new CaptureError("device_not_ready", 409, `device ${this.serial} is ${state ?? "not connected"}; the capture stays paused`, { rawState: state });
    }
    // Tags survive a USB disconnect but not a reboot: set them again, as the reconnect path does.
    for (const t of FA_TAGS) await this.adb.run(cmd.setVerbose(this.serial, t));
    const after = await this.readTags();
    if (Object.values(after).some((v) => v !== "VERBOSE")) {
      throw new CaptureError("setprop_failed", 500, `could not set Firebase log tags to VERBOSE: ${JSON.stringify(after)}; the capture stays paused`);
    }
    const epoch = parseDeviceEpoch((await this.adb.run(cmd.deviceEpoch(this.serial))).stdout);
    if (epoch === null) throw new CaptureError("device_time_unavailable", 500, "could not read device time; the capture stays paused");
    if (this.stopping) return this.status();
    const at = new Date().toISOString();
    this.lastGoodTagCheck = at;
    this.reportedTagChange = null;
    this.floorEpochMs = epoch;
    this.replayDropped = 0;
    this.repo.endPause(this.sessionId, { at, reason: "resumed", resumeDeviceEpochMs: epoch });
    this.gate.paused = false;
    this.gate.takeDropped();
    this.restartTimes = [];
    this.lastError = null;
    this.stderrTail = "";
    // A fresh logcat from the device's current time: nothing from the paused window is replayed (lines older than it are dropped too).
    this.spawnCollector(epoch, false);
    this.ingest.agentDiagnostic("capture_resumed", "info",
      `capture resumed at ${at}: adb logcat restarted from device time ${epoch}; nothing logged while paused is in this session`, [], at);
    this.setState("running");
    return this.status();
  }

  // --- tag check (Milestone 15) ---------------------------------------------

  /**
   * Every `tagCheckMs` while running: another process (a second agent's Stop,
   * Android Studio, a script) may have emptied the tags, after which logcat
   * receives nothing. Set them back, say so once per change, and publish.
   */
  private checkTags(): Promise<void> {
    if (this.tagCheck || !this.tagCheckAllowed()) return this.tagCheck ?? Promise.resolve();
    const p = this.checkTagsInner()
      .catch((e: unknown) => {
        this.lastError = `log tag check failed: ${e instanceof Error ? e.message : String(e)}`;
      })
      .finally(() => {
        if (this.tagCheck === p) this.tagCheck = null;
      });
    this.tagCheck = p;
    return p;
  }

  /** Only while running: not paused, starting, restarting, disconnected or stopping, and no pause or resume in progress. */
  private tagCheckAllowed() {
    return this.state === "running" && !this.stopping && !this.gate.paused && this.transition === null;
  }

  private async checkTagsInner() {
    const seen = await this.readTagsIfConnected();
    // A failed getprop (device going away) is not a change: the disconnect path handles it.
    if (seen === null || !this.tagCheckAllowed()) return;
    const now = new Date().toISOString();
    const changed = FA_TAGS.filter((t) => seen[t] !== "VERBOSE");
    if (changed.length === 0) {
      this.lastGoodTagCheck = now;
      this.reportedTagChange = null;
      return;
    }
    const key = JSON.stringify(seen);
    const alreadyReported = this.reportedTagChange === key;
    this.reportedTagChange = key;

    for (const t of FA_TAGS) await this.adb.run(cmd.setVerbose(this.serial, t));
    const after = await this.readTagsIfConnected();
    const setBack = after !== null && FA_TAGS.every((t) => after[t] === "VERBOSE");
    const what = changed.map((t) => `${t} was changed to "${seen[t]}"`).join(" and ");
    const since = this.lastGoodTagCheck;
    if (setBack) {
      this.ingest.agentDiagnostic("log_tags_changed", "warning",
        `${what} by another process at about ${now}; set back to VERBOSE. Events logged between ${since} and ${now} may be missing.`);
      this.lastGoodTagCheck = now;
      this.reportedTagChange = null;
    } else if (!alreadyReported) {
      this.ingest.agentDiagnostic("log_tags_set_back_failed", "error",
        `${what} by another process at about ${now}, and setting them back to VERBOSE failed (${JSON.stringify(after)}). ` +
          `Events logged since ${since} are missing until the tags are VERBOSE again; the capture keeps checking every ${Math.round(this.timing.tagCheckMs / 1000)} s.`);
    } else {
      return;
    }
    this.onChange(this);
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
    const wasPaused = this.gate.paused;
    this.setState("stopping");
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.tagTimer) clearInterval(this.tagTimer);
    this.tagTimer = null;
    // A check in flight could otherwise set the tags back after this Stop empties them.
    await this.tagCheck;
    await this.killCollector();
    if (wasPaused || this.gate.paused) {
      this.repo.addPauseDroppedLines(this.sessionId, this.gate.takeDropped());
      this.repo.endPause(this.sessionId, { at: new Date().toISOString(), reason: "stopped" });
    }
    this.ingest?.flush();

    const connected = (await this.deviceState()) === "device";
    const keptVerbose = this.foundVerbose;
    let after: Record<string, string> | null = null;
    let restored = false;
    if (connected) {
      // Found VERBOSE: another capture may still need them, so leave them as found.
      if (!keptVerbose) for (const t of FA_TAGS) await this.adb.run(cmd.clearTag(this.serial, t));
      after = await this.readTags();
      restored = !keptVerbose && Object.values(after).every((v) => v === "");
    }
    const debug = connected ? (await this.adb.run(cmd.getprop(this.serial, DEBUG_PROP))).stdout.trim() : null;
    const debugEnabled = debug !== null && debug !== "" && debug !== ".none.";
    const cleanupPending = !restored && !keptVerbose;

    if (this.ingest) {
      if (keptVerbose) {
        this.ingest.agentDiagnostic("log_tags_left_verbose", "info",
          `${FA_TAGS.join(", ")} were already VERBOSE when this capture started, so Stop leaves them on (another capture may still be using this phone). ` +
            `To empty them by hand: ${RESTORE_CMDS(this.serial).join(" && ")}`);
      } else {
        this.ingest.agentDiagnostic(
          restored ? "log_tags_restored" : "log_tags_not_restored",
          restored ? "info" : "error",
          restored
            ? `${FA_TAGS.join(", ")} restored to empty (verified with getprop)`
            : connected
              ? `log tags could not be verified as restored: ${JSON.stringify(after)}`
              : `device not connected: log tags are still VERBOSE; they will be restored when the device reconnects to this agent, or run: ${RESTORE_CMDS(this.serial).join(" && ")}`,
        );
      }
      if (debugEnabled) {
        this.ingest.agentDiagnostic("debug_mode_still_enabled", "warning",
          `Firebase debug mode is still enabled for "${debug}" (${DEBUG_PROP}); it persists until disabled: adb -s ${this.serial} shell setprop ${DEBUG_PROP} .none.`);
      }
      this.repo.endSession(this.sessionId, {
        status: final, endedAt: new Date().toISOString(), reason, logTagsAfter: after, restored: connected && !keptVerbose ? restored : null, cleanupPending,
      });
    }
    this.setState(final);
    return {
      sessionId: this.sessionId,
      status: final,
      reason,
      logTags: {
        restored, after, cleanupPending,
        ...(cleanupPending || keptVerbose ? { manualCommands: RESTORE_CMDS(this.serial) } : {}),
        ...(keptVerbose ? { keptVerbose: true } : {}),
      },
      debugMode: {
        value: debug,
        enabled: debugEnabled,
        ...(debugEnabled ? { warning: `Firebase debug mode is still enabled for ${debug}. It persists until disabled.` } : {}),
      },
      counts: this.ingest?.counts ?? emptyCounts(),
    };
  }

  private killCollector(): Promise<void> {
    return this.collector ? this.collector.kill(this.timing.killGraceMs) : Promise.resolve();
  }

  /** Synchronous last resort for process exit: no adb calls possible here. */
  killNow() {
    this.collector?.killNow();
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

  /** readTags, or null when any getprop fails (an unplugged phone reads as empty otherwise). */
  private async readTagsIfConnected(): Promise<Record<string, string> | null> {
    const out: Record<string, string> = {};
    for (const t of FA_TAGS) {
      const res = await this.adb.run(cmd.getprop(this.serial, t));
      if (res.code !== 0) return null;
      out[t] = res.stdout.trim();
    }
    return out;
  }

  private setState(s: SessionStatus) {
    this.state = s;
    if (this.ingest && s !== "starting") this.repo.setSessionStatus(this.sessionId, s);
    this.onChange(this);
  }

  status(): CaptureStatusInfo {
    return {
      platform: "android",
      sessionId: this.sessionId,
      deviceId: this.serial,
      packageName: this.packageName,
      state: this.state,
      startedAt: this.startedAt,
      collectorPid: this.collector?.pid ?? null,
      collectorCommand: this.collectorCommand,
      restarts: this.restarts,
      duplicatesDropped: this.duplicatesDropped,
      lastError: this.lastError,
      stderrTail: this.stderrTail,
      counts: this.ingest?.counts ?? emptyCounts(),
      pauses: this.repo.pauses(this.sessionId),
    };
  }
}

function emptyCounts(): IngestCounts {
  return { rawLines: 0, events: 0, rejected: 0, diagnostics: 0, otherAppEvents: 0, typedUpgrades: 0, lastEventName: null, lastEventAt: null };
}
