/**
 * Milestone 7 storage: migration 7 (capture_pauses), recovery of a session an
 * agent left paused, and session export/import with and without pauses.
 */
import { describe, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIVE_SESSION_STATUSES, checkSessionExport } from "@nexus-mobile/event-engine";
import { MIGRATIONS, openDatabase, schemaVersion, SCHEMA_VERSION } from "../src/db/database.ts";
import { ACTIVE_STATUSES, Repository } from "../src/db/repository.ts";
import { exportSession, importSession } from "../src/services/session-transfer.ts";

const META = { agentVersion: "0.1.0", now: "2026-12-03T18:00:00.000Z" };

function sessionWith(repo: Repository, id: string, status: "running" | "paused" | "stopped" = "stopped") {
  repo.upsertDevice({ id: "R5CR206FTHB", platform: "android", model: "SM-G991U1", osVersion: "Android 15" }, "2026-12-03T17:00:00.000Z");
  repo.createSession({
    id, deviceId: "R5CR206FTHB", appIdentifier: "com.chickfila.play", startedAt: "2026-12-03T17:00:00.000Z", deviceStartEpochMs: 1,
    collectorCommand: ["adb", "logcat"], parserVersion: "1.0.0",
  });
  repo.setSessionStatus(id, status);
  repo.insertRaw(id, 1, "2026-12-03T17:00:05.000Z", "logcat", "2026-12-03 11:00:05.000 -0600 10248 3712 6447 V FA-SVC  : hello", "unrecognised");
}

describe("migration 7: capture_pauses", () => {
  test("adds the table with its indexes; one open pause per session; rows go with their session", () => {
    expect(MIGRATIONS.find((m) => m.version === 7)).toMatchObject({ version: 7, name: "capture pauses" });
    const db = openDatabase(":memory:");
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'capture_pauses'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(expect.arrayContaining(["capture_pauses_session", "capture_pauses_one_open"]));
    const repo = new Repository(db);
    sessionWith(repo, "ses_a", "paused");
    repo.beginPause("ses_a", "2026-12-03T17:01:00.000Z");
    expect(() => repo.beginPause("ses_a", "2026-12-03T17:02:00.000Z")).toThrow(/UNIQUE/);
    repo.addPauseDroppedLines("ses_a", 3);
    repo.endPause("ses_a", { at: "2026-12-03T17:03:00.000Z", reason: "resumed", resumeDeviceEpochMs: 42 });
    repo.addLatestPauseDroppedLines("ses_a", 2);
    expect(repo.pauseRows("ses_a")).toEqual([
      expect.objectContaining({ started_at: "2026-12-03T17:01:00.000Z", ended_at: "2026-12-03T17:03:00.000Z", end_reason: "resumed", resume_device_epoch_ms: 42, dropped_lines: 5 }),
    ]);
    // A second pause after the first one ended is allowed.
    repo.beginPause("ses_a", "2026-12-03T17:04:00.000Z");
    expect(repo.pauses("ses_a").map((p) => p.endedAt)).toEqual(["2026-12-03T17:03:00.000Z", null]);
    expect(repo.getSessionListRow("ses_a")!.pauses).toHaveLength(2);
    repo.deleteSession("ses_a");
    expect(repo.pauseRows("ses_a")).toEqual([]);
  });

  test("a v6 database migrates to the current version with its sessions intact", () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-m7-mig-"));
    const path = join(dir, "agent.sqlite");
    // Build a v6 file by applying migrations 1-6 only.
    const raw = new DatabaseSync(path);
    raw.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version <= 6)) {
      raw.exec(m.sql);
      raw.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(m.version, m.name, "2026-12-01T00:00:00.000Z");
    }
    raw.exec("INSERT INTO devices VALUES ('R5CR206FTHB', 'android', NULL, NULL, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')");
    raw.exec(`INSERT INTO capture_sessions (id, device_id, platform, app_identifier, started_at, status, collector_command, parser_version)
              VALUES ('ses_v6', 'R5CR206FTHB', 'android', 'com.chickfila.play', '2026-12-01T00:00:00Z', 'stopped', '[]', '1.0.0')`);
    raw.close();
    const db = openDatabase(path, { backupDir: join(dir, "backups") });
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    const repo = new Repository(db);
    expect(repo.getSession("ses_v6")).toMatchObject({ status: "stopped" });
    expect(repo.pauses("ses_v6")).toEqual([]);
    db.close();
  });

  test("paused is an active status for the agent and the protocol (retention and deletion keep it)", () => {
    expect(ACTIVE_SESSION_STATUSES).toContain("paused");
    expect(ACTIVE_STATUSES).toBe(ACTIVE_SESSION_STATUSES);
  });
});

describe("recovery of a session left paused", () => {
  test("closed as aborted at the start of its open pause (after its last line); the pause is closed too", () => {
    const repo = new Repository(openDatabase(":memory:"));
    sessionWith(repo, "ses_p", "paused");
    repo.beginPause("ses_p", "2026-12-03T17:10:00.000Z");
    const [r] = repo.abortOrphanedSessions("2026-12-03T18:00:00.000Z");
    expect(r).toMatchObject({ id: "ses_p", status: "paused", recovered_ended_at: "2026-12-03T17:10:00.000Z" });
    expect(repo.getSession("ses_p")).toMatchObject({ status: "aborted", ended_at: "2026-12-03T17:10:00.000Z", end_reason: "agent_exited_without_stopping" });
    expect(repo.pauses("ses_p")).toEqual([{ startedAt: "2026-12-03T17:10:00.000Z", endedAt: "2026-12-03T17:10:00.000Z", endReason: "agent_exited_without_stopping" }]);
  });

  test("a running session with only closed pauses still ends at its last line", () => {
    const repo = new Repository(openDatabase(":memory:"));
    sessionWith(repo, "ses_r", "running");
    repo.beginPause("ses_r", "2026-12-03T17:00:01.000Z");
    repo.endPause("ses_r", { at: "2026-12-03T17:00:02.000Z", reason: "resumed" });
    repo.abortOrphanedSessions("2026-12-03T18:00:00.000Z");
    expect(repo.getSession("ses_r")!.ended_at).toBe("2026-12-03T17:00:05.000Z");
  });
});

describe("export and import with pauses", () => {
  test("pauses round-trip; a session without pauses exports no `pauses` field and imports as before", () => {
    const src = new Repository(openDatabase(":memory:"));
    sessionWith(src, "ses_x");
    src.beginPause("ses_x", "2026-12-03T17:01:00.000Z");
    src.endPause("ses_x", { at: "2026-12-03T17:02:00.000Z", reason: "resumed" });
    src.beginPause("ses_x", "2026-12-03T17:03:00.000Z");
    src.endPause("ses_x", { at: "2026-12-03T17:04:00.000Z", reason: "stopped" });
    sessionWith(src, "ses_y");

    const withPauses = exportSession(src, "ses_x", META)!;
    expect(withPauses.formatVersion).toBe(2);
    expect(withPauses.session.pauses).toEqual([
      { startedAt: "2026-12-03T17:01:00.000Z", endedAt: "2026-12-03T17:02:00.000Z", endReason: "resumed" },
      { startedAt: "2026-12-03T17:03:00.000Z", endedAt: "2026-12-03T17:04:00.000Z", endReason: "stopped" },
    ]);
    const without = exportSession(src, "ses_y", META)!;
    expect("pauses" in without.session).toBe(false);
    expect(checkSessionExport(JSON.parse(JSON.stringify(withPauses))).ok).toBe(true);

    const dst = new Repository(openDatabase(":memory:"));
    const a = importSession(dst, JSON.parse(JSON.stringify(withPauses)), { copy: false, now: META.now });
    expect(dst.pauses(a.sessionId)).toEqual(withPauses.session.pauses);
    const b = importSession(dst, JSON.parse(JSON.stringify(without)), { copy: false, now: META.now });
    expect(dst.pauses(b.sessionId)).toEqual([]);
  });

  test("a file exported while paused imports as aborted, with its open pause closed where the session ends", () => {
    const src = new Repository(openDatabase(":memory:"));
    sessionWith(src, "ses_z", "paused");
    src.beginPause("ses_z", "2026-12-03T17:05:00.000Z");
    const file = JSON.parse(JSON.stringify(exportSession(src, "ses_z", META)!));
    expect(file.session).toMatchObject({ status: "paused", pauses: [{ endedAt: null, endReason: null }] });
    const dst = new Repository(openDatabase(":memory:"));
    const r = importSession(dst, file, { copy: false, now: META.now });
    expect(r.statusChanged).toEqual({ from: "paused", to: "aborted" });
    expect(dst.getSession(r.sessionId)!.ended_at).toBe(META.now);
    expect(dst.pauses(r.sessionId)).toEqual([{ startedAt: "2026-12-03T17:05:00.000Z", endedAt: META.now, endReason: "agent_exited_without_stopping" }]);
  });

  test("a malformed pause is refused by the import check", () => {
    const src = new Repository(openDatabase(":memory:"));
    sessionWith(src, "ses_w");
    const file = JSON.parse(JSON.stringify(exportSession(src, "ses_w", META)!));
    file.session.pauses = [{ startedAt: "yesterday", endedAt: null, endReason: null }];
    expect(checkSessionExport(file).ok).toBe(false);
  });
});
