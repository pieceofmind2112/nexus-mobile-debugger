/**
 * Saved events and saved runs (Milestone 12) through the HTTP API.
 *
 * The baseline is a real capture: fake adb replays the redacted Galaxy S21
 * fixture through the real collector, parser and ingest code. The second run
 * is that session's export, changed (DERIVED: one event dropped, one value
 * changed) and imported as a copy.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  defaultRuleSet,
  EventDetailSchema,
  RunComparisonResponseSchema,
  SavedEventListSchema,
  SavedRunListSchema,
  SavedRunResponseSchema,
  SessionDetailSchema,
  SessionListSchema,
  SessionSavedDetailsSchema,
  type RuleSet,
  type SessionExport,
} from "@nexus-mobile/event-engine";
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
const lines: string[] = [];
const logger = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, logger });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const send = (method: "POST" | "PATCH" | "PUT", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });
const put = (url: string) => app.inject({ method: "PUT", url, headers: auth });
const del = (url: string) => app.inject({ method: "DELETE", url, headers: auth });
const logged = (code: string) => lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.code === code);

/** Rules for real CFA Play events: `focus lost` is not an allowed appstate, so the baseline has one finding. */
const RULES: RuleSet = { ...defaultRuleSet(PKG), events: [{ eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] }] };

let baseSession = "";
let runSession = "";
let eventIds: string[] = [];
let activeRefusal: { status: number; code: string } | null = null;

beforeAll(async () => {
  const rules = await send("PUT", `/api/rules/${PKG}`, { ruleSet: RULES, baseRevision: null });
  if (rules.statusCode !== 200) throw new Error(`rules not saved: ${rules.body}`);
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  baseSession = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  const r = await send("POST", "/api/saved-runs", { sessionId: baseSession, name: "while capturing" });
  activeRefusal = { status: r.statusCode, code: r.json().error?.code };
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
  eventIds = ((await get(`/api/sessions/${baseSession}/events?limit=1000`)).json().events as Array<{ id: string }>).map((e) => e.id);

  // DERIVED second run: the export without its last element_click and with another cdn time.
  const exported = (await get(`/api/sessions/${baseSession}/export`)).json() as SessionExport;
  const click = exported.events.findIndex((e) => e.event.eventName === "element_click");
  exported.events.splice(click, 1);
  const parsed = exported.events.find((e) => e.event.eventName === "cdn_files_parsed");
  if (!parsed) throw new Error("no cdn_files_parsed in the fixture");
  parsed.event.parameters = parsed.event.parameters.map((p) => (p.name === "time" ? { ...p, rawValue: "1.250" } : p));
  delete exported.qa;
  const imp = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify(exported) });
  if (imp.statusCode !== 201) throw new Error(`import refused: ${imp.body}`);
  runSession = imp.json().session.id;
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

describe("saved events", () => {
  test("save is idempotent, shows on the event and in the list, and is logged without the event's data", async () => {
    const id = eventIds[3];
    const first = await put(`/api/saved-events/${id}`);
    expect(first.statusCode).toBe(200);
    const again = await put(`/api/saved-events/${id}`);
    expect(again.json().savedAt).toBe(first.json().savedAt);
    expect(EventDetailSchema.parse((await get(`/api/events/${id}`)).json()).savedAt).toBe(first.json().savedAt);
    expect(EventDetailSchema.parse((await get(`/api/events/${eventIds[4]}`)).json()).savedAt).toBeNull();
    const list = SavedEventListSchema.parse((await get("/api/saved-events")).json());
    expect(list.total).toBe(1);
    expect(list.savedEvents[0]).toMatchObject({ event: { id }, session: { id: baseSession, app_identifier: PKG } });
    expect((await get("/api/saved-events/ids")).json()).toEqual({ ids: [id] });
    expect(logged("saved.event_changed")).toEqual([expect.objectContaining({ saved: true })]);
    expect(JSON.stringify(logged("saved.event_changed"))).not.toContain(id);
  });

  test("unknown event: 404; unsave of an unsaved event: 404", async () => {
    expect((await put("/api/saved-events/evt_nope")).statusCode).toBe(404);
    expect((await del(`/api/saved-events/${eventIds[5]}`)).statusCode).toBe(404);
  });

  test("unsave removes the bookmark", async () => {
    await put(`/api/saved-events/${eventIds[6]}`);
    expect((await del(`/api/saved-events/${eventIds[6]}`)).statusCode).toBe(204);
    expect((await get("/api/saved-events/ids")).json().ids).not.toContain(eventIds[6]);
  });

  test("the session list counts a session's saved events", async () => {
    const s = SessionListSchema.parse((await get("/api/sessions")).json()).sessions.find((x) => x.id === baseSession);
    expect(s?.saved_event_count).toBe(1);
  });
});

describe("saved runs", () => {
  let baseRun = "";
  let otherRun = "";

  test("a capturing session cannot be saved as a run (409 session_active)", () => {
    expect(activeRefusal).toEqual({ status: 409, code: "session_active" });
  });

  test("save a run: 201 with frozen QA; a second save of the same session is 409 already_saved", async () => {
    const r = await send("POST", "/api/saved-runs", { sessionId: baseSession, name: "  2026.6.1 baseline  " });
    expect(r.statusCode).toBe(201);
    const run = SavedRunResponseSchema.parse(r.json()).run;
    baseRun = run.id;
    expect(run).toMatchObject({ name: "2026.6.1 baseline", isBaseline: false, appIdentifier: PKG, sessionId: baseSession, qa: { ruleSetRevision: 1 } });
    expect(run.qa.summary.fail).toBeGreaterThan(0);
    const again = await send("POST", "/api/saved-runs", { sessionId: baseSession, name: "again" });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ code: "already_saved", details: { runId: baseRun } });
    expect((await send("POST", "/api/saved-runs", { sessionId: "ses_nope", name: "x" })).statusCode).toBe(404);
    expect((await send("POST", "/api/saved-runs", { sessionId: baseSession, name: "   " })).statusCode).toBe(400);
    expect((await send("POST", "/api/saved-runs", { sessionId: baseSession, name: "x", extra: 1 })).statusCode).toBe(400);
  });

  test("the session shows its run, in the list and in its detail", async () => {
    const s = SessionDetailSchema.parse((await get(`/api/sessions/${baseSession}`)).json()).session;
    expect(s.saved_run).toEqual({ id: baseRun, name: "2026.6.1 baseline", isBaseline: false });
  });

  test("frozen QA does not change when the rules change", async () => {
    const created = await send("POST", "/api/saved-runs", { sessionId: runSession, name: "derived run" });
    expect(created.json().error).toBeUndefined();
    const before = SavedRunResponseSchema.parse(created.json()).run;
    otherRun = before.id;
    expect((await send("PUT", `/api/rules/${PKG}`, { ruleSet: defaultRuleSet(PKG), baseRevision: 1 })).statusCode).toBe(200);
    const runs = SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs;
    expect(runs.find((r) => r.id === otherRun)?.qa).toEqual(before.qa);
    expect(runs.find((r) => r.id === otherRun)?.session.id).toBe(runSession);
  });

  test("baseline: one per app; setting another clears the first", async () => {
    const a = SavedRunResponseSchema.parse((await send("PATCH", `/api/saved-runs/${baseRun}`, { baseline: true })).json()).run;
    expect(a.isBaseline).toBe(true);
    await send("PATCH", `/api/saved-runs/${otherRun}`, { baseline: true });
    let runs = SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs;
    expect(runs.filter((r) => r.isBaseline).map((r) => r.id)).toEqual([otherRun]);
    await send("PATCH", `/api/saved-runs/${baseRun}`, { baseline: true });
    runs = SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs;
    expect(runs.filter((r) => r.isBaseline).map((r) => r.id)).toEqual([baseRun]);
    expect(() => db.prepare("UPDATE saved_runs SET is_baseline = 1").run()).toThrow(/UNIQUE/);
  });

  test("rename; an empty body is refused", async () => {
    const r = SavedRunResponseSchema.parse((await send("PATCH", `/api/saved-runs/${otherRun}`, { name: "2026.6.2 candidate" })).json()).run;
    expect(r.name).toBe("2026.6.2 candidate");
    expect((await send("PATCH", `/api/saved-runs/${otherRun}`, {})).statusCode).toBe(400);
    expect((await send("PATCH", "/api/saved-runs/run_nope", { name: "x" })).statusCode).toBe(404);
    expect(logged("saved.run_changed").map((l) => l.action)).toEqual(["created", "created", "baseline_set", "baseline_set", "baseline_set", "renamed"]);
    expect(JSON.stringify(logged("saved.run_changed"))).not.toContain("candidate");
  });

  test("compare: the dropped event and the changed value, with the finding of the dropped event not repeated", async () => {
    const r = await get(`/api/saved-runs/${otherRun}/compare?against=${baseRun}`);
    expect(r.statusCode).toBe(200);
    const { comparison: c, run, baseline } = RunComparisonResponseSchema.parse(r.json());
    expect(run.id).toBe(otherRun);
    expect(baseline.id).toBe(baseRun);
    expect(c).toMatchObject({ volatile: "ignore", baselineEvents: 26, runEvents: 25, matchedEvents: 25 });
    expect(c.differences.map((d) => [d.kind, d.key, d.parameter, d.before, d.after])).toEqual([
      ["changed_value", "cdn_files_parsed #1", "time", c.differences[0].before, "1.250"],
      ["missing_event", "element_click #1", null, "element_click", null],
    ]);
  });

  test("compare with volatile included shows nothing more here (same capture), and bad queries are refused", async () => {
    const c = RunComparisonResponseSchema.parse((await get(`/api/saved-runs/${otherRun}/compare?against=${baseRun}&volatile=include`)).json()).comparison;
    expect(c.volatile).toBe("include");
    expect(c.volatileSkipped).toBe(0);
    expect((await get(`/api/saved-runs/${otherRun}/compare`)).statusCode).toBe(400);
    expect((await get(`/api/saved-runs/${otherRun}/compare?against=run_nope`)).statusCode).toBe(404);
    expect((await get(`/api/saved-runs/${otherRun}/compare?against=${baseRun}&volatile=maybe`)).statusCode).toBe(400);
  });

  test("runs of different apps cannot be compared (400 different_apps)", async () => {
    db.prepare("UPDATE saved_runs SET app_identifier = 'com.example.other', is_baseline = 0 WHERE id = ?").run(otherRun);
    const r = await get(`/api/saved-runs/${otherRun}/compare?against=${baseRun}`);
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("different_apps");
    db.prepare("UPDATE saved_runs SET app_identifier = ? WHERE id = ?").run(PKG, otherRun);
  });
});

describe("deleting sessions that hold saved items", () => {
  test("delete is refused (409 session_saved) naming what is saved; nothing is deleted", async () => {
    const r = await del(`/api/sessions/${baseSession}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("session_saved");
    expect(SessionSavedDetailsSchema.parse(r.json().error.details).saved).toEqual([{ sessionId: baseSession, runName: "2026.6.1 baseline", savedEvents: 1 }]);
    const bulk = await send("POST", "/api/sessions/delete", { ids: [runSession, baseSession] });
    expect(bulk.statusCode).toBe(409);
    expect(SessionSavedDetailsSchema.parse(bulk.json().error.details).saved.map((s) => s.sessionId).sort()).toEqual([baseSession, runSession].sort());
    expect(SessionListSchema.parse((await get("/api/sessions")).json()).total).toBe(2);
  });

  test("removing the run keeps the session; with includeSaved the session goes, and its saved events with it", async () => {
    const runs = SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs;
    const derived = runs.find((r) => r.sessionId === runSession);
    expect((await del(`/api/saved-runs/${derived?.id}`)).statusCode).toBe(204);
    expect((await del(`/api/saved-runs/${derived?.id}`)).statusCode).toBe(404);
    expect((await get(`/api/sessions/${runSession}`)).statusCode).toBe(200);
    expect((await del(`/api/sessions/${runSession}`)).statusCode).toBe(204);

    expect((await del(`/api/sessions/${baseSession}?includeSaved=true`)).statusCode).toBe(204);
    expect(SavedRunListSchema.parse((await get("/api/saved-runs")).json()).runs).toEqual([]);
    expect((await get("/api/saved-events/ids")).json()).toEqual({ ids: [] });
    expect(db.prepare("SELECT COUNT(*) AS n FROM saved_events").get()).toEqual({ n: 0 });
  });
});
