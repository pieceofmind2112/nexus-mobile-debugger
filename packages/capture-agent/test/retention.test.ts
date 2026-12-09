/**
 * Milestone 6: session deletion, retention and migration 5.
 * Every database here is in scratch space or in memory.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { DEFAULT_RETENTION, planRetention, type RetentionInput, type RetentionSettings } from "@nexus-mobile/event-engine";
import { MIGRATIONS, openDatabase, schemaVersion, SCHEMA_VERSION } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { createLogger } from "../src/runtime/logger.ts";
import { buildServer } from "../src/server/app.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { DataManager, type DataManagerDeps } from "../src/services/data-management.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const scratch = (name: string) => mkdtempSync(join(tmpdir(), `nexus-mobile-m6-${name}-`));
const NOW = new Date("2026-12-03T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const row = (id: string, startedDaysAgo: number, extra: Partial<RetentionInput> = {}): RetentionInput => ({
  sessionId: id, startedAt: daysAgo(startedDaysAgo), importedAt: null, deviceId: SERIAL, appIdentifier: PKG, platform: "android", status: "stopped",
  events: 10, rawLines: 100, dataBytes: 1024 * 1024, active: false, ...extra,
});
const settings = (s: Partial<RetentionSettings>): RetentionSettings => ({ ...DEFAULT_RETENTION, ...s });

describe("retention planner (pure)", () => {
  const rows = [row("a", 40), row("b", 20), row("c", 10), row("d", 5), row("e", 1)];

  test("no limits: nothing is deleted", () => {
    expect(planRetention(rows, DEFAULT_RETENTION, NOW).candidates).toEqual([]);
  });

  test("age: older than maxAgeDays, oldest first", () => {
    const p = planRetention(rows, settings({ maxAgeDays: 15 }), NOW);
    expect(p.candidates.map((c) => [c.sessionId, c.reasons])).toEqual([["a", ["age"]], ["b", ["age"]]]);
    expect(p.totals).toMatchObject({ sessions: 5, keptSessions: 3, deleteEvents: 20, deleteRawLines: 200 });
  });

  test("count: the newest maxSessions are kept", () => {
    expect(planRetention(rows, settings({ maxSessions: 2 }), NOW).candidates.map((c) => c.sessionId)).toEqual(["a", "b", "c"]);
  });

  test("size: newest first until the limit, then every older session (not the ones that happen to fit)", () => {
    const sized = [row("big-old", 9, { dataBytes: 1 }), row("mid", 5, { dataBytes: 3 * 1024 * 1024 }), row("new", 1, { dataBytes: 2 * 1024 * 1024 })];
    const p = planRetention(sized, settings({ maxDataMiB: 4 }), NOW);
    expect(p.candidates.map((c) => [c.sessionId, c.reasons])).toEqual([["big-old", ["size"]], ["mid", ["size"]]]);
  });

  test("an active session is never a candidate; it is reported and still counts as kept", () => {
    const withActive = [row("old-active", 90, { active: true, status: "running" }), ...rows];
    const p = planRetention(withActive, settings({ maxAgeDays: 15, maxSessions: 1 }), NOW);
    expect(p.candidates.map((c) => c.sessionId)).not.toContain("old-active");
    expect(p.skippedActive.map((c) => c.sessionId)).toEqual(["old-active"]);
    // e (newest) is kept by count; everything else goes.
    expect(p.candidates.map((c) => c.sessionId)).toEqual(["a", "b", "c", "d"]);
  });

  test("a saved session (saved run or saved events) is never a candidate; it is reported and still counts as kept", () => {
    const withSaved = [row("old-saved", 90, { saved: true }), ...rows];
    const p = planRetention(withSaved, settings({ maxAgeDays: 15, maxSessions: 1 }), NOW);
    expect(p.candidates.map((c) => c.sessionId)).toEqual(["a", "b", "c", "d"]);
    expect(p.skippedSaved?.map((c) => c.sessionId)).toEqual(["old-saved"]);
    expect(p.skippedSaved?.[0].reasons).toEqual(expect.arrayContaining(["age"]));
    expect(p.skippedActive).toEqual([]);
    // Within the limits, a saved session is simply kept, not listed.
    expect(planRetention([row("new-saved", 1, { saved: true })], settings({ maxAgeDays: 15 }), NOW).skippedSaved).toEqual([]);
  });

  test("imported sessions age from the import time", () => {
    const p = planRetention([row("imp", 400, { importedAt: daysAgo(1) })], settings({ maxAgeDays: 30 }), NOW);
    expect(p.candidates).toEqual([]);
  });

  test("deterministic: the same rows in another order give the same plan", () => {
    const a = planRetention(rows, settings({ maxSessions: 3, maxAgeDays: 30 }), NOW);
    const b = planRetention([...rows].reverse(), settings({ maxSessions: 3, maxAgeDays: 30 }), NOW);
    expect(b).toEqual(a);
  });
});

/** A repository with `n` stored sessions with raw lines and events, started i days ago. */
function seeded(ages: number[]) {
  const repo = new Repository(openDatabase(":memory:"));
  repo.upsertDevice({ id: SERIAL, platform: "android" }, NOW.toISOString());
  ages.forEach((age, i) => {
    const id = `ses_${String(i).padStart(2, "0")}`;
    repo.createSession({
      id, deviceId: SERIAL, appIdentifier: PKG, androidUser: 0, startedAt: daysAgo(age), deviceStartEpochMs: 0,
      collectorCommand: ["adb"], parserVersion: "x", logTagsBefore: {},
    });
    for (let k = 0; k < 3; k++) repo.insertRaw(id, k, daysAgo(age), "logcat", `line ${k} of ${id}`, "event");
    repo.endSession(id, { status: "stopped", endedAt: daysAgo(age), reason: "user_requested", logTagsAfter: {}, restored: true, cleanupPending: false });
  });
  return repo;
}

function dataManager(repo: Repository, active: Set<string> = new Set(), extra: Partial<DataManagerDeps> = {}) {
  const lines: string[] = [];
  const logger = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
  const notes: unknown[] = [];
  const dm = new DataManager({
    repo, isSessionActive: (id) => active.has(id), hasActiveCaptures: () => active.size > 0, logger, now: () => NOW, notify: (n) => notes.push(n), ...extra,
  });
  return { dm, lines, notes };
}

describe("retention runs and deletion", () => {
  test("the preview is exactly what a run deletes, and the run is logged with counts", () => {
    const repo = seeded([60, 45, 30, 20, 10, 5, 1]);
    const { dm, lines, notes } = dataManager(repo);
    dm.saveRetentionSettings(settings({ enabled: true, maxAgeDays: 25, maxSessions: 4 }));
    const preview = dm.preview();
    const run = dm.run("manual", preview.candidates.map((c) => c.sessionId));
    expect(run.sessionIds.sort()).toEqual(preview.candidates.map((c) => c.sessionId).sort());
    expect(run.deletedSessions).toBe(preview.candidates.length);
    expect(run.deletedRawLines).toBe(preview.totals.deleteRawLines);
    // Age 25 days removes the 60/45/30-day-old sessions; the 4 newest are within the count.
    expect(repo.listSessions().map((s) => s.id).sort()).toEqual(["ses_03", "ses_04", "ses_05", "ses_06"]);
    const logged = lines.map((l) => JSON.parse(l)).find((l) => l.code === "retention.run");
    expect(logged).toMatchObject({ level: "info", trigger: "manual", deletedSessions: 3, deletedRawLines: 9, skippedActive: 0 });
    expect(dm.lastRun()).toMatchObject({ trigger: "manual", deletedSessions: 3 });
    expect(notes).toContainEqual({ type: "sessions.deleted", payload: { ids: run.sessionIds, all: false, trigger: "retention" } });
  });

  test("a run refuses if the plan changed since the preview (409 retention_preview_changed)", () => {
    const repo = seeded([60, 45, 1]);
    const { dm } = dataManager(repo);
    dm.saveRetentionSettings(settings({ maxAgeDays: 30 }));
    const stale = dm.preview().candidates.map((c) => c.sessionId).slice(0, 1);
    expect(() => dm.run("manual", stale)).toThrow(expect.objectContaining({ code: "retention_preview_changed", httpStatus: 409 }));
    expect(repo.countSessions()).toBe(3);
  });

  test("active sessions are never deleted: by retention, by bulk delete or by delete-all", () => {
    const repo = seeded([60, 45, 1]);
    const active = new Set(["ses_00"]);
    const { dm } = dataManager(repo, active);
    dm.saveRetentionSettings(settings({ enabled: true, maxAgeDays: 30 }));
    const run = dm.runAutomatic("timer");
    expect(run?.sessionIds).toEqual(["ses_01"]);
    expect(run?.skippedActive).toBe(1);
    expect(repo.getSession("ses_00")).toBeDefined();
    expect(() => dm.deleteSessions(["ses_02", "ses_00"])).toThrow(expect.objectContaining({ code: "session_active" }));
    expect(repo.getSession("ses_02")).toBeDefined(); // all or nothing
    expect(() => dm.deleteAll({ includeRuleSets: true, includeLogs: false })).toThrow(expect.objectContaining({ code: "captures_running" }));
    expect(repo.countSessions()).toBe(2);
  });

  test("saved sessions are kept by retention (counted in skippedSaved) and need includeSaved to be deleted by hand", () => {
    const repo = seeded([60, 45, 1]);
    repo.insertSavedRun({ id: "run_00", capture_session_id: "ses_00", app_identifier: PKG, name: "baseline", saved_at: NOW.toISOString(), qa_json: "{}" });
    const { dm, lines } = dataManager(repo);
    dm.saveRetentionSettings(settings({ enabled: true, maxAgeDays: 30 }));
    expect(dm.preview().skippedSaved?.map((c) => c.sessionId)).toEqual(["ses_00"]);
    const run = dm.runAutomatic("timer");
    expect(run?.sessionIds).toEqual(["ses_01"]);
    expect(run?.skippedSaved).toBe(1);
    expect(dm.lastRun()).toMatchObject({ deletedSessions: 1, skippedSaved: 1 });
    expect(lines.map((l) => JSON.parse(l)).find((l) => l.code === "retention.run")).toMatchObject({ skippedSaved: 1 });
    expect(() => dm.deleteSessions(["ses_02", "ses_00"])).toThrow(
      expect.objectContaining({ code: "session_saved", httpStatus: 409, details: { saved: [{ sessionId: "ses_00", runName: "baseline", savedEvents: 0 }] } }),
    );
    expect(repo.countSessions()).toBe(2); // all or nothing
    expect(dm.deleteSessions(["ses_02", "ses_00"], { includeSaved: true })).toEqual({ deleted: 2, ids: ["ses_02", "ses_00"] });
    expect(repo.getSavedRun("run_00")).toBeUndefined();
  });

  test("automatic runs do nothing while retention is off (the default)", () => {
    const repo = seeded([999]);
    const { dm } = dataManager(repo);
    expect(dm.retentionSettings().settings).toEqual(DEFAULT_RETENTION);
    expect(dm.runAutomatic("startup")).toBeNull();
    expect(repo.countSessions()).toBe(1);
  });

  test("bulk delete removes every listed session with its raw lines; unknown ids delete nothing", () => {
    const repo = seeded([3, 2, 1]);
    const { dm } = dataManager(repo);
    expect(() => dm.deleteSessions(["ses_00", "nope"])).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(repo.countSessions()).toBe(3);
    expect(dm.deleteSessions(["ses_00", "ses_01"])).toEqual({ deleted: 2, ids: ["ses_00", "ses_01"] });
    expect(repo.listRaw("ses_00", { limit: 10, afterId: 0 })).toEqual([]);
    expect(repo.countSessions()).toBe(1);
  });

  test("delete-all removes sessions and devices, keeps rule sets unless asked, keeps settings", () => {
    const repo = seeded([3, 2]);
    repo.putRuleSet(PKG, JSON.stringify({ format: "nexus-mobile.rules" }), null, NOW.toISOString());
    const { dm, notes } = dataManager(repo);
    dm.saveRetentionSettings(settings({ maxSessions: 5 }));
    expect(dm.deleteAll({ includeRuleSets: false, includeLogs: false })).toMatchObject({ deletedSessions: 2, deletedRuleSets: 0 });
    expect(repo.countSessions()).toBe(0);
    expect(repo.getDevice(SERIAL)).toBeUndefined();
    expect(repo.getRuleSetRow(PKG)).toBeDefined();
    expect(dm.retentionSettings().settings.maxSessions).toBe(5);
    expect(notes).toContainEqual({ type: "sessions.deleted", payload: { ids: [], all: true, trigger: "delete_all" } });
  });

  test("delete-all compacts the file so deleted raw lines are not left in it", () => {
    const dir = scratch("compact");
    const path = join(dir, "agent.sqlite");
    const db = openDatabase(path);
    const repo = new Repository(db);
    repo.upsertDevice({ id: SERIAL, platform: "android" }, NOW.toISOString());
    repo.createSession({ id: "ses_x", deviceId: SERIAL, appIdentifier: PKG, androidUser: 0, startedAt: NOW.toISOString(), deviceStartEpochMs: 0, collectorCommand: ["adb"], parserVersion: "x", logTagsBefore: {} });
    for (let i = 0; i < 2000; i++) repo.insertRaw("ses_x", i, NOW.toISOString(), "logcat", `MARKER_RAW_LINE_${i} ${"x".repeat(200)}`, "event");
    repo.endSession("ses_x", { status: "stopped", endedAt: NOW.toISOString(), reason: "user_requested", logTagsAfter: {}, restored: true, cleanupPending: false });
    repo.checkpoint();
    // A pre-migration backup holds the same captured data: delete-all removes it too, and only it.
    const backups = join(dir, "backups");
    mkdirSync(backups);
    writeFileSync(join(backups, "agent-v4-2026-12-03T17-00-00-000Z.sqlite"), "MARKER_RAW_LINE_ copy");
    writeFileSync(join(backups, "notes.txt"), "not ours");
    const { dm } = dataManager(repo, new Set(), { backupDir: backups });
    const r = dm.deleteAll({ includeRuleSets: false, includeLogs: false });
    db.close();
    expect(r.deletedSessions).toBe(1);
    expect(r.deletedBackups).toBe(1);
    expect(readdirSync(backups)).toEqual(["notes.txt"]);
    const bytes = readFileSync(path);
    expect(bytes.includes("MARKER_RAW_LINE_")).toBe(false);
    // An empty v9 file is a few pages larger than v8 (two tables, two indexes); the 2000 raw lines were ~460 KiB.
    expect(statSync(path).size).toBeLessThan(256 * 1024);
  });
});

describe("migration 5 and data-dir upgrade", () => {
  /** A database exactly as Milestone 5 left it: migrations 1-4, with a stored session. */
  function v4Database(path: string) {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version <= 4)) {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(m.version, m.name, NOW.toISOString());
    }
    db.prepare("INSERT INTO devices VALUES (?, 'android', 'SM-G991U1', '15', ?, ?)").run(SERIAL, NOW.toISOString(), NOW.toISOString());
    db.prepare(
      `INSERT INTO capture_sessions (id, device_id, platform, app_identifier, started_at, status, collector_command, parser_version)
       VALUES ('ses_v4', ?, 'android', ?, ?, 'stopped', '["adb"]', '1.0.0')`,
    ).run(SERIAL, PKG, NOW.toISOString());
    db.prepare("INSERT INTO raw_records (capture_session_id, seq, received_at, source, raw_text, parse_status) VALUES ('ses_v4', 0, ?, 'logcat', 'a raw line', 'event')").run(NOW.toISOString());
    db.close();
  }

  test("a v4 database is backed up (0600), then migrated (5: settings, retention runs; 6: collector processes; 7: capture pauses; 8: rule set format id; 9: saved events and runs) with its history intact", () => {
    const dir = scratch("v4");
    const path = join(dir, "agent.sqlite");
    v4Database(path);
    const lines: string[] = [];
    const log = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
    const db = openDatabase(path, { backupDir: join(dir, "backups"), log, now: () => NOW });
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(10); // Milestone 17: migration 10 (sequences)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(["settings", "retention_runs", "collector_processes", "capture_pauses", "saved_events", "saved_runs"]));
    const repo = new Repository(db);
    expect(repo.getSession("ses_v4")).toMatchObject({ status: "stopped", app_identifier: PKG });
    expect(repo.listRaw("ses_v4", { limit: 10, afterId: 0 })).toHaveLength(1);
    expect(repo.getSetting("retention")).toBeUndefined();
    db.close();

    const backups = readdirSync(join(dir, "backups"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^agent-v4-2026-12-03T12-00-00-000Z\.sqlite$/);
    const b = join(dir, "backups", backups[0]);
    expect((statSync(b).mode & 0o777).toString(8)).toBe("600");
    const old = new DatabaseSync(b, { readOnly: true });
    expect(schemaVersion(old)).toBe(4);
    expect((old.prepare("SELECT count(*) AS n FROM raw_records").get() as { n: number }).n).toBe(1);
    old.close();
    const codes = lines.map((l) => JSON.parse(l).code);
    expect(codes).toEqual(expect.arrayContaining(["db.backup_created", "db.migrated"]));
  });

  test("an up-to-date database is not backed up again; a new one gets no backup", () => {
    const dir = scratch("fresh");
    openDatabase(join(dir, "agent.sqlite"), { backupDir: join(dir, "backups") }).close();
    openDatabase(join(dir, "agent.sqlite"), { backupDir: join(dir, "backups") }).close();
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  test("a database from a newer agent is refused and left untouched (db_newer_than_agent)", () => {
    const dir = scratch("newer");
    const path = join(dir, "agent.sqlite");
    openDatabase(path).close();
    const db = new DatabaseSync(path);
    db.prepare("INSERT INTO schema_migrations VALUES (99, 'future', ?)").run(NOW.toISOString());
    db.close();
    const before = readFileSync(path);
    expect(() => openDatabase(path, { backupDir: join(dir, "backups") })).toThrow(expect.objectContaining({ code: "db_newer_than_agent" }));
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  test("only the last 3 backups are kept", () => {
    const dir = scratch("prune");
    for (let i = 0; i < 5; i++) {
      const path = join(dir, `db${i}.sqlite`);
      v4Database(path);
      openDatabase(path, { backupDir: join(dir, "backups"), now: () => new Date(NOW.getTime() + i * 1000) }).close();
    }
    expect(readdirSync(join(dir, "backups")).sort()).toEqual([
      "agent-v4-2026-12-03T12-00-02-000Z.sqlite",
      "agent-v4-2026-12-03T12-00-03-000Z.sqlite",
      "agent-v4-2026-12-03T12-00-04-000Z.sqlite",
    ]);
  });

  test("deleted rows are overwritten in the file (secure_delete)", () => {
    const db = openDatabase(":memory:");
    expect((db.prepare("PRAGMA secure_delete").get() as { secure_delete: number }).secure_delete).toBe(1);
  });
});

describe("deletion and retention over the API", () => {
  test("bulk delete, retention preview/run and settings; a capturing session is refused", async () => {
    const adb = new FakeAdb();
    const repo = seeded([60, 1]);
    const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => "/fake/adb", repo, timing: { killGraceMs: 500 } });
    const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => "/fake/adb", token: "t0ken-0123456789", host: "127.0.0.1", port: 4173 });
    const h = { host: "127.0.0.1:4173", authorization: "Bearer t0ken-0123456789", "content-type": "application/json" };
    try {
      const cap = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/start`, headers: h, payload: { packageName: PKG } });
      expect(cap.statusCode).toBe(201);
      const live = cap.json().capture.sessionId as string;
      await waitFor(() => repo.countEvents(live) > 0, 8000, "events");

      const del = await app.inject({ method: "POST", url: "/api/sessions/delete", headers: h, payload: { ids: ["ses_01", live] } });
      expect(del.statusCode).toBe(409);
      expect(del.json().error).toMatchObject({ code: "session_active", details: { activeSessionIds: [live] } });
      expect((await app.inject({ method: "DELETE", url: `/api/sessions/${live}`, headers: { host: h.host, authorization: h.authorization } })).statusCode).toBe(409);

      expect((await app.inject({ method: "PUT", url: "/api/settings/retention", headers: h, payload: { enabled: true, maxAgeDays: 0, maxSessions: null, maxDataMiB: null } })).statusCode).toBe(400);
      const saved = await app.inject({ method: "PUT", url: "/api/settings/retention", headers: h, payload: { enabled: false, maxAgeDays: null, maxSessions: 1, maxDataMiB: null } });
      expect(saved.json().settings.maxSessions).toBe(1);
      const preview = (await app.inject({ method: "POST", url: "/api/retention/preview", headers: h, payload: {} })).json();
      // The capturing session is the newest and is kept; both stored ones go.
      expect(preview.candidates.map((c: { sessionId: string }) => c.sessionId)).toEqual(["ses_00", "ses_01"]);
      const run = await app.inject({ method: "POST", url: "/api/retention/run", headers: h, payload: { expectedIds: ["ses_00", "ses_01"] } });
      expect(run.json().run).toMatchObject({ deletedSessions: 2, trigger: "manual" });
      expect(repo.getSession(live)).toBeDefined();

      const all = await app.inject({ method: "POST", url: "/api/data/delete-all", headers: h, payload: { confirm: "delete all local data" } });
      expect(all.statusCode).toBe(409);
      expect(all.json().error.code).toBe("captures_running");
      expect((await app.inject({ method: "POST", url: "/api/data/delete-all", headers: h, payload: { confirm: "yes" } })).statusCode).toBe(400);
    } finally {
      await manager.stopAll("test");
      await app.close();
    }
  });
});
