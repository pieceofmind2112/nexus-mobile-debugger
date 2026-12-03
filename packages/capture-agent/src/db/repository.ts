import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { NormalizedEvent, SessionStatus } from "@ga4md/event-engine";

export const newId = (prefix: "ses" | "evt" | "rej" | "diag") => `${prefix}_${randomUUID()}`;

export type { SessionStatus };

export const ACTIVE_STATUSES: SessionStatus[] = ["starting", "running", "device_disconnected", "restarting", "stopping"];

export interface SessionRow {
  id: string;
  device_id: string;
  platform: string;
  app_identifier: string;
  app_version: string | null;
  app_version_code: string | null;
  gmp_app_id: string | null;
  android_user: number | null;
  started_at: string;
  ended_at: string | null;
  status: SessionStatus;
  end_reason: string | null;
  device_start_epoch_ms: number | null;
  collector_command: string;
  parser_version: string;
  log_tags_before: string | null;
  log_tags_after: string | null;
  log_tags_restored: number | null;
  cleanup_pending: number;
}

export interface RawRecordRow {
  id: number;
  capture_session_id: string;
  seq: number;
  received_at: string;
  source: string;
  raw_text: string;
  parse_status: string;
}

export interface RejectedEventRow {
  id: string;
  capture_session_id: string;
  event_name: string;
  reason: string;
  app_identifier: string;
  device_timestamp: string | null;
  device_epoch_ms: number | null;
  received_timestamp: string;
  parser_version: string;
  evidence: Array<{ rawRecordId: number; rawText: string }>;
}

export interface DiagnosticRow {
  id: string;
  capture_session_id: string;
  source: "parser" | "agent";
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  created_at: string;
  rawRecordIds: number[];
}

type Row = Record<string, unknown>;

export class Repository {
  private readonly db: DatabaseSync;
  private readonly s: Record<string, StatementSync>;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.s = {
      insertRaw: db.prepare(
        "INSERT INTO raw_records (capture_session_id, seq, received_at, source, raw_text, parse_status) VALUES (?, ?, ?, ?, ?, ?)",
      ),
      setRawStatus: db.prepare("UPDATE raw_records SET parse_status = ? WHERE id = ?"),
      insertEvent: db.prepare(
        `INSERT INTO events (id, capture_session_id, event_name, app_identifier, record_kind, device_timestamp, device_epoch_ms,
           received_timestamp, normalized_json, parser_version, parse_confidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      linkEvent: db.prepare("INSERT OR IGNORE INTO event_raw_records (event_id, raw_record_id, role) VALUES (?, ?, ?)"),
      insertRejected: db.prepare(
        `INSERT INTO rejected_events (id, capture_session_id, event_name, reason, app_identifier, device_timestamp, device_epoch_ms,
           received_timestamp, parser_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      linkRejected: db.prepare("INSERT OR IGNORE INTO rejected_event_raw_records (rejected_event_id, raw_record_id) VALUES (?, ?)"),
      insertDiag: db.prepare(
        "INSERT INTO diagnostics (id, capture_session_id, source, code, severity, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ),
      linkDiag: db.prepare("INSERT OR IGNORE INTO diagnostic_raw_records (diagnostic_id, raw_record_id) VALUES (?, ?)"),
      upgradeCandidates: db.prepare(
        `SELECT id, event_name, app_identifier, device_epoch_ms, types_upgraded FROM events
          WHERE capture_session_id = ? AND app_identifier = ? AND event_name = ? AND record_kind = 'logging_event_line'
            AND device_epoch_ms BETWEEN ? AND ?`,
      ),
    };
  }

  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // --- devices & sessions ----------------------------------------------------

  upsertDevice(d: { id: string; platform: string; model?: string; osVersion?: string }, now: string) {
    this.db
      .prepare(
        `INSERT INTO devices (id, platform, model, os_version, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET model = coalesce(excluded.model, model), os_version = coalesce(excluded.os_version, os_version),
           last_seen_at = excluded.last_seen_at`,
      )
      .run(d.id, d.platform, d.model ?? null, d.osVersion ?? null, now, now);
  }

  createSession(s: {
    id: string;
    deviceId: string;
    appIdentifier: string;
    appVersion?: string;
    appVersionCode?: string;
    androidUser: number;
    startedAt: string;
    deviceStartEpochMs: number;
    collectorCommand: string[];
    parserVersion: string;
    logTagsBefore: Record<string, string>;
  }) {
    this.db
      .prepare(
        `INSERT INTO capture_sessions (id, device_id, platform, app_identifier, app_version, app_version_code, android_user, started_at,
           status, device_start_epoch_ms, collector_command, parser_version, log_tags_before)
         VALUES (?, ?, 'android', ?, ?, ?, ?, ?, 'starting', ?, ?, ?, ?)`,
      )
      .run(
        s.id, s.deviceId, s.appIdentifier, s.appVersion ?? null, s.appVersionCode ?? null, s.androidUser, s.startedAt,
        s.deviceStartEpochMs, JSON.stringify(s.collectorCommand), s.parserVersion, JSON.stringify(s.logTagsBefore),
      );
  }

  setSessionStatus(id: string, status: SessionStatus) {
    this.db.prepare("UPDATE capture_sessions SET status = ? WHERE id = ?").run(status, id);
  }

  setSessionGmpAppId(id: string, gmpAppId: string) {
    this.db.prepare("UPDATE capture_sessions SET gmp_app_id = ? WHERE id = ?").run(gmpAppId, id);
  }

  endSession(id: string, e: { status: SessionStatus; endedAt: string; reason: string; logTagsAfter: Record<string, string> | null; restored: boolean | null; cleanupPending: boolean }) {
    this.db
      .prepare(
        `UPDATE capture_sessions SET status = ?, ended_at = ?, end_reason = ?, log_tags_after = ?, log_tags_restored = ?, cleanup_pending = ?
          WHERE id = ?`,
      )
      .run(e.status, e.endedAt, e.reason, e.logTagsAfter ? JSON.stringify(e.logTagsAfter) : null, e.restored === null ? null : e.restored ? 1 : 0, e.cleanupPending ? 1 : 0, id);
  }

  /** Sessions a previous agent process left running (it crashed or was killed). */
  abortOrphanedSessions(now: string): SessionRow[] {
    const placeholders = ACTIVE_STATUSES.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT * FROM capture_sessions WHERE status IN (${placeholders})`).all(...ACTIVE_STATUSES) as unknown as SessionRow[];
    for (const r of rows) {
      this.db
        .prepare("UPDATE capture_sessions SET status = 'aborted', ended_at = ?, end_reason = 'agent_exited_without_stopping', cleanup_pending = 1 WHERE id = ?")
        .run(now, r.id);
    }
    return rows;
  }

  pendingCleanups(): SessionRow[] {
    return this.db.prepare("SELECT * FROM capture_sessions WHERE cleanup_pending = 1 ORDER BY started_at").all() as unknown as SessionRow[];
  }

  markCleanupDone(id: string, logTagsAfter: Record<string, string>) {
    this.db
      .prepare("UPDATE capture_sessions SET cleanup_pending = 0, log_tags_restored = 1, log_tags_after = ? WHERE id = ?")
      .run(JSON.stringify(logTagsAfter), id);
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM capture_sessions WHERE id = ?").get(id) as unknown as SessionRow | undefined;
  }

  listSessions(): Array<SessionRow & { event_count: number; rejected_count: number; raw_count: number }> {
    return this.db
      .prepare(
        `SELECT s.*,
           (SELECT count(*) FROM events e WHERE e.capture_session_id = s.id) AS event_count,
           (SELECT count(*) FROM rejected_events r WHERE r.capture_session_id = s.id) AS rejected_count,
           (SELECT count(*) FROM raw_records w WHERE w.capture_session_id = s.id) AS raw_count
         FROM capture_sessions s ORDER BY s.started_at DESC`,
      )
      .all() as unknown as Array<SessionRow & { event_count: number; rejected_count: number; raw_count: number }>;
  }

  deleteSession(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM capture_sessions WHERE id = ?").run(id).changes) > 0;
  }

  // --- raw records ---------------------------------------------------------

  insertRaw(sessionId: string, seq: number, receivedAt: string, source: string, text: string, status: string): number {
    return Number(this.s.insertRaw.run(sessionId, seq, receivedAt, source, text, status).lastInsertRowid);
  }

  setRawStatus(id: number, status: string) {
    this.s.setRawStatus.run(status, id);
  }

  listRaw(sessionId: string, opts: { limit: number; afterId: number; status?: string }): RawRecordRow[] {
    const where = opts.status ? "AND parse_status = ?" : "";
    const args: Array<string | number> = [sessionId, opts.afterId, ...(opts.status ? [opts.status] : []), opts.limit];
    return this.db
      .prepare(`SELECT * FROM raw_records WHERE capture_session_id = ? AND id > ? ${where} ORDER BY id LIMIT ?`)
      .all(...args) as unknown as RawRecordRow[];
  }

  rawStatusCounts(sessionId: string): Record<string, number> {
    const rows = this.db
      .prepare("SELECT parse_status, count(*) AS n FROM raw_records WHERE capture_session_id = ? GROUP BY parse_status")
      .all(sessionId) as Array<{ parse_status: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.parse_status, Number(r.n)]));
  }

  // --- events ----------------------------------------------------------------

  insertEvent(e: NormalizedEvent, links: Array<{ rawId: number; role: string }>) {
    this.s.insertEvent.run(
      e.id, e.sessionId, e.eventName, e.app.packageName, e.capture.recordKind, e.timestamps.device, e.timestamps.deviceEpochMs,
      e.timestamps.received, JSON.stringify(e), e.capture.parserVersion, e.capture.confidence,
    );
    for (const l of links) this.s.linkEvent.run(e.id, l.rawId, l.role);
  }

  upgradeCandidates(sessionId: string, appId: string, eventName: string, fromMs: number, toMs: number) {
    return (this.s.upgradeCandidates.all(sessionId, appId, eventName, fromMs, toMs) as Row[]).map((r) => ({
      id: String(r.id),
      appId: String(r.app_identifier),
      eventName: String(r.event_name),
      deviceEpochMs: r.device_epoch_ms === null ? null : Number(r.device_epoch_ms),
      alreadyTyped: Number(r.types_upgraded) === 1,
    }));
  }

  replaceEventJson(e: NormalizedEvent, typedLinks: number[]) {
    this.db.prepare("UPDATE events SET normalized_json = ?, types_upgraded = 1 WHERE id = ?").run(JSON.stringify(e), e.id);
    for (const id of typedLinks) this.s.linkEvent.run(e.id, id, "typed_source");
  }

  getEvent(id: string): NormalizedEvent | undefined {
    const r = this.db.prepare("SELECT normalized_json FROM events WHERE id = ?").get(id) as { normalized_json: string } | undefined;
    return r ? (JSON.parse(r.normalized_json) as NormalizedEvent) : undefined;
  }

  eventEvidence(id: string): Array<{ rawRecordId: number; role: string; rawText: string; receivedAt: string; parseStatus: string }> {
    return (
      this.db
        .prepare(
          `SELECT l.raw_record_id, l.role, r.raw_text, r.received_at, r.parse_status FROM event_raw_records l
             JOIN raw_records r ON r.id = l.raw_record_id WHERE l.event_id = ? ORDER BY l.raw_record_id, l.role`,
        )
        .all(id) as Row[]
    ).map((r) => ({
      rawRecordId: Number(r.raw_record_id),
      role: String(r.role),
      rawText: String(r.raw_text),
      receivedAt: String(r.received_at),
      parseStatus: String(r.parse_status),
    }));
  }

  /** `asc`: oldest first (events without a device time last). `desc`: the exact reverse, newest first. */
  listEvents(sessionId: string, opts: { limit: number; offset: number; name?: string; order?: "asc" | "desc" }): NormalizedEvent[] {
    const where = opts.name ? "AND event_name = ?" : "";
    const args: Array<string | number> = [sessionId, ...(opts.name ? [opts.name] : []), opts.limit, opts.offset];
    const orderBy =
      opts.order === "desc"
        ? "device_epoch_ms IS NULL DESC, device_epoch_ms DESC, received_timestamp DESC, rowid DESC"
        : "device_epoch_ms IS NULL, device_epoch_ms, received_timestamp, rowid";
    return (
      this.db
        .prepare(`SELECT normalized_json FROM events WHERE capture_session_id = ? ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
        .all(...args) as Array<{ normalized_json: string }>
    ).map((r) => JSON.parse(r.normalized_json) as NormalizedEvent);
  }

  countEvents(sessionId: string, name?: string): number {
    const row = name
      ? this.db.prepare("SELECT count(*) AS n FROM events WHERE capture_session_id = ? AND event_name = ?").get(sessionId, name)
      : this.db.prepare("SELECT count(*) AS n FROM events WHERE capture_session_id = ?").get(sessionId);
    return Number((row as { n: number }).n);
  }

  // --- rejected events & diagnostics -----------------------------------------

  insertRejected(r: {
    id: string; sessionId: string; eventName: string; reason: string; appId: string; deviceIso: string | null;
    deviceEpochMs: number | null; receivedAt: string; parserVersion: string; rawIds: number[];
  }) {
    this.s.insertRejected.run(r.id, r.sessionId, r.eventName, r.reason, r.appId, r.deviceIso, r.deviceEpochMs, r.receivedAt, r.parserVersion);
    for (const id of r.rawIds) this.s.linkRejected.run(r.id, id);
  }

  listRejected(sessionId: string): RejectedEventRow[] {
    const rows = this.db
      .prepare("SELECT * FROM rejected_events WHERE capture_session_id = ? ORDER BY device_epoch_ms, received_timestamp")
      .all(sessionId) as unknown as Omit<RejectedEventRow, "evidence">[];
    return rows.map((r) => ({
      ...r,
      evidence: (
        this.db
          .prepare(
            `SELECT r.id AS rawRecordId, r.raw_text AS rawText FROM rejected_event_raw_records l JOIN raw_records r ON r.id = l.raw_record_id
              WHERE l.rejected_event_id = ? ORDER BY r.id`,
          )
          .all(r.id) as Row[]
      ).map((x) => ({ rawRecordId: Number(x.rawRecordId), rawText: String(x.rawText) })),
    }));
  }

  insertDiagnostic(d: { sessionId: string; source: "parser" | "agent"; code: string; severity: string; message: string; rawIds: number[]; at: string }): string {
    const id = newId("diag");
    this.s.insertDiag.run(id, d.sessionId, d.source, d.code, d.severity, d.message, d.at);
    for (const r of d.rawIds) this.s.linkDiag.run(id, r);
    return id;
  }

  listDiagnostics(sessionId: string): DiagnosticRow[] {
    const rows = this.db
      .prepare("SELECT * FROM diagnostics WHERE capture_session_id = ? ORDER BY created_at, rowid")
      .all(sessionId) as unknown as Omit<DiagnosticRow, "rawRecordIds">[];
    return rows.map((r) => ({
      ...r,
      rawRecordIds: (
        this.db.prepare("SELECT raw_record_id FROM diagnostic_raw_records WHERE diagnostic_id = ? ORDER BY raw_record_id").all(r.id) as Row[]
      ).map((x) => Number(x.raw_record_id)),
    }));
  }
}
