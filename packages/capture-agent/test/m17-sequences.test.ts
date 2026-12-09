/**
 * Sequences (Milestone 17) through the HTTP API: migration 10, create / update
 * / delete with revisions, tests on a saved run and on a running capture, the
 * `sequences.changed` message, and Delete all local data.
 *
 * The session is a real capture: fake adb replays the redacted Galaxy S21
 * fixture through the real collector, parser and ingest code.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  DeleteAllResultSchema,
  newSequence,
  SequenceListSchema,
  SequenceTestResponseSchema,
  StoredSequenceSchema,
  type AgentNotification,
  type Sequence,
} from "@nexus-mobile/event-engine";
import { DatabaseSync } from "node:sqlite";
import { migrate, MIGRATIONS, openDatabase, schemaVersion } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { createLogger } from "../src/runtime/logger.ts";
import { buildServer } from "../src/server/app.ts";
import { AgentBus } from "../src/server/ws-hub.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const TOKEN = "test-token-0123456789";
const auth = { host: "127.0.0.1:4173", authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const adb = new FakeAdb();
const db = openDatabase(":memory:");
const repo = new Repository(db);
const lines: string[] = [];
const logger = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
const bus = new AgentBus();
const notes: AgentNotification[] = [];
bus.subscribe((n) => notes.push(n));
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, logger, bus });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const send = (method: "POST" | "PUT", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });
const del = (url: string) => app.inject({ method: "DELETE", url, headers: auth });
const changed = () => notes.filter((n) => n.type === "sequences.changed");

/** The S21 journey, order only: Featured → Cowz World click → start-up screen → start → character select. */
const JOURNEY: Sequence = {
  ...newSequence(PKG, "Featured → Cowz World"),
  strict: false,
  steps: [
    { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] },
    { eventName: "element_click", conditions: [{ parameter: "name", check: "equals", value: "cowz_world" }] },
    { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "cowz_world_start_up" }] },
    { eventName: "cowz_world_start" },
    { eventName: "cowz_world_character_select" },
  ],
};

let sessionId = "";
let runId = "";

beforeAll(async () => {
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  sessionId = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

describe("migration 10", () => {
  test("creates the sequences table with names unique per app", () => {
    expect(MIGRATIONS.at(-1)).toMatchObject({ version: 10, name: "sequences" });
    const fresh = openDatabase(":memory:");
    expect(schemaVersion(fresh)).toBe(10);
    const cols = (fresh.prepare("PRAGMA table_info(sequences)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(["id", "app_identifier", "name", "json", "revision", "created_at", "updated_at"]);
  });

  test("a version 9 database migrates to 10 with its rows intact", () => {
    const d = new DatabaseSync(":memory:");
    d.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version <= 9)) {
      d.exec(m.sql);
      d.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(m.version, m.name, "2026-12-09T00:00:00.000Z");
    }
    d.prepare("INSERT INTO rule_sets VALUES (?, ?, ?, ?)").run(PKG, "{}", 1, "2026-12-09T00:00:00.000Z");
    expect(schemaVersion(d)).toBe(9);
    expect(migrate(d)).toEqual([10]);
    expect(schemaVersion(d)).toBe(10);
    expect(d.prepare("SELECT count(*) AS n FROM rule_sets").get()).toEqual({ n: 1 });
    expect(d.prepare("SELECT count(*) AS n FROM sequences").get()).toEqual({ n: 0 });
  });
});

describe("create, update, delete", () => {
  let id = "";

  test("create: 201, listed, announced once, logged without the name", async () => {
    const r = await send("POST", "/api/sequences", { sequence: JOURNEY });
    expect(r.statusCode).toBe(201);
    const s = StoredSequenceSchema.parse(r.json());
    id = s.id;
    expect(s).toMatchObject({ revision: 1, sequence: JOURNEY });
    expect(id).toMatch(/^seq_/);
    expect(changed()).toEqual([{ type: "sequences.changed", payload: { appIdentifier: PKG } }]);
    const list = SequenceListSchema.parse((await get(`/api/sequences?app=${PKG}`)).json());
    expect(list.sequences.map((x) => x.id)).toEqual([id]);
    expect(SequenceListSchema.parse((await get("/api/sequences?app=com.other.app")).json()).sequences).toEqual([]);
    const log = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.code === "sequence.changed");
    expect(log).toEqual([expect.objectContaining({ action: "created" })]);
    expect(JSON.stringify(log)).not.toContain("Cowz");
  });

  test("an invalid sequence is refused with its issues; a second one with the same name is name_taken", async () => {
    const bad = await send("POST", "/api/sequences", { sequence: { ...JOURNEY, steps: [] } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid_sequence");
    expect(bad.json().error.details.issues[0]).toBe("Steps: a sequence needs at least one step");
    const dup = await send("POST", "/api/sequences", { sequence: JOURNEY });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("name_taken");
    const other = await send("POST", "/api/sequences", { sequence: { ...JOURNEY, name: "Second" } });
    expect(other.statusCode).toBe(201);
    expect((await send("PUT", `/api/sequences/${id}`, { sequence: { ...JOURNEY, name: "Second" }, baseRevision: 1 })).json().error.code).toBe("name_taken");
    expect((await del(`/api/sequences/${other.json().id}`)).statusCode).toBe(204);
  });

  test("update: compare-and-set on the revision; the app cannot change", async () => {
    const before = changed().length;
    const ok = await send("PUT", `/api/sequences/${id}`, { sequence: { ...JOURNEY, description: "v2" }, baseRevision: 1 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ revision: 2, sequence: { description: "v2" } });
    expect(changed().length).toBe(before + 1);
    const stale = await send("PUT", `/api/sequences/${id}`, { sequence: JOURNEY, baseRevision: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({ code: "sequence_changed", details: { currentRevision: 2 } });
    const moved = await send("PUT", `/api/sequences/${id}`, { sequence: { ...JOURNEY, appIdentifier: "com.other.app" }, baseRevision: 2 });
    expect(moved.statusCode).toBe(400);
    expect(moved.json().error.code).toBe("app_mismatch");
    expect((await send("PUT", "/api/sequences/seq_nope", { sequence: JOURNEY, baseRevision: 1 })).statusCode).toBe(404);
  });

  test("a stored row edited by hand is refused on read", async () => {
    repo.insertSequence({ id: "seq_hand", app_identifier: PKG, name: "hand", json: '{"format":"nexus-mobile.sequence"}', created_at: "x", updated_at: "x" });
    const r = await get("/api/sequences");
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe("stored_sequence_invalid");
    expect(repo.deleteSequence("seq_hand")).toBe(true);
  });

  test("delete: 204, announced; again 404", async () => {
    const extra = StoredSequenceSchema.parse((await send("POST", "/api/sequences", { sequence: { ...JOURNEY, name: "Gone" } })).json());
    const before = changed().length;
    expect((await del(`/api/sequences/${extra.id}`)).statusCode).toBe(204);
    expect(changed().length).toBe(before + 1);
    expect((await del(`/api/sequences/${extra.id}`)).statusCode).toBe(404);
  });
});

describe("test", () => {
  const seqId = () => repo.listSequenceRows(PKG)[0].id;

  test("on a running capture: open, the journey passed", async () => {
    expect(manager.isSessionActive(sessionId)).toBe(true);
    const r = SequenceTestResponseSchema.parse((await get(`/api/sequences/${seqId()}/test?session=${sessionId}`)).json());
    expect(r.open).toBe(true);
    expect(r.session).toMatchObject({ id: sessionId, appIdentifier: PKG });
    expect(r.result.windowEventCount).toBe(26);
    expect(r.result.summary.passed).toBeGreaterThanOrEqual(1);
  });

  test("on a saved run after Stop: not open; the window narrows; window errors are 400", async () => {
    await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
    const run = await send("POST", "/api/saved-runs", { sessionId, name: "S21 run" });
    expect(run.statusCode).toBe(201);
    runId = run.json().run.id;
    const r = SequenceTestResponseSchema.parse((await get(`/api/sequences/${seqId()}/test?session=${sessionId}`)).json());
    expect(r.open).toBe(false);
    const ids = ((await get(`/api/sessions/${sessionId}/events?limit=1000&order=asc`)).json().events as Array<{ id: string }>).map((e) => e.id);
    const narrowed = SequenceTestResponseSchema.parse((await get(`/api/sequences/${seqId()}/test?session=${sessionId}&from=${ids[20]}`)).json());
    expect(narrowed.result.windowEventCount).toBe(6);
    const reversed = await get(`/api/sequences/${seqId()}/test?session=${sessionId}&from=${ids[20]}&to=${ids[2]}`);
    expect(reversed.statusCode).toBe(400);
    expect(reversed.json().error.code).toBe("window_reversed");
    expect((await get(`/api/sequences/${seqId()}/test?session=${sessionId}&from=evt_nope`)).json().error.code).toBe("window_event_not_found");
    expect(runId).toMatch(/^run_/);
  });

  test("another app's sequence: different_apps; unknown session: 404", async () => {
    const other = StoredSequenceSchema.parse((await send("POST", "/api/sequences", { sequence: { ...JOURNEY, appIdentifier: "com.other.app" } })).json());
    const r = await get(`/api/sequences/${other.id}/test?session=${sessionId}`);
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("different_apps");
    expect((await get(`/api/sequences/${seqId()}/test?session=ses_nope`)).statusCode).toBe(404);
  });
});

describe("Delete all local data", () => {
  test("keeps sequences without includeRuleSets, removes them (announced per app) with it", async () => {
    const keep = DeleteAllResultSchema.parse((await send("POST", "/api/data/delete-all", { confirm: "delete all local data", includeRuleSets: false, includeLogs: false })).json());
    expect(keep.deletedSequences).toBe(0);
    expect(repo.listSequenceRows().length).toBe(2);
    const before = changed().length;
    const all = DeleteAllResultSchema.parse((await send("POST", "/api/data/delete-all", { confirm: "delete all local data", includeRuleSets: true, includeLogs: false })).json());
    expect(all.deletedSequences).toBe(2);
    expect(repo.listSequenceRows()).toEqual([]);
    expect(
      changed()
        .slice(before)
        .map((n) => (n.payload as { appIdentifier: string }).appIdentifier)
        .sort(),
    ).toEqual(["com.other.app", PKG].sort());
  });
});
