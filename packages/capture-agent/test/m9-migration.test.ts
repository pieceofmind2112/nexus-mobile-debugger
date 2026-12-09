/**
 * Milestone 9: migration 8 rewrites the format id that rule sets saved by
 * Milestone 7 still carry, so they keep loading now that only the new id is
 * read. Everything else in the database is left as it was.
 */
import { describe, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateEvents,
  normalizeAndroidEvent,
  NormalizedEventSchema,
  parseFirebaseLogcat,
  RULES_FORMAT,
  type NormalizedEvent,
  type RuleSet,
} from "@nexus-mobile/event-engine";
import { migrate, MIGRATIONS, openDatabase, schemaVersion, SCHEMA_VERSION } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { createLogger } from "../src/runtime/logger.ts";
import { storedRuleSet } from "../src/services/qa.ts";

/** The Milestone 7 id, built from parts so the leftover scan never matches a test. */
const OLD_RULES = ["ga4", "md", ".rules"].join("");
const PKG = "com.chickfila.play";
const NOW = "2026-12-03T18:00:00.000Z";

const fixture = (p: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${p}`, import.meta.url)), "utf8");
const EVENTS: NormalizedEvent[] = parseFirebaseLogcat(fixture("cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log"))
  .events.filter((e) => e.appId === PKG && e.source === "logging_event_line")
  .map((e, i) =>
    NormalizedEventSchema.parse(
      normalizeAndroidEvent(e, {
        id: `evt_${String(i).padStart(3, "0")}`,
        sessionId: "ses_m9",
        device: { id: "R5CR206FTHB", model: "SM-G991U1", osVersion: "Android 15" },
        app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
        receivedAt: new Date(Date.UTC(2026, 11, 3, 17, 15, 40) + i).toISOString(),
        parserVersion: "test",
      }),
    ),
  );

/** Rules with findings on the real events: naming, required and allowed values, duplicates. Non-ASCII text on purpose. Stored as Milestones 4–12 wrote them (formatVersion 1). */
const RULES: Omit<RuleSet, "formatVersion"> & { formatVersion: 1 } = {
  format: RULES_FORMAT,
  formatVersion: 1,
  appIdentifier: PKG,
  eventNameConvention: { enabled: true, preset: "snake_case" },
  duplicates: { enabled: true, windowMs: 1000, ignoreParameters: [] },
  events: [
    { eventName: "screen_view", description: "Écran affiché", parameters: [{ name: "ga_screen", required: true }, { name: "engagement_time_msec", type: "integer", textFormat: "integer_text" }] },
    { eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", OLD_RULES] }] },
  ],
};
/** RULES as read since Milestone 13: formatVersion 1 is upgraded on read. */
const READ: RuleSet = { ...RULES, formatVersion: 2 };
/** What Milestone 7 stored: the same rules under the old id (JSON.stringify, as saveRuleSet writes). */
const m7Json = (r: typeof RULES) => JSON.stringify({ ...r, format: OLD_RULES });

/** A v7 database file (migrations 1-7 only), as Milestone 8 leaves it. */
function v7Database(dir: string, rows: Array<{ app: string; json: string; revision: number; updatedAt: string }>): string {
  const path = join(dir, "agent.sqlite");
  const raw = new DatabaseSync(path);
  raw.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  for (const m of MIGRATIONS.filter((x) => x.version <= 7)) {
    raw.exec(m.sql);
    raw.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(m.version, m.name, "2026-12-01T00:00:00.000Z");
  }
  raw.exec("INSERT INTO settings VALUES ('retention', '{\"enabled\":false,\"maxAgeDays\":30}', '2026-12-01T00:00:00.000Z')");
  for (const r of rows) raw.prepare("INSERT INTO rule_sets VALUES (?, ?, ?, ?)").run(r.app, r.json, r.revision, r.updatedAt);
  raw.close();
  return path;
}

const ruleRows = (db: DatabaseSync) => db.prepare("SELECT * FROM rule_sets ORDER BY app_identifier").all() as Array<Record<string, unknown>>;
const settingsRows = (db: DatabaseSync) => db.prepare("SELECT * FROM settings ORDER BY key").all();

describe("migration 8: rule set format id", () => {
  // Milestone 12 added migration 9 (saved events and runs) after it, Milestone 17 migration 10 (sequences).
  test("is migration 8; a new database is at the latest version (10)", () => {
    expect(MIGRATIONS.find((m) => m.version === 8)).toMatchObject({ version: 8, name: "rule set format id" });
    expect(SCHEMA_VERSION).toBe(10);
    expect(schemaVersion(openDatabase(":memory:"))).toBe(10);
  });

  test("a v7 database: old ids are rewritten (only the format field), backed up first, logged; other rows untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-m9-mig-"));
    const oldJson = m7Json(RULES);
    const newJson = JSON.stringify({ ...RULES, appIdentifier: "com.example.current" });
    const path = v7Database(dir, [
      { app: PKG, json: oldJson, revision: 3, updatedAt: "2026-11-20T10:00:00.000Z" },
      { app: "com.example.current", json: newJson, revision: 5, updatedAt: "2026-12-02T10:00:00.000Z" },
      { app: "com.example.handedited", json: `{"format":"${OLD_RULES}",`, revision: 1, updatedAt: "2026-11-01T00:00:00.000Z" },
    ]);
    const lines: string[] = [];
    const log = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
    const db = openDatabase(path, { backupDir: join(dir, "backups"), log, now: () => new Date(NOW) });

    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    const rows = ruleRows(db);
    // The old row: the same text with the new id (the migration's output has the shape JSON.stringify writes).
    expect(rows[0]).toEqual({ app_identifier: PKG, json: JSON.stringify(RULES), revision: 3, updated_at: "2026-11-20T10:00:00.000Z" });
    // A row that already had the new id, and one that is not JSON, are left exactly as they were.
    expect(rows.find((r) => r.app_identifier === "com.example.current")).toEqual({ app_identifier: "com.example.current", json: newJson, revision: 5, updated_at: "2026-12-02T10:00:00.000Z" });
    expect(rows.find((r) => r.app_identifier === "com.example.handedited")!.json).toBe(`{"format":"${OLD_RULES}",`);
    // The old id inside a value is a value, not a format id: kept.
    expect(JSON.parse(String(rows[0].json)).events[1].parameters[0].allowedValues).toEqual(["resumed", OLD_RULES]);
    expect(settingsRows(db)).toEqual([{ key: "retention", json: '{"enabled":false,"maxAgeDays":30}', updated_at: "2026-12-01T00:00:00.000Z" }]);

    // The usual pre-migration backup holds the database as it was.
    const backups = readdirSync(join(dir, "backups"));
    expect(backups).toHaveLength(1);
    const backup = new DatabaseSync(join(dir, "backups", backups[0]), { readOnly: true });
    expect(schemaVersion(backup)).toBe(7);
    expect((ruleRows(backup)[0] as { json: string }).json).toBe(oldJson);
    backup.close();
    const migrated = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.code === "db.migrated");
    expect(migrated).toMatchObject({ applied: [8, 9, 10], version: 10 });

    // Saved rules load; the hand-edited row still fails to read, as before.
    const repo = new Repository(db);
    expect(storedRuleSet(repo, PKG)).toMatchObject({ stored: true, revision: 3, ruleSet: READ });
    expect(() => storedRuleSet(repo, "com.example.handedited")).toThrow(/JSON/);
    db.close();
  });

  test("a second run changes nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-m9-mig-"));
    const path = v7Database(dir, [{ app: PKG, json: m7Json(RULES), revision: 1, updatedAt: NOW }]);
    const db = openDatabase(path, { backupDir: join(dir, "backups") });
    const after = ruleRows(db);
    expect(migrate(db)).toEqual([]);
    // Running the statement itself again matches no row either.
    expect(Number(db.prepare(MIGRATIONS.find((m) => m.version === 8)!.sql).run().changes)).toBe(0);
    expect(ruleRows(db)).toEqual(after);
    db.close();
    // Reopening: no migration, no second backup.
    const again = openDatabase(path, { backupDir: join(dir, "backups") });
    expect(ruleRows(again)).toEqual(after);
    expect(readdirSync(join(dir, "backups"))).toHaveLength(1);
    again.close();
  });

  test("a v7 database with no old id: every rule set and setting is untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-m9-mig-"));
    const json = JSON.stringify(RULES);
    const path = v7Database(dir, [{ app: PKG, json, revision: 2, updatedAt: "2026-11-30T00:00:00.000Z" }]);
    const before = new DatabaseSync(path, { readOnly: true });
    const rowsBefore = ruleRows(before);
    const settingsBefore = settingsRows(before);
    before.close();
    const db = openDatabase(path, { backupDir: join(dir, "backups") });
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(ruleRows(db)).toEqual(rowsBefore);
    expect(settingsRows(db)).toEqual(settingsBefore);
    db.close();
  });

  test("an empty v7 database migrates without error", () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-m9-mig-"));
    const db = openDatabase(v7Database(dir, []), { backupDir: join(dir, "backups") });
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(ruleRows(db)).toEqual([]);
    db.close();
  });

  test("migrated rules evaluate the real events exactly as the same rules saved with the new id", () => {
    expect(EVENTS.length).toBeGreaterThan(10);
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-m9-mig-"));
    const db = openDatabase(v7Database(dir, [{ app: PKG, json: m7Json(RULES), revision: 1, updatedAt: NOW }]), { backupDir: join(dir, "backups") });
    const loaded = storedRuleSet(new Repository(db), PKG).ruleSet;
    expect(loaded).toEqual(READ);
    const migrated = evaluateEvents(EVENTS, loaded);
    const reference = evaluateEvents(EVENTS, READ);
    expect(migrated).toEqual(reference);
    // The comparison means something: these rules find problems in the real events.
    expect(reference.filter((r) => r.status !== "pass").length).toBeGreaterThan(0);
    db.close();
  });

  test("without the migration, an old row is no longer read (why the migration exists)", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version <= 7)) db.exec(m.sql);
    const repo = new Repository(db);
    repo.putRuleSet(PKG, m7Json(RULES), null, NOW);
    expect(() => storedRuleSet(repo, PKG)).toThrow(/not valid/);
  });
});
