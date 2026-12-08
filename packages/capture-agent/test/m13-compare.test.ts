/**
 * Run comparison, Milestone 13, through the HTTP API: sequence alignment by
 * default, `match=occurrence`, the app's volatile list from its rule set,
 * app versions, and compatibility with what Milestone 12 stored.
 *
 * The capture is real: fake adb replays the redacted Galaxy S21 fixture
 * through the real collector, parser and ingest code. The two runs compared
 * are that session's export, changed (DERIVED) and imported as copies.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { defaultRuleSet, RunComparisonResponseSchema, SavedRunListSchema, SavedRunResponseSchema, StoredRuleSetSchema, type RuleSet, type SessionExport } from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { createLogger } from "../src/runtime/logger.ts";
import { buildServer } from "../src/server/app.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const TOKEN = "test-token-0123456789";
const auth = { host: "127.0.0.1:4173", authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const adb = new FakeAdb();
const db = openDatabase(":memory:");
const repo = new Repository(db);
const logger = createLogger({ dir: null, console: "json", write: () => {} });
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, logger });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const send = (method: "POST" | "PATCH" | "PUT", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

let exported: SessionExport;
let baseRun = "";
let runRun = "";

async function importRun(x: SessionExport, name: string): Promise<string> {
  const imp = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify(x) });
  if (imp.statusCode !== 201) throw new Error(`import refused: ${imp.body}`);
  const r = await send("POST", "/api/saved-runs", { sessionId: imp.json().session.id, name });
  if (r.statusCode !== 201) throw new Error(`run not saved: ${r.body}`);
  return SavedRunResponseSchema.parse(r.json()).run.id;
}

const setParam = (x: SessionExport, eventName: string, name: string, rawValue: string) => {
  const e = x.events.find((ev) => ev.event.eventName === eventName);
  if (!e) throw new Error(`no ${eventName}`);
  e.event.parameters = [...e.event.parameters.filter((p) => p.name !== name), { name, rawValue, type: "unknown", typeSource: "log_text" }];
};

beforeAll(async () => {
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  const session = start.json().capture.sessionId as string;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
  exported = (await get(`/api/sessions/${session}/export`)).json() as SessionExport;
  delete exported.qa;

  // DERIVED baseline: version 2026.6.1 (422), with an app build parameter on cdn_files_parsed.
  const base = clone(exported);
  base.session.app_version = "2026.6.1";
  base.session.app_version_code = "422";
  setParam(base, "cdn_files_parsed", "build", "422");
  baseRun = await importRun(base, "baseline 2026.6.1");

  // DERIVED run: a newer version (2026.7.0 (430)), without the first screen_view (a faster start), another load time.
  const r = clone(exported);
  r.session.app_version = "2026.7.0";
  r.session.app_version_code = "430";
  const firstScreen = r.events.findIndex((e) => e.event.eventName === "screen_view");
  r.events.splice(firstScreen, 1);
  setParam(r, "cdn_files_parsed", "build", "430");
  setParam(r, "cdn_files_parsed", "time", "1.250");
  runRun = await importRun(r, "run 2026.7.0");
  await send("PATCH", `/api/saved-runs/${baseRun}`, { baseline: true });
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

const compare = async (query = "") => {
  const r = await get(`/api/saved-runs/${runRun}/compare?against=${baseRun}${query}`);
  expect(r.statusCode).toBe(200);
  return RunComparisonResponseSchema.parse(r.json()).comparison;
};

describe("compare: sequence by default, occurrence on request", () => {
  test("sequence (default): the one missing screen_view, the load time, and the build that follows the version", async () => {
    const c = await compare();
    expect(c).toMatchObject({ match: "sequence", alignment: { method: "sequence" }, baselineEvents: 26, runEvents: 25, matchedEvents: 25, versionLinked: 1 });
    expect(c.differences.map((d) => [d.kind, d.key, d.parameter, d.versionLinked])).toEqual([
      ["missing_event", "screen_view #1", null, false],
      ["changed_value", "cdn_files_parsed #1", "build", true],
      ["changed_value", "cdn_files_parsed #1", "time", false],
    ]);
    expect(c.versions).toEqual({ baseline: { version: "2026.6.1", versionCode: "422" }, run: { version: "2026.7.0", versionCode: "430" }, differ: true });
    expect(c.aligned).toHaveLength(26);
  });

  test("occurrence: the Milestone 12 pairing shifts the screen_views", async () => {
    const c = await compare("&match=occurrence");
    expect(c.match).toBe("occurrence");
    expect(c.differences.filter((d) => d.eventName === "screen_view").length).toBeGreaterThan(1);
    expect(c.differences.every((d) => d.position === null)).toBe(true);
  });

  test("an unknown match is refused", async () => {
    expect((await get(`/api/saved-runs/${runRun}/compare?against=${baseRun}&match=fuzzy`)).statusCode).toBe(400);
  });
});

describe("the app's volatile parameters come from its current rule set", () => {
  test("listing time skips its change at once; no rule set: none of the app's own", async () => {
    expect((await compare()).volatileParameters).toMatchObject({ app: [], ruleSetRevision: null });
    const rules: RuleSet = { ...defaultRuleSet(PKG), comparison: { volatileParameters: ["time"] } };
    const put = await send("PUT", `/api/rules/${PKG}`, { ruleSet: rules, baseRevision: null });
    expect(put.statusCode).toBe(200);
    const c = await compare();
    expect(c.volatileParameters).toMatchObject({ app: ["time"], ruleSetRevision: 1 });
    expect(c.differences.some((d) => d.parameter === "time")).toBe(false);
    const inc = await compare("&volatile=include");
    expect(inc.differences.find((d) => d.parameter === "time")).toMatchObject({ kind: "changed_value", volatile: true });
  });

  test("the list is not frozen in the runs: saved runs keep their QA, and the next change applies too", async () => {
    const before = SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs.find((r) => r.id === runRun)!.qa;
    const rules: RuleSet = { ...defaultRuleSet(PKG), comparison: { volatileParameters: ["time", "build"] } };
    expect((await send("PUT", `/api/rules/${PKG}`, { ruleSet: rules, baseRevision: 1 })).statusCode).toBe(200);
    const c = await compare();
    expect(c.volatileParameters).toMatchObject({ app: ["time", "build"], ruleSetRevision: 2 });
    expect(c.differences.map((d) => d.kind)).toEqual(["missing_event"]);
    expect(SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs.find((r) => r.id === runRun)!.qa).toEqual(before);
  });
});

describe("rules format version 2", () => {
  test("a version 1 row is read as version 2 with its stored revision; a version 1 file with a comparison section is refused", async () => {
    const app2 = "com.example.m13v1";
    const v1 = { ...defaultRuleSet(app2), formatVersion: 1 };
    db.prepare("INSERT INTO rule_sets VALUES (?, ?, ?, ?)").run(app2, JSON.stringify(v1), 7, "2026-12-01T00:00:00.000Z");
    expect(StoredRuleSetSchema.parse((await get(`/api/rules/${app2}`)).json())).toMatchObject({ stored: true, revision: 7, ruleSet: { formatVersion: 2 } });
    const bad = await send("PUT", `/api/rules/${app2}`, { ruleSet: { ...v1, comparison: { volatileParameters: ["x"] } }, baseRevision: 7 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid_rules");
    const dup = await send("PUT", `/api/rules/${app2}`, { ruleSet: { ...defaultRuleSet(app2), comparison: { volatileParameters: ["x", "x"] } }, baseRevision: 7 });
    expect(dup.statusCode).toBe(400);
    const v3 = await send("PUT", `/api/rules/${app2}`, { ruleSet: { ...defaultRuleSet(app2), formatVersion: 3 }, baseRevision: 7 });
    expect(v3.json().error.code).toBe("unsupported_version");
  });

  test("a run saved in Milestone 12 (frozen QA with version 1 rules) still lists and compares", async () => {
    const row = db.prepare("SELECT qa_json FROM saved_runs WHERE id = ?").get(baseRun) as { qa_json: string };
    const qa = JSON.parse(row.qa_json) as { rulesFormatVersion: number; ruleSet: Record<string, unknown> };
    expect(qa.rulesFormatVersion).toBe(2);
    const m12 = { ...qa, rulesFormatVersion: 1, ruleSet: { ...qa.ruleSet, formatVersion: 1 } };
    delete (m12.ruleSet as { comparison?: unknown }).comparison;
    db.prepare("UPDATE saved_runs SET qa_json = ? WHERE id = ?").run(JSON.stringify(m12), baseRun);
    expect((await get("/api/saved-runs")).statusCode).toBe(200);
    expect((await compare()).baselineEvents).toBe(26);
  });

  test("a session export made before Milestone 13 (rules version 1 in its qa) still imports", async () => {
    const session = SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs.find((r) => r.id === baseRun)!.sessionId;
    const x = (await get(`/api/sessions/${session}/export`)).json() as Omit<SessionExport, "qa"> & { qa: { rulesFormatVersion: number; ruleSet: Record<string, unknown> } };
    expect(x.qa.rulesFormatVersion).toBe(2);
    x.qa.rulesFormatVersion = 1;
    x.qa.ruleSet = { ...x.qa.ruleSet, formatVersion: 1 };
    delete x.qa.ruleSet.comparison;
    const imp = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify(x) });
    expect(imp.statusCode).toBe(201);
  });
});
