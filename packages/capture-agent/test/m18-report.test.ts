/**
 * The QA report (Milestone 18) through the HTTP API: a saved run's frozen
 * findings, unchanged after the app's rules change; 404; a corrupted row.
 *
 * The session is a real capture: fake adb replays the redacted Galaxy S21
 * fixture through the real collector, parser and ingest code.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { defaultRuleSet, FindingsResponseSchema, RunFindingsResponseSchema, type RuleSet } from "@nexus-mobile/event-engine";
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
const logger = createLogger({ dir: null, console: "json", write: () => undefined });
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, logger });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const send = (method: "POST" | "PUT", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });

/** `focus lost` is not an allowed appstate, so the run has one finding. */
const RULES: RuleSet = { ...defaultRuleSet(PKG), events: [{ eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] }] };

let sessionId = "";
let runId = "";

beforeAll(async () => {
  const rules = await send("PUT", `/api/rules/${PKG}`, { ruleSet: RULES, baseRevision: null });
  if (rules.statusCode !== 200) throw new Error(`rules not saved: ${rules.body}`);
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  sessionId = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
  const run = await send("POST", "/api/saved-runs", { sessionId, name: "S21 report run" });
  if (run.statusCode !== 201) throw new Error(`run not saved: ${run.body}`);
  runId = run.json().run.id;
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

describe("GET /api/saved-runs/:id/findings", () => {
  test("returns the run and its frozen QA: findings only (no passes), the summary and the rules revision", async () => {
    const r = await get(`/api/saved-runs/${runId}/findings`);
    expect(r.statusCode).toBe(200);
    const body = RunFindingsResponseSchema.parse(r.json());
    expect(body.run).toMatchObject({ id: runId, sessionId, appIdentifier: PKG, name: "S21 report run" });
    expect(body.qa.ruleSetRevision).toBe(1);
    expect(body.qa.findings.length).toBeGreaterThan(0);
    expect(body.qa.findings.every((f) => f.status !== "pass")).toBe(true);
    expect(body.qa.findings.some((f) => f.eventName === "appstate" && f.status === "fail")).toBe(true);
    expect(body.qa.summary.events).toBe(26);
    expect(body.run.qa.summary).toEqual(body.qa.summary);
  });

  test("stays frozen after the app's rules change, while the session's current findings follow the rules", async () => {
    const before = RunFindingsResponseSchema.parse((await get(`/api/saved-runs/${runId}/findings`)).json());
    const loose: RuleSet = { ...defaultRuleSet(PKG), events: [] };
    expect((await send("PUT", `/api/rules/${PKG}`, { ruleSet: loose, baseRevision: 1 })).statusCode).toBe(200);
    const after = RunFindingsResponseSchema.parse((await get(`/api/saved-runs/${runId}/findings`)).json());
    expect(after).toEqual(before);
    const current = FindingsResponseSchema.parse((await get(`/api/sessions/${sessionId}/findings`)).json());
    expect(current.ruleSetRevision).toBe(2);
    expect(current.results.some((f) => f.eventName === "appstate" && f.status === "fail")).toBe(false);
  });

  test("an unknown run: 404 not_found", async () => {
    const r = await get("/api/saved-runs/run_nope/findings");
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe("not_found");
  });

  test("a stored row that no longer validates: 500 stored_run_invalid", async () => {
    const keep = (db.prepare("SELECT qa_json FROM saved_runs WHERE id = ?").get(runId) as { qa_json: string }).qa_json;
    db.prepare("UPDATE saved_runs SET qa_json = ? WHERE id = ?").run(JSON.stringify({ findings: "nope" }), runId);
    const r = await get(`/api/saved-runs/${runId}/findings`);
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe("stored_run_invalid");
    db.prepare("UPDATE saved_runs SET qa_json = ? WHERE id = ?").run(keep, runId);
  });
});
