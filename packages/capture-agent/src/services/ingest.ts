/**
 * Raw line -> SQLite. Order per line: persist raw text (status `pending`),
 * parse, then store what the parser produced, linked to raw record ids.
 *
 * Only events attributed to the selected package (and the Android user it was
 * launched as) become session events. The Play services process logs events
 * for every app on the device; those lines are kept as raw records with
 * status `other_app`, never as events.
 *
 * Notifications (event.created, event.updated, parser.warning) are queued
 * while a transaction is open and sent only after it commits, so a browser is
 * never told about a row that was rolled back or cannot be read yet.
 */
import {
  AndroidLogcatParser,
  ANDROID_PARSER_VERSION,
  applyUploadTypes,
  matchUploadEvent,
  normalizeAndroidEvent,
  UPGRADE_TOLERANCE_MS,
  type AgentNotification,
  type AndroidParsedEvent,
  type IngestCounts,
  type NormalizedEvent,
  type ParserOutput,
} from "@ga4md/event-engine";
import { newId, type Repository } from "../db/repository.ts";

export interface IngestTarget {
  sessionId: string;
  packageName: string;
  androidUser: number;
  device: NormalizedEvent["device"];
  app: { packageName: string; versionName?: string; versionCode?: string };
}

export type { IngestCounts };

export class SessionIngest {
  readonly counts: IngestCounts = {
    rawLines: 0, events: 0, rejected: 0, diagnostics: 0, otherAppEvents: 0, typedUpgrades: 0, lastEventName: null, lastEventAt: null,
  };
  private readonly parser = new AndroidLogcatParser();
  private seq = 0;
  private readonly repo: Repository;
  private readonly target: IngestTarget;
  private readonly notify: (n: AgentNotification) => void;
  private txDepth = 0;
  private queued: AgentNotification[] = [];

  constructor(repo: Repository, target: IngestTarget, notify?: (n: AgentNotification) => void) {
    this.repo = repo;
    this.target = target;
    this.notify = notify ?? (() => {});
  }

  /** Complete lines from one stdout chunk, in one transaction. */
  handleLines(lines: string[], receivedAt = new Date().toISOString()) {
    if (lines.length === 0) return;
    this.tx(() => {
      for (const text of lines) this.handleLine(text, receivedAt);
    });
  }

  /** Runs `fn` in a transaction; queued notifications go out after COMMIT and are dropped on ROLLBACK. */
  private tx(fn: () => void) {
    this.txDepth++;
    try {
      this.repo.transaction(fn);
    } catch (e) {
      if (this.txDepth === 1) this.queued = [];
      throw e;
    } finally {
      this.txDepth--;
    }
    if (this.txDepth === 0) {
      const out = this.queued;
      this.queued = [];
      for (const n of out) {
        try {
          this.notify(n);
        } catch {
          // A broken listener must never break ingest.
        }
      }
    }
  }

  private send(n: AgentNotification) {
    if (this.txDepth > 0) this.queued.push(n);
    else {
      try {
        this.notify(n);
      } catch {
        // see tx()
      }
    }
  }

  /** An unterminated line left when the collector exited. Kept as evidence, not parsed. */
  handlePartial(text: string, receivedAt = new Date().toISOString()) {
    const id = this.repo.insertRaw(this.target.sessionId, ++this.seq, receivedAt, "logcat", text, "partial_line");
    this.counts.rawLines++;
    this.agentDiagnostic("partial_line", "warning", "collector exited in the middle of a line; it is kept raw and not parsed", [id], receivedAt);
  }

  /** End of capture: report anything the parser still had open. */
  flush(at = new Date().toISOString()) {
    this.tx(() => this.apply(this.parser.flush(), at));
  }

  /** Lifecycle notes (start, disconnect, restart, stop) shown alongside parser diagnostics. */
  agentDiagnostic(code: string, severity: "info" | "warning" | "error", message: string, rawIds: number[] = [], at = new Date().toISOString()) {
    this.diagnostic("agent", code, severity, message, rawIds, at);
  }

  private diagnostic(source: "parser" | "agent", code: string, severity: "info" | "warning" | "error", message: string, rawIds: number[], at: string) {
    const id = this.repo.insertDiagnostic({ sessionId: this.target.sessionId, source, code, severity, message, rawIds, at });
    this.counts.diagnostics++;
    if (severity !== "info") {
      this.send({ type: "parser.warning", payload: { id, sessionId: this.target.sessionId, source, code, severity, message, rawRecordIds: rawIds, at } });
    }
  }

  private handleLine(text: string, receivedAt: string) {
    // 1. Persist before parsing.
    const rawId = this.repo.insertRaw(this.target.sessionId, ++this.seq, receivedAt, "logcat", text, "pending");
    this.counts.rawLines++;
    // 2. Parse.
    let res;
    try {
      res = this.parser.push({ id: rawId, text });
    } catch (e) {
      this.repo.setRawStatus(rawId, "parser_error");
      this.agentDiagnostic("parser_exception", "error", String(e instanceof Error ? e.stack ?? e.message : e).slice(0, 2000), [rawId], receivedAt);
      return;
    }
    this.repo.setRawStatus(rawId, res.status);
    // 3. Store results.
    this.apply(res.outputs, receivedAt);
  }

  private isTarget(appId: string | undefined, user: number | undefined) {
    return appId === this.target.packageName && (user === undefined || user === this.target.androidUser);
  }

  private apply(outputs: ParserOutput[], at: string) {
    for (const o of outputs) {
      switch (o.kind) {
        case "event":
          if (!this.isTarget(o.event.appId, o.event.androidUser)) {
            this.counts.otherAppEvents++;
            for (const id of o.event.rawIds) this.repo.setRawStatus(id, "other_app");
            if (o.event.appId === this.target.packageName) {
              this.parserDiagnostic("other_profile_event", "info",
                `${o.event.eventName} for ${o.event.appId} came from Android user ${o.event.androidUser}, not ${this.target.androidUser}; not stored as an event`,
                o.event.rawIds, at);
            }
          } else if (o.event.source === "logging_event_line") {
            this.storeEvent(o.event, at);
          } else {
            this.applyBatchEvent(o.event, at);
          }
          break;
        case "rejected": {
          const r = o.rejected;
          if (this.isTarget(r.appId, r.androidUser)) {
            this.repo.insertRejected({
              id: newId("rej"), sessionId: this.target.sessionId, eventName: r.eventName, reason: r.reason, appId: r.appId!,
              deviceIso: r.deviceIso, deviceEpochMs: r.deviceEpochMs, receivedAt: at, parserVersion: ANDROID_PARSER_VERSION, rawIds: r.rawIds,
            });
            for (const id of r.rawIds) this.repo.setRawStatus(id, "rejected_event");
            this.counts.rejected++;
          } else if (r.appId === undefined) {
            this.parserDiagnostic("unattributed_rejection", "warning",
              `the SDK rejected event "${r.eventName}" in pid ${r.pid}, which could not be mapped to an app (its "App measurement enabled" line was not seen)`,
              r.rawIds, at);
          } else {
            for (const id of r.rawIds) this.repo.setRawStatus(id, "other_app");
          }
          break;
        }
        case "diagnostic":
          this.parserDiagnostic(o.diagnostic.code, o.diagnostic.severity, o.diagnostic.message, o.diagnostic.rawIds, at);
          break;
        case "app_registered":
          if (o.appId === this.target.packageName) this.repo.setSessionGmpAppId(this.target.sessionId, o.gmpAppId);
          break;
      }
    }
  }

  private storeEvent(e: AndroidParsedEvent, at: string) {
    const ev = normalizeAndroidEvent(e, {
      id: newId("evt"),
      sessionId: this.target.sessionId,
      device: this.target.device,
      app: this.target.app,
      receivedAt: at,
      parserVersion: ANDROID_PARSER_VERSION,
    });
    const last = e.rawIds.at(-1)!;
    this.repo.insertEvent(ev, e.rawIds.map((id) => ({ rawId: id, role: id === last ? "event" : "context" })));
    for (const id of e.rawIds) this.repo.setRawStatus(id, id === last ? "event" : "event_context");
    this.counts.events++;
    this.counts.lastEventName = ev.eventName;
    this.counts.lastEventAt = at;
    this.send({ type: "event.created", payload: ev });
  }

  /** Upload dump event for the target app: upgrade types of the matching logged event, never add a duplicate. */
  private applyBatchEvent(b: AndroidParsedEvent, at: string) {
    const ts = b.timestampMillis;
    const candidates = ts === undefined ? [] : this.repo.upgradeCandidates(this.target.sessionId, b.appId!, b.eventName, ts - UPGRADE_TOLERANCE_MS, ts + UPGRADE_TOLERANCE_MS);
    const m = matchUploadEvent(b, candidates);
    if (!m.matched) {
      for (const id of b.rawIds) this.repo.setRawStatus(id, "batch_unmatched");
      this.parserDiagnostic(
        m.reason === "ambiguous" ? "batch_event_ambiguous" : "batch_event_unmatched",
        m.reason === "ambiguous" ? "warning" : "info",
        `upload dump event ${b.eventName} (timestamp_millis ${ts ?? "?"}) ${m.reason === "ambiguous" ? `matches ${m.candidateIds.length} logged events equally` : "has no logged event in this session within ±" + UPGRADE_TOLERANCE_MS + " ms"}; types not applied`,
        b.rawIds, at);
      return;
    }
    const ev = this.repo.getEvent(m.candidateId)!;
    const { parameters, warnings } = applyUploadTypes(ev.parameters, b.params);
    const upgraded: NormalizedEvent = {
      ...ev,
      parameters,
      capture: { ...ev.capture, typedFromRawRecordIds: b.rawIds, ...(ts !== undefined ? { batchTimestampMillis: ts } : {}) },
      warnings: [...ev.warnings, ...warnings],
    };
    this.repo.replaceEventJson(upgraded, b.rawIds);
    this.send({ type: "event.updated", payload: upgraded });
    for (const id of b.rawIds) this.repo.setRawStatus(id, "batch_typed");
    this.counts.typedUpgrades++;
  }

  private parserDiagnostic(code: string, severity: "info" | "warning" | "error", message: string, rawIds: number[], at: string) {
    this.diagnostic("parser", code, severity, message, rawIds, at);
  }
}
