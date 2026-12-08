/**
 * iOS interpreter on top of IngestCore: every raw line is stored first, then
 * parsed (incremental iOS parser), then attributed by pid.
 *
 * Records from a pid that is not resolved yet are HELD (raw lines are already
 * stored; the parsed outputs wait), and stored once the pid resolves:
 *  - to the target bundle: stored as events / rejected events;
 *  - to another app: the raw lines are marked `other_app`, nothing else;
 *  - ambiguous (no devicectl, pid gone, too much held): stored, marked
 *    `ambiguous` with the reason. Nothing is attributed by process name.
 */
import {
  inferSyslogTime,
  IOS_PARSER_VERSION,
  IosSyslogParser,
  normalizeIosEvent,
  type AgentNotification,
  type IosEvent,
  type IosParserOutput,
  type IosProcessState,
  type NormalizedEvent,
  type SyslogClock,
} from "@nexus-mobile/event-engine";
import { newId, type Repository } from "../../db/repository.ts";
import { IngestCore } from "../../services/ingest-core.ts";
import type { PidInfo, PidResolver } from "./attribution.ts";

export interface IosIngestTarget {
  sessionId: string;
  bundleId: string;
  device: NormalizedEvent["device"];
  app: { packageName: string; versionName?: string; versionCode?: string };
  clock: SyslogClock;
}

/**
 * idevicesyslog's own status lines on stdout, not device records: it prints
 * `[connected:<udid>]` when the relay starts (seen on the iPhone 16 Pro,
 * libimobiledevice 1.4.0) and `[disconnected:<udid>]` when the relay ends:
 * on a cable pull, and also when the agent itself stops it with SIGTERM
 * (seen on the iPhone 16 Pro on 2026-12-08, the phone still listed by
 * `idevice_id -l`).
 */
export const RELAY_STATUS_LINE = /^\[(connected|disconnected):([0-9A-Fa-f-]{20,64})\]$/;

/** Most parsed outputs held for one unresolved pid before it is declared ambiguous. */
export const MAX_HELD_PER_PID = 500;

type Held = { o: IosParserOutput; at: string };

export interface ProcessView {
  pid: number;
  state: IosProcessState | null;
  lastChangeAt: string | null;
}

export class IosIngest extends IngestCore {
  private readonly parser = new IosSyslogParser();
  private readonly target: IosIngestTarget;
  private readonly resolver: PidResolver;
  private readonly held = new Map<number, Held[]>();
  /** Latest SDK state per pid, and when it changed (host time). */
  readonly processes = new Map<number, ProcessView>();
  /** Debug-logging state last reported per pid: the SDK prints two notices (I-ACS023008 and 023009) that both say "on". */
  private readonly reportedDebug = new Map<number, boolean>();
  /** The agent is stopping the relay itself (stop, pause): its `[disconnected:…]` line is not a disconnect. */
  private relayEndExpected = false;

  constructor(repo: Repository, target: IosIngestTarget, resolver: PidResolver, notify?: (n: AgentNotification) => void) {
    super(repo, target.sessionId, "idevicesyslog", notify);
    this.target = target;
    this.resolver = resolver;
    this.counts.pendingAttribution = 0;
    this.counts.ambiguousEvents = 0;
  }

  /** Complete lines from one stdout chunk, in one transaction. */
  handleLines(lines: string[], receivedAt = new Date().toISOString()) {
    if (lines.length === 0) return;
    this.tx(() => {
      for (const text of lines) this.handleLine(text, receivedAt);
    });
  }

  /**
   * Called with `true` before the agent stops idevicesyslog (stop, pause), and
   * with `false` when it starts a new one. While true, the relay's
   * `[disconnected:<udid>]` line is stored as a relay status line but is not
   * reported as a disconnect: the iPhone did not go anywhere.
   */
  expectRelayEnd(expected: boolean) {
    this.relayEndExpected = expected;
  }

  /** The relay connection ended: close any open record (it can never continue on a new connection). */
  connectionLost(at = new Date().toISOString()) {
    this.tx(() => this.apply(this.parser.reset(), at));
  }

  /** The capture was paused: drop a record cut in half (with a warning); complete events are emitted as on a lost connection. */
  cutForPause(at = new Date().toISOString()) {
    this.tx(() => this.apply(this.parser.cutForPause(), at));
  }

  /** End of capture: emit what the parser holds. Held outputs of unresolved pids are released by `finish`. */
  flush(at = new Date().toISOString()) {
    this.tx(() => this.apply(this.parser.flush(), at));
  }

  /** Stop: every pid still unresolved becomes ambiguous so nothing held is lost. */
  finish(reason: string) {
    for (const pid of this.held.keys()) this.resolver.forceAmbiguous(pid, reason);
  }

  /** The resolver settled these pids: store or discard what was held for them. */
  release(pids: number[]) {
    this.tx(() => {
      for (const pid of pids) {
        const info = this.resolver.get(pid);
        if (!info || info.status === "pending") continue;
        const items = this.held.get(pid) ?? [];
        this.held.delete(pid);
        this.recountHeld();
        if (info.status === "ambiguous") {
          this.parserDiagnostic("attribution_ambiguous", "warning",
            `records from ${info.processName || "a process"}[${pid}] could not be tied to an app: ${info.reason ?? "unknown reason"}. Its events are stored marked "ambiguous": another app with the same executable could have logged them.`,
            [], new Date().toISOString());
        } else if (info.bundleId === this.target.bundleId) {
          this.parserDiagnostic("pid_resolved", "info",
            `${info.processName}[${pid}] is ${info.bundleId} (${info.source === "launch_pid" ? "launched by the agent" : "devicectl: pid -> executable -> app container"}; executable ${info.executable ?? "?"})`,
            [], new Date().toISOString());
        }
        for (const h of items) this.deliver(h.o, info, h.at);
      }
    });
  }

  private handleLine(text: string, receivedAt: string) {
    const rawId = this.insertRaw(text, receivedAt, "pending");
    const relay = RELAY_STATUS_LINE.exec(text);
    if (relay) {
      this.repo.setRawStatus(rawId, "relay_status");
      if (relay[1] === "disconnected") {
        // Nothing after a reconnect can continue a record that was open.
        this.apply(this.parser.reset(), receivedAt);
        // Printed because the agent sent SIGTERM (stop, pause): not a disconnect.
        if (this.relayEndExpected) return;
        this.agentDiagnostic("relay_disconnected", "warning", `idevicesyslog reported the iPhone disconnected (${text})`, [rawId], receivedAt);
      }
      return;
    }
    let res;
    try {
      res = this.parser.push({ id: rawId, text });
    } catch (e) {
      this.repo.setRawStatus(rawId, "parser_error");
      this.agentDiagnostic("parser_exception", "error", String(e instanceof Error ? e.stack ?? e.message : e).slice(0, 2000), [rawId], receivedAt);
      return;
    }
    this.repo.setRawStatus(rawId, res.status);
    if (res.header) this.resolver.note(res.header.pid, res.header.process, res.header.sdkVersion, receivedAt);
    this.apply(res.outputs, receivedAt);
  }

  private apply(outputs: IosParserOutput[], at: string) {
    for (const o of outputs) {
      if (o.kind === "diagnostic") {
        this.parserDiagnostic(o.diagnostic.code, o.diagnostic.severity, o.diagnostic.message, o.diagnostic.rawIds, at);
        continue;
      }
      const pid = o.kind === "event" ? o.event.pid : o.kind === "rejected" ? o.rejected.pid : o.state.pid;
      if (o.kind === "process_state") {
        this.processes.set(pid, { pid, state: o.state, lastChangeAt: at });
        if (o.change === "started") this.resolver.invalidate(pid);
      }
      const info = this.resolver.get(pid);
      if (!info || info.status === "pending") {
        const list = this.held.get(pid) ?? [];
        list.push({ o, at });
        this.held.set(pid, list);
        this.recountHeld();
        if (list.length > MAX_HELD_PER_PID) this.resolver.forceAmbiguous(pid, `more than ${MAX_HELD_PER_PID} records arrived before the pid was resolved`);
        continue;
      }
      this.deliver(o, info, at);
    }
  }

  private recountHeld() {
    let n = 0;
    for (const l of this.held.values()) n += l.filter((h) => h.o.kind === "event").length;
    this.counts.pendingAttribution = n;
  }

  private isTarget(info: PidInfo) {
    return info.status === "ambiguous" || info.bundleId === this.target.bundleId;
  }

  private deliver(o: IosParserOutput, info: PidInfo, at: string) {
    switch (o.kind) {
      case "event":
        if (this.isTarget(info)) this.storeEvent(o.event, info, at);
        else {
          this.counts.otherAppEvents++;
          for (const id of [...o.event.rawIds, ...o.event.debugRawIds, ...o.event.loggedRawIds]) this.repo.setRawStatus(id, "other_app");
        }
        return;
      case "rejected": {
        const r = o.rejected;
        if (!this.isTarget(info)) {
          for (const id of r.rawIds) this.repo.setRawStatus(id, "other_app");
          return;
        }
        const t = inferSyslogTime(r.timestamp, this.target.clock);
        this.repo.insertRejected({
          id: newId("rej"), sessionId: this.sessionId, eventName: r.eventName,
          reason: info.status === "ambiguous" ? `${r.reason} [attribution ambiguous: ${info.reason}]` : r.reason,
          appId: this.target.bundleId, deviceIso: t.iso, deviceEpochMs: t.epochMs, receivedAt: at, parserVersion: IOS_PARSER_VERSION, rawIds: r.rawIds,
        });
        this.counts.rejected++;
        return;
      }
      case "process_state":
        if (info.bundleId === this.target.bundleId) this.targetStateDiagnostic(o.state, o.change, o.rawIds, at);
        return;
      default:
        return;
    }
  }

  private targetStateDiagnostic(st: IosProcessState, change: string, rawIds: number[], at: string) {
    if (change === "started") {
      this.parserDiagnostic("app_started", "info", `${this.target.bundleId} started Firebase Analytics ${st.sdkVersion} in pid ${st.pid}`, rawIds, at);
    } else if (change === "debug_logging") {
      if (st.debugLogging === undefined || this.reportedDebug.get(st.pid) === st.debugLogging) return;
      this.reportedDebug.set(st.pid, st.debugLogging);
      if (st.debugLogging === false) {
        this.parserDiagnostic("debug_mode_off", "warning",
          `${this.target.bundleId} (pid ${st.pid}) says Firebase debug logging is OFF for this launch (I-ACS023008). iOS logs events only in debug mode, so none will appear until the app is launched with -FIRDebugEnabled.`,
          rawIds, at);
      } else if (st.debugLogging === true) {
        this.parserDiagnostic("debug_mode_on", "info", `${this.target.bundleId} (pid ${st.pid}) has Firebase debug logging on for this launch`, rawIds, at);
      }
    } else if (change === "debug_marked") {
      this.parserDiagnostic("debug_events", "info", `${this.target.bundleId} (pid ${st.pid}) marks its events debug + real-time: they go to the GA4 property as debug_mode events`, rawIds, at);
    }
  }

  private storeEvent(e: IosEvent, info: PidInfo, at: string) {
    const ambiguous = info.status === "ambiguous";
    const ev = normalizeIosEvent(e, {
      id: newId("evt"),
      sessionId: this.sessionId,
      device: this.target.device,
      app: this.target.app,
      receivedAt: at,
      parserVersion: IOS_PARSER_VERSION,
      clock: this.target.clock,
      attribution: ambiguous ? "ambiguous" : (info.source ?? "pid_process_list"),
      ...(!ambiguous && info.bundleId ? { resolved: { bundleId: info.bundleId, ...(info.executable ? { executable: info.executable } : {}) } } : {}),
      ...(ambiguous ? { warnings: [`attribution ambiguous: ${info.reason ?? "pid not resolved"}. ${e.process}[${e.pid}] may be another app with the same executable name.`] } : {}),
      rawIds: [...e.rawIds, ...e.debugRawIds, ...e.loggedRawIds],
    });
    const links = [
      ...e.rawIds.map((rawId) => ({ rawId, role: "event" })),
      ...e.debugRawIds.map((rawId) => ({ rawId, role: "sdk_debug" })),
      ...e.loggedRawIds.map((rawId) => ({ rawId, role: "sdk_logged" })),
    ];
    this.repo.insertEvent(ev, links);
    this.counts.events++;
    if (ambiguous) this.counts.ambiguousEvents = (this.counts.ambiguousEvents ?? 0) + 1;
    this.counts.lastEventName = ev.eventName;
    this.counts.lastEventAt = at;
    this.send({ type: "event.created", payload: ev });
  }
}
