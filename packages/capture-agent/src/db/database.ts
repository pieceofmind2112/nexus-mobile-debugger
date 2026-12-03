/**
 * SQLite via Node's built-in `node:sqlite` (no native addon). Schema changes go
 * through numbered migrations only.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial capture schema",
    sql: `
      CREATE TABLE devices (
        id            TEXT PRIMARY KEY,
        platform      TEXT NOT NULL,
        model         TEXT,
        os_version    TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at  TEXT NOT NULL
      );

      CREATE TABLE capture_sessions (
        id                    TEXT PRIMARY KEY,
        device_id             TEXT NOT NULL REFERENCES devices(id),
        platform              TEXT NOT NULL,
        app_identifier        TEXT NOT NULL,
        app_version           TEXT,
        app_version_code      TEXT,
        gmp_app_id            TEXT,
        android_user          INTEGER,
        started_at            TEXT NOT NULL,
        ended_at              TEXT,
        status                TEXT NOT NULL,
        end_reason            TEXT,
        device_start_epoch_ms INTEGER,
        collector_command     TEXT NOT NULL,
        parser_version        TEXT NOT NULL,
        log_tags_before       TEXT,
        log_tags_after        TEXT,
        log_tags_restored     INTEGER,
        cleanup_pending       INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX capture_sessions_device ON capture_sessions(device_id, started_at);

      CREATE TABLE raw_records (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        capture_session_id TEXT NOT NULL REFERENCES capture_sessions(id) ON DELETE CASCADE,
        seq                INTEGER NOT NULL,
        received_at        TEXT NOT NULL,
        source             TEXT NOT NULL,
        raw_text           TEXT NOT NULL,
        parse_status       TEXT NOT NULL
      );
      CREATE INDEX raw_records_session ON raw_records(capture_session_id, seq);

      CREATE TABLE events (
        id                 TEXT PRIMARY KEY,
        capture_session_id TEXT NOT NULL REFERENCES capture_sessions(id) ON DELETE CASCADE,
        event_name         TEXT NOT NULL,
        app_identifier     TEXT NOT NULL,
        record_kind        TEXT NOT NULL,
        device_timestamp   TEXT,
        device_epoch_ms    INTEGER,
        received_timestamp TEXT NOT NULL,
        normalized_json    TEXT NOT NULL,
        parser_version     TEXT NOT NULL,
        parse_confidence   TEXT NOT NULL,
        types_upgraded     INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX events_session_time ON events(capture_session_id, device_epoch_ms);
      CREATE INDEX events_name ON events(event_name);
      CREATE INDEX events_received ON events(received_timestamp);

      CREATE TABLE event_raw_records (
        event_id      TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        raw_record_id INTEGER NOT NULL REFERENCES raw_records(id) ON DELETE CASCADE,
        role          TEXT NOT NULL,
        PRIMARY KEY (event_id, raw_record_id, role)
      );
      CREATE INDEX event_raw_records_raw ON event_raw_records(raw_record_id);

      CREATE TABLE rejected_events (
        id                 TEXT PRIMARY KEY,
        capture_session_id TEXT NOT NULL REFERENCES capture_sessions(id) ON DELETE CASCADE,
        event_name         TEXT NOT NULL,
        reason             TEXT NOT NULL,
        app_identifier     TEXT NOT NULL,
        device_timestamp   TEXT,
        device_epoch_ms    INTEGER,
        received_timestamp TEXT NOT NULL,
        parser_version     TEXT NOT NULL
      );
      CREATE INDEX rejected_events_session ON rejected_events(capture_session_id, device_epoch_ms);

      CREATE TABLE rejected_event_raw_records (
        rejected_event_id TEXT NOT NULL REFERENCES rejected_events(id) ON DELETE CASCADE,
        raw_record_id     INTEGER NOT NULL REFERENCES raw_records(id) ON DELETE CASCADE,
        PRIMARY KEY (rejected_event_id, raw_record_id)
      );

      CREATE TABLE diagnostics (
        id                 TEXT PRIMARY KEY,
        capture_session_id TEXT NOT NULL REFERENCES capture_sessions(id) ON DELETE CASCADE,
        source             TEXT NOT NULL,
        code               TEXT NOT NULL,
        severity           TEXT NOT NULL,
        message            TEXT NOT NULL,
        created_at         TEXT NOT NULL
      );
      CREATE INDEX diagnostics_session ON diagnostics(capture_session_id, created_at);

      CREATE TABLE diagnostic_raw_records (
        diagnostic_id TEXT NOT NULL REFERENCES diagnostics(id) ON DELETE CASCADE,
        raw_record_id INTEGER NOT NULL REFERENCES raw_records(id) ON DELETE CASCADE,
        PRIMARY KEY (diagnostic_id, raw_record_id)
      );
    `,
  },
  {
    version: 2,
    name: "imported sessions",
    sql: `
      ALTER TABLE capture_sessions ADD COLUMN imported_at TEXT;
      CREATE INDEX capture_sessions_started ON capture_sessions(started_at);
    `,
  },
  {
    version: 3,
    name: "qa rule sets",
    // One rule set per app package (a ga4md.rules document, validated on every
    // write and read). Findings are never stored: they are computed from the
    // events and the current rules whenever they are read.
    sql: `
      CREATE TABLE rule_sets (
        app_identifier TEXT PRIMARY KEY,
        json           TEXT NOT NULL,
        revision       INTEGER NOT NULL,
        updated_at     TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: "ios capture sessions",
    // capture_mode: iOS "stream" (no relaunch) or "launch_debug" (relaunched
    // with -FIRDebugEnabled); NULL for Android sessions. platform_details: JSON
    // with what the capture depended on (tool versions, DEVELOPER_DIR, the
    // devicectl identifier, where the device time and zone came from).
    sql: `
      ALTER TABLE capture_sessions ADD COLUMN capture_mode TEXT;
      ALTER TABLE capture_sessions ADD COLUMN platform_details TEXT;
    `,
  },
];

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync): number[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const done = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map((r) => Number(r.version)),
  );
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(m.version, m.name, new Date().toISOString());
      db.exec("COMMIT");
      applied.push(m.version);
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return applied;
}
