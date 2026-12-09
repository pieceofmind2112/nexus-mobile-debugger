/**
 * SQLite via Node's built-in `node:sqlite` (no native addon). Schema changes go
 * through numbered migrations only.
 */
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentStartError, secureDbFiles } from "../runtime/data-dir.ts";
import type { Logger } from "../runtime/logger.ts";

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
    // One rule set per app package (a nexus-mobile.rules document, validated on every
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
  {
    version: 5,
    name: "settings and retention runs",
    // settings: one JSON document per key (e.g. "retention"), validated on
    // every read and write. retention_runs: what each retention run deleted,
    // so the UI can show the last run and the log has a durable twin.
    sql: `
      CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        json       TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE retention_runs (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        ran_at            TEXT NOT NULL,
        trigger           TEXT NOT NULL,
        settings_json     TEXT NOT NULL,
        deleted_sessions  INTEGER NOT NULL,
        deleted_events    INTEGER NOT NULL,
        deleted_raw_lines INTEGER NOT NULL,
        skipped_active    INTEGER NOT NULL,
        bytes_freed       INTEGER NOT NULL,
        session_ids_json  TEXT NOT NULL
      );
      CREATE INDEX capture_sessions_status ON capture_sessions(status);
    `,
  },
  {
    version: 6,
    name: "collector processes",
    // The pid of each running session's collector (adb logcat /
    // idevicesyslog). SIGKILL does not reach an agent's children, so the next
    // agent start stops a collector that a killed agent left running.
    sql: `
      CREATE TABLE collector_processes (
        capture_session_id TEXT PRIMARY KEY REFERENCES capture_sessions(id) ON DELETE CASCADE,
        pid                INTEGER NOT NULL,
        spawned_at         TEXT NOT NULL
      );
    `,
  },
  {
    version: 7,
    name: "capture pauses",
    // Milestone 7: each pause of a capture, on the host clock. While paused the
    // collector is stopped and nothing from the device is stored; the row
    // records the gap. ended_at is NULL while the capture is paused (at most
    // one open pause per session). end_reason: resumed | stopped |
    // agent_exited_without_stopping. resume_device_epoch_ms: Android, the
    // `logcat -T` value used on resume. dropped_lines: lines that reached the
    // agent after the pause began and were discarded, plus lines from the
    // paused window that logcat printed again after the resume (also discarded).
    sql: `
      CREATE TABLE capture_pauses (
        id                     INTEGER PRIMARY KEY AUTOINCREMENT,
        capture_session_id     TEXT NOT NULL REFERENCES capture_sessions(id) ON DELETE CASCADE,
        started_at             TEXT NOT NULL,
        ended_at               TEXT,
        end_reason             TEXT,
        resume_device_epoch_ms INTEGER,
        dropped_lines          INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX capture_pauses_session ON capture_pauses(capture_session_id, started_at);
      CREATE UNIQUE INDEX capture_pauses_one_open ON capture_pauses(capture_session_id) WHERE ended_at IS NULL;
    `,
  },
  {
    version: 8,
    name: "rule set format id",
    // Milestone 9: a rule set saved by Milestone 7 still carries the format id
    // it had before the Milestone 8 rename ("ga4md.rules"). Milestone 8 read it
    // as "nexus-mobile.rules" and wrote the new id only on the next save;
    // Milestone 9 reads only the new id, so stored rows are rewritten here
    // once, or those rules would stop loading. This is the only place the old
    // id may appear in the code. Only the format field changes (revision and
    // updated_at are kept: it is not an edit). No other table stores a format
    // id: settings and retention_runs hold retention settings, capture_sessions
    // holds tool details and log tags, and an imported session export's rule
    // set is not stored. A row that is not valid JSON is left as it is (reading
    // it fails, as before). Idempotent: a second run, or a database without old
    // ids, matches no row.
    sql: `
      UPDATE rule_sets
         SET json = json_set(json, '$.format', 'nexus-mobile.rules')
       WHERE json_valid(json) AND json_extract(json, '$.format') = 'ga4md.rules';
    `,
  },
  {
    version: 9,
    name: "saved events and runs",
    // Milestone 12. saved_events: bookmarks on stored events (nothing copied).
    // saved_runs: a named stored session; qa_json is its QA frozen when it was
    // saved (a SessionQa, validated on every read), so a later rule change does
    // not change an old comparison. At most one baseline per app. Deleting a
    // session removes both through the foreign keys. Retention keeps a session
    // that is a run or holds a saved event, and counts them in skipped_saved.
    sql: `
      CREATE TABLE saved_events (
        event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
        saved_at TEXT NOT NULL
      );
      CREATE INDEX saved_events_saved_at ON saved_events(saved_at);
      CREATE TABLE saved_runs (
        id                 TEXT PRIMARY KEY,
        capture_session_id TEXT NOT NULL UNIQUE REFERENCES capture_sessions(id) ON DELETE CASCADE,
        app_identifier     TEXT NOT NULL,
        name               TEXT NOT NULL,
        saved_at           TEXT NOT NULL,
        is_baseline        INTEGER NOT NULL DEFAULT 0,
        qa_json            TEXT NOT NULL
      );
      CREATE UNIQUE INDEX saved_runs_one_baseline ON saved_runs(app_identifier) WHERE is_baseline = 1;
      ALTER TABLE retention_runs ADD COLUMN skipped_saved INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    name: "sequences",
    // Milestone 17. One row per sequence (a nexus-mobile.sequence document,
    // validated on every write and read). Results are never stored: they are
    // computed from the events whenever a test is read. Names are unique per
    // app. Kept like rule sets: retention never touches them, and "Delete all
    // local data" removes them only with the rule sets.
    sql: `
      CREATE TABLE sequences (
        id             TEXT PRIMARY KEY,
        app_identifier TEXT NOT NULL,
        name           TEXT NOT NULL,
        json           TEXT NOT NULL,
        revision       INTEGER NOT NULL,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        UNIQUE (app_identifier, name)
      );
    `,
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
/** Pre-migration backups kept in <data dir>/backups. */
export const BACKUPS_KEPT = 3;

export interface OpenOptions {
  /** Where to copy an existing database before migrating it (null: no backup). */
  backupDir?: string | null;
  log?: Logger;
  now?: () => Date;
}

/** Schema version recorded in the file (0 for a new or empty database). */
export function schemaVersion(db: DatabaseSync): number {
  const t = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!t) return 0;
  const r = db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as { v: number | null };
  return Number(r.v ?? 0);
}

export function openDatabase(path: string, opts: OpenOptions = {}): DatabaseSync {
  const file = path !== ":memory:";
  if (file) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // Create it 0600 before SQLite does: its -wal and -shm files copy the main file's mode.
    if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
    secureDbFiles(path, opts.log);
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  // Deleted sessions are overwritten in the file, not left in free pages.
  db.exec("PRAGMA secure_delete = ON");
  if (file) db.exec("PRAGMA journal_mode = WAL");
  const from = schemaVersion(db);
  if (from > SCHEMA_VERSION) {
    db.close();
    throw new AgentStartError(
      "db_newer_than_agent",
      `the database ${path} is at schema version ${from}, newer than this agent supports (${SCHEMA_VERSION})`,
      "Run the newer version of the agent, or point NEXUS_MOBILE_DATA_DIR at another directory. The file was not changed.",
    );
  }
  if (file && from > 0 && from < SCHEMA_VERSION && opts.backupDir) backupBeforeMigration(db, opts.backupDir, from, opts);
  const applied = migrate(db);
  if (applied.length > 0) opts.log?.info("db.migrated", { applied, version: SCHEMA_VERSION });
  if (file) secureDbFiles(path, opts.log);
  return db;
}

/** A consistent copy (VACUUM INTO includes the WAL) before any migration of an existing database. */
export function backupBeforeMigration(db: DatabaseSync, dir: string, from: number, opts: OpenOptions = {}): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const ts = (opts.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const target = join(dir, `agent-v${from}-${ts}.sqlite`);
  db.prepare("VACUUM INTO ?").run(target);
  chmodSync(target, 0o600);
  opts.log?.info("db.backup_created", { path: target, fromVersion: from, toVersion: SCHEMA_VERSION, bytes: statSync(target).size });
  const ours = readdirSync(dir).filter((f) => /^agent-v\d+-[0-9TZ-]+\.sqlite$/.test(f)).sort();
  const removed = ours.slice(0, Math.max(0, ours.length - BACKUPS_KEPT));
  for (const f of removed) rmSync(join(dir, f), { force: true });
  if (removed.length > 0) opts.log?.info("db.backups_pruned", { removed });
  return target;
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
