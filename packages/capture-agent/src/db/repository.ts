import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { ACTIVE_SESSION_STATUSES, type NormalizedEvent, type PauseInterval, type SessionStatus } from "@nexus-mobile/event-engine";

export const newId = (prefix: "ses" | "evt" | "rej" | "diag" | "run" | "seq") => `${prefix}_${randomUUID()}`;

export type { SessionStatus };

/** The protocol's list (paused included since Milestone 7), so the two can never drift apart. */
export const ACTIVE_STATUSES: readonly SessionStatus[] = ACTIVE_SESSION_STATUSES;

export interface PauseRow {
  id: number;
  capture_session_id: string;
  started_at: string;
  ended_at: string | null;
  end_reason: PauseInterval["endReason"];
  resume_device_epoch_ms: number | null;
  dropped_lines: number;
}

export const pauseInterval = (r: Pick<PauseRow, "started_at" | "ended_at" | "end_reason">): PauseInterval => ({
  startedAt: r.started_at,
  endedAt: r.ended_at,
  endReason: r.end_reason,
});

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
  /** Milestone 7: the session's pauses, oldest first. */
  pauses: PauseInterval[];
  /** Milestone 12: the run this session is, and how many of its events are saved. */
  saved_run: { id: string; name: string; isBaseline: boolean } | null;
  saved_event_count: number;
};

/** Milestone 12. */
export interface SavedRunRow {
  id: string;
  capture_session_id: string;
  app_identifier: string;
  name: string;
  saved_at: string;
  is_baseline: number;
  qa_json: string;
}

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

/** Milestone 17. */
export interface SequenceRow {
  id: string;
  app_identifier: string;
  name: string;
  json: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

const sequenceRow = (r: Row): SequenceRow => ({
  id: String(r.id),
  app_identifier: String(r.app_identifier),
  name: String(r.name),
  json: String(r.json),
  revision: Number(r.revision),
  created_at: String(r.created_at),
  updated_at: String(r.updated_at),
});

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

  /** The pid of the session's current collector process (replaced on every respawn). */
  setCollectorPid(sessionId: string, pid: number, at: string) {
    this.db.prepare("INSERT OR REPLACE INTO collector_processes (capture_session_id, pid, spawned_at) VALUES (?, ?, ?)").run(sessionId, pid, at);
  }

  collectorPid(sessionId: string): number | null {
    const r = this.db.prepare("SELECT pid FROM collector_processes WHERE capture_session_id = ?").get(sessionId) as { pid: number } | undefined;
    return r ? Number(r.pid) : null;
  }

  clearCollectorPid(sessionId: string) {
    this.db.prepare("DELETE FROM collector_processes WHERE capture_session_id = ?").run(sessionId);
  }

  endSession(id: string, e: { status: SessionStatus; endedAt: string; reason: string; logTagsAfter: Record<string, string> | null; restored: boolean | null; cleanupPending: boolean }) {
    this.clearCollectorPid(id);
    this.db
      .prepare(
        `UPDATE capture_sessions SET status = ?, ended_at = ?, end_reason = ?, log_tags_after = ?, log_tags_restored = ?, cleanup_pending = ?
          WHERE id = ?`,
      )
      .run(e.status, e.endedAt, e.reason, e.logTagsAfter ? JSON.stringify(e.logTagsAfter) : null, e.restored === null ? null : e.restored ? 1 : 0, e.cleanupPending ? 1 : 0, id);
  }

  // --- pauses (Milestone 7) ----------------------------------------------------

  /** Opens a pause. Fails (unique index) if the session already has an open one. */
  beginPause(sessionId: string, at: string): number {
    return Number(this.db.prepare("INSERT INTO capture_pauses (capture_session_id, started_at) VALUES (?, ?)").run(sessionId, at).lastInsertRowid);
  }

  /** Closes the session's open pause, if any. */
  endPause(sessionId: string, e: { at: string; reason: NonNullable<PauseInterval["endReason"]>; resumeDeviceEpochMs?: number | null }) {
    this.db
      .prepare("UPDATE capture_pauses SET ended_at = ?, end_reason = ?, resume_device_epoch_ms = ? WHERE capture_session_id = ? AND ended_at IS NULL")
      .run(e.at, e.reason, e.resumeDeviceEpochMs ?? null, sessionId);
  }

  /** Adds lines discarded during the session's open pause. */
  addPauseDroppedLines(sessionId: string, n: number) {
    if (n <= 0) return;
    this.db.prepare("UPDATE capture_pauses SET dropped_lines = dropped_lines + ? WHERE capture_session_id = ? AND ended_at IS NULL").run(n, sessionId);
  }

  /** Adds lines from a paused window that arrived after the resume (a logcat replay) to the session's latest pause. */
  addLatestPauseDroppedLines(sessionId: string, n: number) {
    if (n <= 0) return;
    this.db
      .prepare(
        `UPDATE capture_pauses SET dropped_lines = dropped_lines + ?
          WHERE id = (SELECT id FROM capture_pauses WHERE capture_session_id = ? ORDER BY started_at DESC, id DESC LIMIT 1)`,
      )
      .run(n, sessionId);
  }

  pauseRows(sessionId: string): PauseRow[] {
    return (this.db.prepare("SELECT * FROM capture_pauses WHERE capture_session_id = ? ORDER BY started_at, id").all(sessionId) as Row[]).map((r) => ({
      ...(r as unknown as PauseRow),
      dropped_lines: Number(r.dropped_lines),
      resume_device_epoch_ms: r.resume_device_epoch_ms === null ? null : Number(r.resume_device_epoch_ms),
    }));
  }

  pauses(sessionId: string): PauseInterval[] {
    return this.pauseRows(sessionId).map(pauseInterval);
  }

  /** Imports: the file's pauses, stored as given (an open one is closed at `closeOpenAt`). */
  insertPauses(sessionId: string, pauses: readonly PauseInterval[], closeOpenAt: string) {
    const st = this.db.prepare("INSERT INTO capture_pauses (capture_session_id, started_at, ended_at, end_reason) VALUES (?, ?, ?, ?)");
    for (const p of pauses) {
      if (p.endedAt === null) st.run(sessionId, p.startedAt, closeOpenAt > p.startedAt ? closeOpenAt : p.startedAt, p.endReason ?? "agent_exited_without_stopping");
      else st.run(sessionId, p.startedAt, p.endedAt, p.endReason);
    }
  }

  /**
   * Sessions a previous agent process left active (it crashed or was killed).
   * Each is closed as `aborted` / `agent_exited_without_stopping`, ended at its
   * last stored raw line (else its start), with a diagnostic saying when the
   * agent came back. Android sessions get a pending log-tag restore; iOS
   * captures change nothing on the device, so they need none.
   */
  abortOrphanedSessions(now: string): Array<SessionRow & { recovered_ended_at: string }> {
    const placeholders = ACTIVE_STATUSES.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT * FROM capture_sessions WHERE status IN (${placeholders}) ORDER BY started_at`).all(...ACTIVE_STATUSES) as unknown as SessionRow[];
    return this.transaction(() =>
      rows.map((r) => {
        const last = this.db.prepare("SELECT max(received_at) AS t FROM raw_records WHERE capture_session_id = ?").get(r.id) as { t: string | null };
        // A paused capture stopped collecting when the pause began, which can be after its last line.
        const open = this.db.prepare("SELECT started_at FROM capture_pauses WHERE capture_session_id = ? AND ended_at IS NULL").get(r.id) as { started_at: string } | undefined;
        let endedAt = last.t && last.t > r.started_at ? last.t : r.started_at;
        if (open && open.started_at > endedAt) endedAt = open.started_at;
        if (open) this.endPause(r.id, { at: endedAt, reason: "agent_exited_without_stopping" });
        const android = r.platform === "android";
        // Milestone 15: tags that were VERBOSE before the capture are left as found, as its Stop would have.
        const keptVerbose = android && tagsWereVerbose(r.log_tags_before);
        this.db
          .prepare("UPDATE capture_sessions SET status = 'aborted', ended_at = ?, end_reason = 'agent_exited_without_stopping', cleanup_pending = ? WHERE id = ?")
          .run(endedAt, android && !keptVerbose ? 1 : 0, r.id);
        this.insertDiagnostic({
          sessionId: r.id,
          source: "agent",
          code: "agent_restart_recovery",
          severity: "warning",
          message:
            `The agent stopped without closing this capture (it crashed or was killed while the session was ${r.status}). ` +
            (open
              ? `The session was closed when the agent started again at ${now}; it ends when its last pause began (${endedAt}). `
              : `The session was closed when the agent started again at ${now}; it ends at the last stored line (${endedAt}). `) +
            `Nothing the device logged after that is in this session.` +
            (keptVerbose
              ? " The Firebase log tags were already VERBOSE when this capture started, so they are left on (another capture may be using them)."
              : android
                ? " The Firebase log tags are restored as soon as the device is connected."
                : " iOS captures change nothing on the device, so there is nothing to restore."),
          rawIds: [],
          at: now,
        });
        // `status` is the state the crashed agent left (what the log reports); the row is now aborted.
        return { ...r, recovered_ended_at: endedAt };
      }),
    );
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
      (SELECT count(*) FROM diagnostics g WHERE g.capture_session_id = s.id) AS diagnostic_count,
      (SELECT count(*) FROM saved_events v JOIN events e ON e.id = v.event_id WHERE e.capture_session_id = s.id) AS saved_event_count,
      sr.id AS saved_run_id, sr.name AS saved_run_name, sr.is_baseline AS saved_run_baseline
    FROM capture_sessions s LEFT JOIN devices d ON d.id = s.device_id LEFT JOIN saved_runs sr ON sr.capture_session_id = s.id`;

  private listRow(r: Row): SessionListRow {
    const { saved_run_id, saved_run_name, saved_run_baseline, ...rest } = r;
    return {
      ...(rest as unknown as SessionListRow),
      saved_run: saved_run_id ? { id: String(saved_run_id), name: String(saved_run_name), isBaseline: Number(saved_run_baseline) === 1 } : null,
      saved_event_count: Number(r.saved_event_count),
      pauses: this.pauses(String(r.id)),
      event_count: Number(r.event_count),
      rejected_count: Number(r.rejected_count),
      raw_count: Number(r.raw_count),
      diagnostic_count: Number(r.diagnostic_count),
    };
  }

  /** Newest first. */
  listSessions(opts: { limit: number; offset: number } = { limit: -1, offset: 0 }): SessionListRow[] {
    return (this.db.prepare(`${Repository.LIST_SELECT} ORDER BY s.started_at DESC, s.rowid DESC LIMIT ? OFFSET ?`).all(opts.limit, opts.offset) as Row[]).map((r) =>
      this.listRow(r),
    );
  }

  countSessions(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM capture_sessions").get() as { n: number }).n);
  }

  getSessionListRow(id: string): SessionListRow | undefined {
    const r = this.db.prepare(`${Repository.LIST_SELECT} WHERE s.id = ?`).get(id) as Row | undefined;
    return r ? this.listRow(r) : undefined;
  }

  getDevice(id: string): DeviceRow | undefined {
    return this.db.prepare("SELECT * FROM devices WHERE id = ?").get(id) as unknown as DeviceRow | undefined;
  }

  deleteSession(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM capture_sessions WHERE id = ?").run(id).changes) > 0;
  }

  /** Deletes the sessions (with their raw lines, events, rejected events, diagnostics) in one transaction. */
  deleteSessions(ids: readonly string[]): number {
    const st = this.db.prepare("DELETE FROM capture_sessions WHERE id = ?");
    return this.transaction(() => ids.reduce((n, id) => n + Number(st.run(id).changes), 0));
  }

  existingSessionIds(ids: readonly string[]): string[] {
    const st = this.db.prepare("SELECT id FROM capture_sessions WHERE id = ?");
    return ids.filter((id) => st.get(id) !== undefined);
  }

  /** Every session with what retention needs: counts and the bytes of its stored capture text. */
  retentionRows(): Array<{
    id: string; started_at: string; imported_at: string | null; device_id: string; app_identifier: string; platform: string; status: string;
    events: number; raw_lines: number; data_bytes: number; saved: boolean;
  }> {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.started_at, s.imported_at, s.device_id, s.app_identifier, s.platform, s.status,
           (SELECT count(*) FROM events e WHERE e.capture_session_id = s.id) AS events,
           (SELECT count(*) FROM raw_records w WHERE w.capture_session_id = s.id) AS raw_lines,
           (SELECT coalesce(sum(length(CAST(w.raw_text AS BLOB))), 0) FROM raw_records w WHERE w.capture_session_id = s.id)
           + (SELECT coalesce(sum(length(CAST(e.normalized_json AS BLOB))), 0) FROM events e WHERE e.capture_session_id = s.id)
           + (SELECT coalesce(sum(length(CAST(g.message AS BLOB))), 0) FROM diagnostics g WHERE g.capture_session_id = s.id) AS data_bytes,
           (EXISTS (SELECT 1 FROM saved_runs sr WHERE sr.capture_session_id = s.id)
            OR EXISTS (SELECT 1 FROM saved_events v JOIN events e ON e.id = v.event_id WHERE e.capture_session_id = s.id)) AS saved
         FROM capture_sessions s`,
      )
      .all() as Row[];
    return rows.map((r) => ({
      id: String(r.id), started_at: String(r.started_at), imported_at: r.imported_at === null ? null : String(r.imported_at),
      device_id: String(r.device_id), app_identifier: String(r.app_identifier), platform: String(r.platform), status: String(r.status),
      events: Number(r.events), raw_lines: Number(r.raw_lines), data_bytes: Number(r.data_bytes), saved: Number(r.saved) === 1,
    }));
  }

  /** Everything captured: sessions (cascading), devices, retention history; optionally the QA rule sets. Settings are kept. */
  deleteAllCapturedData(opts: { ruleSets: boolean }): { sessions: number; ruleSets: number; sequences: number } {
    return this.transaction(() => {
      const sessions = Number(this.db.prepare("DELETE FROM capture_sessions").run().changes);
      this.db.prepare("DELETE FROM devices").run();
      this.db.prepare("DELETE FROM retention_runs").run();
      const ruleSets = opts.ruleSets ? Number(this.db.prepare("DELETE FROM rule_sets").run().changes) : 0;
      // Milestone 17: sequences go with the rule sets.
      const sequences = opts.ruleSets ? Number(this.db.prepare("DELETE FROM sequences").run().changes) : 0;
      return { sessions, ruleSets, sequences };
    });
  }

  /** Moves freed pages out of the WAL into the (secure_delete-zeroed) main file. */
  checkpoint() {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  /** Rewrites the file without free pages. Blocks the agent while it runs: only call it with no capture running. */
  vacuum() {
    this.db.exec("VACUUM");
    this.checkpoint();
  }

  // --- settings (migration 5) -------------------------------------------------

  getSetting(key: string): { json: string; updated_at: string } | undefined {
    return this.db.prepare("SELECT json, updated_at FROM settings WHERE key = ?").get(key) as unknown as { json: string; updated_at: string } | undefined;
  }

  putSetting(key: string, json: string, now: string) {
    this.db
      .prepare("INSERT INTO settings (key, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at")
      .run(key, json, now);
  }

  insertRetentionRun(r: {
    ranAt: string; trigger: string; settingsJson: string; deletedSessions: number; deletedEvents: number; deletedRawLines: number;
    skippedActive: number; skippedSaved: number; bytesFreed: number; sessionIds: string[];
  }): number {
    return Number(
      this.db
        .prepare(
          `INSERT INTO retention_runs (ran_at, trigger, settings_json, deleted_sessions, deleted_events, deleted_raw_lines, skipped_active, skipped_saved, bytes_freed, session_ids_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(r.ranAt, r.trigger, r.settingsJson, r.deletedSessions, r.deletedEvents, r.deletedRawLines, r.skippedActive, r.skippedSaved, r.bytesFreed, JSON.stringify(r.sessionIds))
        .lastInsertRowid,
    );
  }

  lastRetentionRun(): Row | undefined {
    return this.db.prepare("SELECT * FROM retention_runs ORDER BY id DESC LIMIT 1").get() as Row | undefined;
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

  // --- sequences (Milestone 17) -----------------------------------------------

  /** Newest updated first; one app or all. */
  listSequenceRows(appIdentifier?: string): SequenceRow[] {
    const rows = appIdentifier
      ? this.db.prepare("SELECT * FROM sequences WHERE app_identifier = ? ORDER BY updated_at DESC, rowid DESC").all(appIdentifier)
      : this.db.prepare("SELECT * FROM sequences ORDER BY updated_at DESC, rowid DESC").all();
    return (rows as Row[]).map(sequenceRow);
  }

  getSequenceRow(id: string): SequenceRow | undefined {
    const r = this.db.prepare("SELECT * FROM sequences WHERE id = ?").get(id) as Row | undefined;
    return r ? sequenceRow(r) : undefined;
  }

  /** False when the app already has a sequence of that name. */
  insertSequence(r: Omit<SequenceRow, "revision">): boolean {
    const taken = this.db.prepare("SELECT 1 FROM sequences WHERE app_identifier = ? AND name = ?").get(r.app_identifier, r.name);
    if (taken) return false;
    this.db
      .prepare("INSERT INTO sequences (id, app_identifier, name, json, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
      .run(r.id, r.app_identifier, r.name, r.json, r.created_at, r.updated_at);
    return true;
  }

  /**
   * Compare-and-set on the revision. Returns the new revision, `"changed"`
   * when the stored revision is no longer `baseRevision`, `"name_taken"` when
   * another sequence of the app has the name, `"missing"` when there is no row.
   */
  updateSequence(id: string, name: string, json: string, baseRevision: number, now: string): number | "changed" | "name_taken" | "missing" {
    return this.transaction(() => {
      const current = this.getSequenceRow(id);
      if (!current) return "missing";
      if (current.revision !== baseRevision) return "changed";
      const taken = this.db.prepare("SELECT 1 FROM sequences WHERE app_identifier = ? AND name = ? AND id <> ?").get(current.app_identifier, name, id);
      if (taken) return "name_taken";
      const revision = current.revision + 1;
      this.db.prepare("UPDATE sequences SET name = ?, json = ?, revision = ?, updated_at = ? WHERE id = ?").run(name, json, revision, now, id);
      return revision;
    });
  }

  deleteSequence(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM sequences WHERE id = ?").run(id).changes) > 0;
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

  // --- saved events and runs (migration 9) --------------------------------------

  eventExists(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM events WHERE id = ?").get(id) !== undefined;
  }

  /** Saves the event (idempotent): returns when it was saved, the first time. */
  saveEvent(eventId: string, now: string): string {
    this.db.prepare("INSERT OR IGNORE INTO saved_events (event_id, saved_at) VALUES (?, ?)").run(eventId, now);
    return String((this.db.prepare("SELECT saved_at FROM saved_events WHERE event_id = ?").get(eventId) as { saved_at: string }).saved_at);
  }

  unsaveEvent(eventId: string): boolean {
    return Number(this.db.prepare("DELETE FROM saved_events WHERE event_id = ?").run(eventId).changes) > 0;
  }

  eventSavedAt(eventId: string): string | null {
    const r = this.db.prepare("SELECT saved_at FROM saved_events WHERE event_id = ?").get(eventId) as { saved_at: string } | undefined;
    return r ? String(r.saved_at) : null;
  }

  savedEventIds(): string[] {
    return (this.db.prepare("SELECT event_id FROM saved_events ORDER BY saved_at DESC, rowid DESC").all() as Row[]).map((r) => String(r.event_id));
  }

  /** Milestone 15: the `saved.changed` payload. */
  savedTotals(): { events: number; runs: number } {
    const r = this.db.prepare("SELECT (SELECT count(*) FROM saved_events) AS events, (SELECT count(*) FROM saved_runs) AS runs").get() as Row;
    return { events: Number(r.events), runs: Number(r.runs) };
  }

  countSavedEvents(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM saved_events").get() as { n: number }).n);
  }

  /** Newest saved first, with the session fields the list shows. */
  listSavedEvents(opts: { limit: number; offset: number }): Array<{
    savedAt: string; event: NormalizedEvent;
    session: { id: string; device_id: string; platform: string; app_identifier: string; app_version: string | null; started_at: string; status: string; device_model: string | null };
  }> {
    const rows = this.db
      .prepare(
        `SELECT v.saved_at, e.normalized_json, s.id, s.device_id, s.platform, s.app_identifier, s.app_version, s.started_at, s.status, d.model AS device_model
           FROM saved_events v JOIN events e ON e.id = v.event_id JOIN capture_sessions s ON s.id = e.capture_session_id
           LEFT JOIN devices d ON d.id = s.device_id
          ORDER BY v.saved_at DESC, v.rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(opts.limit, opts.offset) as Row[];
    const opt = (v: unknown) => (v === null || v === undefined ? null : String(v));
    return rows.map((r) => ({
      savedAt: String(r.saved_at),
      event: JSON.parse(String(r.normalized_json)) as NormalizedEvent,
      session: {
        id: String(r.id), device_id: String(r.device_id), platform: String(r.platform), app_identifier: String(r.app_identifier),
        app_version: opt(r.app_version), started_at: String(r.started_at), status: String(r.status), device_model: opt(r.device_model),
      },
    }));
  }

  insertSavedRun(r: Omit<SavedRunRow, "is_baseline">) {
    this.db
      .prepare("INSERT INTO saved_runs (id, capture_session_id, app_identifier, name, saved_at, is_baseline, qa_json) VALUES (?, ?, ?, ?, ?, 0, ?)")
      .run(r.id, r.capture_session_id, r.app_identifier, r.name, r.saved_at, r.qa_json);
  }

  getSavedRun(id: string): SavedRunRow | undefined {
    return this.db.prepare("SELECT * FROM saved_runs WHERE id = ?").get(id) as unknown as SavedRunRow | undefined;
  }

  savedRunForSession(sessionId: string): SavedRunRow | undefined {
    return this.db.prepare("SELECT * FROM saved_runs WHERE capture_session_id = ?").get(sessionId) as unknown as SavedRunRow | undefined;
  }

  /** Newest saved first. */
  listSavedRuns(): SavedRunRow[] {
    return this.db.prepare("SELECT * FROM saved_runs ORDER BY saved_at DESC, rowid DESC").all() as unknown as SavedRunRow[];
  }

  renameSavedRun(id: string, name: string): boolean {
    return Number(this.db.prepare("UPDATE saved_runs SET name = ? WHERE id = ?").run(name, id).changes) > 0;
  }

  /** Makes the run its app's baseline (clearing the previous one) or clears it, in one transaction. */
  setBaseline(id: string, baseline: boolean): boolean {
    return this.transaction(() => {
      const run = this.getSavedRun(id);
      if (!run) return false;
      if (baseline) this.db.prepare("UPDATE saved_runs SET is_baseline = 0 WHERE app_identifier = ? AND id <> ?").run(run.app_identifier, id);
      this.db.prepare("UPDATE saved_runs SET is_baseline = ? WHERE id = ?").run(baseline ? 1 : 0, id);
      return true;
    });
  }

  deleteSavedRun(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM saved_runs WHERE id = ?").run(id).changes) > 0;
  }

  /** What is saved in each of these sessions (only sessions with something saved are listed). */
  savedInSessions(ids: readonly string[]): Array<{ sessionId: string; runName: string | null; savedEvents: number }> {
    const st = this.db.prepare(
      `SELECT (SELECT name FROM saved_runs WHERE capture_session_id = ?) AS run_name,
              (SELECT count(*) FROM saved_events v JOIN events e ON e.id = v.event_id WHERE e.capture_session_id = ?) AS saved_events`,
    );
    const out: Array<{ sessionId: string; runName: string | null; savedEvents: number }> = [];
    for (const id of ids) {
      const r = st.get(id, id) as Row;
      const runName = r.run_name === null || r.run_name === undefined ? null : String(r.run_name);
      const savedEvents = Number(r.saved_events);
      if (runName !== null || savedEvents > 0) out.push({ sessionId: id, runName, savedEvents });
    }
    return out;
  }
}

/** Milestone 15: a session's stored `log_tags_before` (JSON) had a tag already VERBOSE. */
function tagsWereVerbose(json: string | null): boolean {
  if (!json) return false;
  try {
    return Object.values(JSON.parse(json) as Record<string, unknown>).some((v) => v === "VERBOSE");
  } catch {
    return false;
  }
}
