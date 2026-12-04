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
} from "@nexus-mobile/event-engine";
import { newId, type Repository } from "../db/repository.ts";
import { IngestCore } from "./ingest-core.ts";

export interface IngestTarget {
  sessionId: string;
  packageName: string;
  androidUser: number;
  device: NormalizedEvent["device"];
  app: { packageName: string; versionName?: string; versionCode?: string };
}

export type { IngestCounts };

export class SessionIngest extends IngestCore {
  private readonly parser = new AndroidLogcatParser();
  private readonly target: IngestTarget;

  constructor(repo: Repository, target: IngestTarget, notify?: (n: AgentNotification) => void) {
    super(repo, target.sessionId, "logcat", notify);
    this.target = target;
  }

  /** Complete lines from one stdout chunk, in one transaction. */
  handleLines(lines: string[], receivedAt = new Date().toISOString()) {
    if (lines.length === 0) return;
    this.tx(() => {
      for (const text of lines) this.handleLine(text, receivedAt);
    });
  }

  /** The capture was paused: drop a record cut in half (with a warning) and the per-thread context. */
  cutForPause(at = new Date().toISOString()) {
    this.tx(() => this.apply(this.parser.cutForPause(), at));
  }

  /** End of capture: report anything the parser still had open. */
  flush(at = new Date().toISOString()) {
    this.tx(() => this.apply(this.parser.flush(), at));
  }

  private handleLine(text: string, receivedAt: string) {
    // 1. Persist before parsing.
    const rawId = this.insertRaw(text, receivedAt, "pending");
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
}
