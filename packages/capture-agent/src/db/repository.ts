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
  imported_at: string | null;
  /** iOS: "stream" or "launch_debug"; null for Android. */
  capture_mode: string | null;
  /** JSON object, iOS only. */
  platform_details: string | null;
}

/** A session row with what the history list shows next to it. */
export type SessionListRow = SessionRow & {
  device_model: string | null;
  device_os_version: string | null;
  event_count: number;
  rejected_count: number;
  raw_count: number;
  diagnostic_count: number;
};

export interface DeviceRow {
  id: string;
  platform: string;
  model: string | null;
  os_version: string | null;
  first_seen_at: string;
  last_seen_at: string;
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

export interface RuleSetRow {
  app_identifier: string;
  json: string;
  revision: number;
  updated_at: string;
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
    /** Default "android". */
    platform?: "android" | "ios";
    androidUser?: number | null;
    startedAt: string;
    deviceStartEpochMs: number | null;
    collectorCommand: string[];
    parserVersion: string;
    logTagsBefore?: Record<string, string> | null;
    captureMode?: string | null;
    platformDetails?: Record<string, unknown> | null;
  }) {
    this.db
      .prepare(
        `INSERT INTO capture_sessions (id, device_id, platform, app_identifier, app_version, app_version_code, android_user, started_at,
           status, device_start_epoch_ms, collector_command, parser_version, log_tags_before, capture_mode, platform_details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.id, s.deviceId, s.platform ?? "android", s.appIdentifier, s.appVersion ?? null, s.appVersionCode ?? null, s.androidUser ?? null, s.startedAt,
        s.deviceStartEpochMs, JSON.stringify(s.collectorCommand), s.parserVersion, s.logTagsBefore ? JSON.stringify(s.logTagsBefore) : null,
        s.captureMode ?? null, s.platformDetails ? JSON.stringify(s.platformDetails) : null,
      );
  }

  setPlatformDetails(id: string, details: Record<string, unknown>) {
    this.db.prepare("UPDATE capture_sessions SET platform_details = ? WHERE id = ?").run(JSON.stringify(details), id);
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
    // Only Android captures change device state (log tags) that needs restoring.
    return this.db.prepare("SELECT * FROM capture_sessions WHERE cleanup_pending = 1 AND platform = 'android' ORDER BY started_at").all() as unknown as SessionRow[];
  }

  markCleanupDone(id: string, logTagsAfter: Record<string, string>) {
    this.db
      .prepare("UPDATE capture_sessions SET cleanup_pending = 0, log_tags_restored = 1, log_tags_after = ? WHERE id = ?")
      .run(JSON.stringify(logTagsAfter), id);
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM capture_sessions WHERE id = ?").get(id) as unknown as SessionRow | undefined;
  }

  private static readonly LIST_SELECT = `SELECT s.*, d.model AS device_model, d.os_version AS device_os_version,
      (SELECT count(*) FROM events e WHERE e.capture_session_id = s.id) AS event_count,
      (SELECT count(*) FROM rejected_events r WHERE r.capture_session_id = s.id) AS rejected_count,
      (SELECT count(*) FROM raw_records w WHERE w.capture_session_id = s.id) AS raw_count,
      (SELECT count(*) FROM diagnostics g WHERE g.capture_session_id = s.id) AS diagnostic_count
    FROM capture_sessions s LEFT JOIN devices d ON d.id = s.device_id`;

  private static listRow(r: Row): SessionListRow {
    return {
      ...(r as unknown as SessionListRow),
      event_count: Number(r.event_count),
      rejected_count: Number(r.rejected_count),
      raw_count: Number(r.raw_count),
      diagnostic_count: Number(r.diagnostic_count),
    };
  }

  /** Newest first. */
  listSessions(opts: { limit: number; offset: number } = { limit: -1, offset: 0 }): SessionListRow[] {
    return (this.db.prepare(`${Repository.LIST_SELECT} ORDER BY s.started_at DESC, s.rowid DESC LIMIT ? OFFSET ?`).all(opts.limit, opts.offset) as Row[]).map(
      Repository.listRow,
    );
  }

  countSessions(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM capture_sessions").get() as { n: number }).n);
  }

  getSessionListRow(id: string): SessionListRow | undefined {
    const r = this.db.prepare(`${Repository.LIST_SELECT} WHERE s.id = ?`).get(id) as Row | undefined;
    return r ? Repository.listRow(r) : undefined;
  }

  getDevice(id: string): DeviceRow | undefined {
    return this.db.prepare("SELECT * FROM devices WHERE id = ?").get(id) as unknown as DeviceRow | undefined;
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

  /** Every raw record of a session, in arrival order (exports). */
  allRaw(sessionId: string): RawRecordRow[] {
    return this.db.prepare("SELECT * FROM raw_records WHERE capture_session_id = ? ORDER BY id").all(sessionId) as unknown as RawRecordRow[];
  }

  /** Every event of a session in the order it was stored, with its evidence links (exports). */
  eventsForExport(sessionId: string): Array<{ event: NormalizedEvent; typesUpgraded: boolean; evidence: Array<{ rawRecordId: number; role: string }> }> {
    const rows = this.db
      .prepare("SELECT id, normalized_json, types_upgraded FROM events WHERE capture_session_id = ? ORDER BY rowid")
      .all(sessionId) as Array<{ id: string; normalized_json: string; types_upgraded: number }>;
    const links = new Map<string, Array<{ rawRecordId: number; role: string }>>();
    for (const l of this.db
      .prepare(
        `SELECT l.event_id, l.raw_record_id, l.role FROM event_raw_records l JOIN events e ON e.id = l.event_id
          WHERE e.capture_session_id = ? ORDER BY l.event_id, l.raw_record_id, l.role`,
      )
      .all(sessionId) as Row[]) {
      const id = String(l.event_id);
      const list = links.get(id) ?? [];
      list.push({ rawRecordId: Number(l.raw_record_id), role: String(l.role) });
      links.set(id, list);
    }
    return rows.map((r) => ({
      event: JSON.parse(r.normalized_json) as NormalizedEvent,
      typesUpgraded: Number(r.types_upgraded) === 1,
      evidence: links.get(r.id) ?? [],
    }));
  }

  // --- imports ---------------------------------------------------------------

  sessionExists(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM capture_sessions WHERE id = ?").get(id) !== undefined;
  }

  /** Ids among `ids` that some stored event, rejected event or diagnostic already uses. */
  takenRecordIds(ids: readonly string[]): string[] {
    const q = this.db.prepare(
      "SELECT 1 FROM events WHERE id = ?1 UNION ALL SELECT 1 FROM rejected_events WHERE id = ?1 UNION ALL SELECT 1 FROM diagnostics WHERE id = ?1 LIMIT 1",
    );
    return ids.filter((id) => q.get(id) !== undefined);
  }

  /** Whether any of these raw record ids is already stored. */
  anyRawIdTaken(ids: readonly number[]): boolean {
    if (ids.length === 0) return false;
    let min = Infinity;
    let max = -Infinity;
    for (const id of ids) {
      if (id < min) min = id;
      if (id > max) max = id;
    }
    const inRange = Number((this.db.prepare("SELECT count(*) AS n FROM raw_records WHERE id BETWEEN ? AND ?").get(min, max) as { n: number }).n);
    if (inRange === 0) return false;
    const q = this.db.prepare("SELECT 1 FROM raw_records WHERE id = ?");
    return ids.some((id) => q.get(id) !== undefined);
  }

  /** Adds the device row an imported session refers to, unless the agent already knows that device (its own data wins). */
  insertDeviceIfAbsent(d: DeviceRow) {
    this.db
      .prepare("INSERT OR IGNORE INTO devices (id, platform, model, os_version, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(d.id, d.platform, d.model, d.os_version, d.first_seen_at, d.last_seen_at);
  }

  insertImportedSession(s: SessionRow) {
    this.db
      .prepare(
        `INSERT INTO capture_sessions (id, device_id, platform, app_identifier, app_version, app_version_code, gmp_app_id, android_user,
           started_at, ended_at, status, end_reason, device_start_epoch_ms, collector_command, parser_version, log_tags_before,
           log_tags_after, log_tags_restored, cleanup_pending, imported_at, capture_mode, platform_details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.id, s.device_id, s.platform, s.app_identifier, s.app_version, s.app_version_code, s.gmp_app_id, s.android_user,
        s.started_at, s.ended_at, s.status, s.end_reason, s.device_start_epoch_ms, s.collector_command, s.parser_version,
        s.log_tags_before, s.log_tags_after, s.log_tags_restored, s.cleanup_pending, s.imported_at, s.capture_mode ?? null, s.platform_details ?? null,
      );
  }

  /** `id` null: a new id is assigned. Returns the stored id. */
  insertImportedRaw(sessionId: string, r: { id: number | null; seq: number; received_at: string; source: string; raw_text: string; parse_status: string }): number {
    if (r.id === null) return this.insertRaw(sessionId, r.seq, r.received_at, r.source, r.raw_text, r.parse_status);
    this.db
      .prepare("INSERT INTO raw_records (id, capture_session_id, seq, received_at, source, raw_text, parse_status) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(r.id, sessionId, r.seq, r.received_at, r.source, r.raw_text, r.parse_status);
    return r.id;
  }

  insertImportedEvent(e: NormalizedEvent, typesUpgraded: boolean, links: Array<{ rawRecordId: number; role: string }>) {
    this.insertEvent(e, links.map((l) => ({ rawId: l.rawRecordId, role: l.role })));
    if (typesUpgraded) this.db.prepare("UPDATE events SET types_upgraded = 1 WHERE id = ?").run(e.id);
  }

  insertImportedDiagnostic(d: { id: string; sessionId: string; source: string; code: string; severity: string; message: string; at: string; rawIds: number[] }) {
    this.s.insertDiag.run(d.id, d.sessionId, d.source, d.code, d.severity, d.message, d.at);
    for (const r of d.rawIds) this.s.linkDiag.run(d.id, r);
  }

  // --- QA rule sets ------------------------------------------------------------

  getRuleSetRow(appIdentifier: string): RuleSetRow | undefined {
    const r = this.db.prepare("SELECT * FROM rule_sets WHERE app_identifier = ?").get(appIdentifier) as Row | undefined;
    return r ? { app_identifier: String(r.app_identifier), json: String(r.json), revision: Number(r.revision), updated_at: String(r.updated_at) } : undefined;
  }

  listRuleSetRows(): RuleSetRow[] {
    return (this.db.prepare("SELECT * FROM rule_sets ORDER BY app_identifier").all() as Row[]).map((r) => ({
      app_identifier: String(r.app_identifier),
      json: String(r.json),
      revision: Number(r.revision),
      updated_at: String(r.updated_at),
    }));
  }

  /**
   * Compare-and-set: writes only if the stored revision is still `baseRevision`
   * (null: no row yet). Returns the new revision, or null when it changed meanwhile.
   */
  putRuleSet(appIdentifier: string, json: string, baseRevision: number | null, now: string): number | null {
    return this.transaction(() => {
      const current = this.getRuleSetRow(appIdentifier);
      if ((current?.revision ?? null) !== baseRevision) return null;
      const revision = (current?.revision ?? 0) + 1;
      this.db
        .prepare(
          `INSERT INTO rule_sets (app_identifier, json, revision, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(app_identifier) DO UPDATE SET json = excluded.json, revision = excluded.revision, updated_at = excluded.updated_at`,
        )
        .run(appIdentifier, json, revision, now);
      return revision;
    });
  }

  deleteRuleSet(appIdentifier: string): boolean {
    return Number(this.db.prepare("DELETE FROM rule_sets WHERE app_identifier = ?").run(appIdentifier).changes) > 0;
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
      .prepare("SELECT * FROM rejected_events WHERE capture_session_id = ? ORDER BY device_epoch_ms, received_timestamp, rowid")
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
