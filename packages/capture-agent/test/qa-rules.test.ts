/**
 * QA rules through the agent (Milestone 4): rule storage (migration 3), the
 * rules and findings endpoints, the `rules.updated` notification, and the
 * QA section of session exports (formatVersion 2) and imports.
 *
 * The session is a real capture: fake adb replays the redacted Galaxy S21
 * fixture through the real collector, parser and ingest code.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkSessionExport,
  defaultRuleSet,
  FindingsResponseSchema,
  ImportResultSchema,
  redactSessionExport,
  RuleSetListSchema,
  StoredRuleSetSchema,
  type AgentNotification,
  type RuleSet,
  type SessionExport,
} from "@nexus-mobile/event-engine";
import { MIGRATIONS, openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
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
const bus = new AgentBus();
const notes: AgentNotification[] = [];
bus.subscribe((n) => notes.push(n));
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 }, notify: bus.publish });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, bus });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const put = (app_: string, payload: unknown) => app.inject({ method: "PUT", url: `/api/rules/${app_}`, headers: json, payload: JSON.stringify(payload) });
const importFile = (payload: unknown, query = "") => app.inject({ method: "POST", url: `/api/sessions/import${query}`, headers: json, payload: JSON.stringify(payload) });

/** Rules for real CFA Play events. `focus lost` is left out of the allowed values on purpose. */
const RULES: RuleSet = {
  ...defaultRuleSet(PKG),
  eventNameConvention: { enabled: true, preset: "snake_case" },
  events: [
    { eventName: "screen_view", parameters: [{ name: "ga_screen", required: true }, { name: "engagement_time_msec", type: "integer", textFormat: "integer_text" }] },
    { eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] },
  ],
};

let sessionId = "";

beforeAll(async () => {
  const start = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/start`, headers: json, payload: { packageName: PKG, relaunch: false } });
  sessionId = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

describe("storage", () => {
  test("migration 3 creates rule_sets", () => {
    // Milestone 5 added migration 4 (iOS session columns), Milestone 6 migrations 5 (settings, retention runs) and 6 (collector processes),
    // Milestone 7 migration 7 (capture pauses), Milestone 9 migration 8 (rule set format id), Milestone 12 migration 9 (saved events and runs),
    // Milestone 17 migration 10 (sequences).
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const cols = (db.prepare("PRAGMA table_info(rule_sets)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(["app_identifier", "json", "revision", "updated_at"]);
  });
});

describe("rules endpoints", () => {
  test("an app with no saved rules gets the defaults, marked as not stored", async () => {
    const r = StoredRuleSetSchema.parse((await get(`/api/rules/${PKG}`)).json());
    expect(r).toEqual({ ruleSet: defaultRuleSet(PKG), stored: false, revision: null, updatedAt: null });
    expect(RuleSetListSchema.parse((await get("/api/rules")).json()).ruleSets).toEqual([]);
  });

  test("invalid rules are refused with the path of every problem; nothing is stored", async () => {
    const bad = { ...RULES, events: [{ eventName: "appstate", parameters: [{ name: "state", type: "float" }] }] };
    const r = await put(PKG, { ruleSet: bad, baseRevision: null });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("invalid_rules");
    expect(r.json().error.details.issues[0]).toMatch(/^events\.0\.parameters\.0\.type: /);
    expect(repo.getRuleSetRow(PKG)).toBeUndefined();
  });

  test("rules for another app, a bad package in the path, or a body with unknown keys are refused", async () => {
    expect((await put("com.example.other", { ruleSet: RULES, baseRevision: null })).json().error.code).toBe("app_mismatch");
    expect((await put("not-a-package", { ruleSet: RULES, baseRevision: null })).statusCode).toBe(400);
    expect((await put(PKG, { ruleSet: RULES, baseRevision: null, extra: 1 })).statusCode).toBe(400);
    const form = await app.inject({ method: "PUT", url: `/api/rules/${PKG}`, headers: { ...auth, "content-type": "application/x-www-form-urlencoded" }, payload: "a=1" });
    expect(form.statusCode).toBe(415);
  });

  test("save → read back → revision 1; announced on the bus", async () => {
    notes.length = 0;
    const r = await put(PKG, { ruleSet: RULES, baseRevision: null });
    expect(r.statusCode).toBe(200);
    expect(StoredRuleSetSchema.parse(r.json())).toMatchObject({ stored: true, revision: 1, ruleSet: RULES });
    expect(StoredRuleSetSchema.parse((await get(`/api/rules/${PKG}`)).json())).toMatchObject({ stored: true, revision: 1, ruleSet: RULES });
    expect(RuleSetListSchema.parse((await get("/api/rules")).json()).ruleSets).toEqual([{ appIdentifier: PKG, revision: 1, updatedAt: expect.any(String), eventRules: 2 }]);
    expect(notes).toEqual([{ type: "rules.updated", payload: { appIdentifier: PKG, revision: 1, updatedAt: expect.any(String), deleted: false } }]);
  });

  test("a stale baseRevision gets 409 rules_changed and does not overwrite", async () => {
    const r = await put(PKG, { ruleSet: { ...RULES, events: [] }, baseRevision: null });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatchObject({ code: "rules_changed", details: { currentRevision: 1 } });
    expect(StoredRuleSetSchema.parse((await get(`/api/rules/${PKG}`)).json()).ruleSet).toEqual(RULES);
  });

  test("a stored row that is no longer valid is reported, never evaluated", async () => {
    db.prepare("INSERT INTO rule_sets (app_identifier, json, revision, updated_at) VALUES (?, ?, 1, ?)").run("com.example.broken", '{"format":"nexus-mobile.rules"}', "2026-12-03T00:00:00.000Z");
    const r = await get("/api/rules/com.example.broken");
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe("stored_rules_invalid");
    repo.deleteRuleSet("com.example.broken");
  });
});

describe("findings endpoint (computed on read)", () => {
  test("every result for the session, with the rule and target that produced it", async () => {
    const f = FindingsResponseSchema.parse((await get(`/api/sessions/${sessionId}/findings`)).json());
    expect(f).toMatchObject({ sessionId, appIdentifier: PKG, engineVersion: "1.0.0", ruleSetStored: true, ruleSetRevision: 1, eventCount: 26 });
    const bad = f.results.filter((r) => r.status === "fail" || r.status === "warning");
    // Real capture: the SDK's own first screen_view has no ga_screen; `focus lost` is not allowed;
    // the two `focus gained` events 956 ms apart look like a duplicate.
    expect(bad.map((r) => [r.eventName, r.check, r.status, r.rulePath])).toEqual([
      ["screen_view", "required", "fail", "events[screen_view].parameters[ga_screen].required"],
      ["appstate", "duplicate", "warning", "duplicates"],
      ["appstate", "allowed_values", "fail", "events[appstate].parameters[state].allowedValues"],
      ["appstate", "duplicate", "warning", "duplicates"],
    ]);
    // Verbose log text carries no types.
    expect(f.results.filter((r) => r.check === "type").every((r) => r.status === "not_checkable")).toBe(true);
    expect(f.summary).toMatchObject({ events: 26, fail: 2, warning: 2, eventsWithFindings: 4 });
  });

  test("?eventId narrows the results to one event", async () => {
    const all = FindingsResponseSchema.parse((await get(`/api/sessions/${sessionId}/findings`)).json());
    const one = all.results.find((r) => r.status === "fail")!;
    const f = FindingsResponseSchema.parse((await get(`/api/sessions/${sessionId}/findings?eventId=${one.eventId}`)).json());
    expect(f.results.every((r) => r.eventId === one.eventId)).toBe(true);
    expect(f.results.some((r) => r.status === "fail")).toBe(true);
  });

  test("a rule change applies at once to the stored session", async () => {
    const r = await put(PKG, { ruleSet: { ...RULES, duplicates: { ...RULES.duplicates, windowMs: 500 } }, baseRevision: 1 });
    expect(r.json().revision).toBe(2);
    const f = FindingsResponseSchema.parse((await get(`/api/sessions/${sessionId}/findings`)).json());
    expect(f.summary).toMatchObject({ fail: 2, warning: 0 });
    expect((await put(PKG, { ruleSet: RULES, baseRevision: 2 })).json().revision).toBe(3);
  });

  test("404 for an unknown session", async () => {
    expect((await get("/api/sessions/ses_missing/findings")).statusCode).toBe(404);
  });
});

describe("export and import with findings", () => {
  let exported: SessionExport;
  beforeAll(async () => {
    exported = (await get(`/api/sessions/${sessionId}/export`)).json();
  });

  test("formatVersion 2 with the rule set used and the findings (no passes)", () => {
    expect(checkSessionExport(exported).ok).toBe(true);
    expect(exported.formatVersion).toBe(2);
    expect(exported.qa).toMatchObject({ engineVersion: "1.0.0", rulesFormatVersion: 2, ruleSetRevision: 3, ruleSet: RULES, summary: { fail: 2, warning: 2 } });
    expect(exported.qa!.findings.every((f) => f.status !== "pass")).toBe(true);
    expect(exported.qa!.findings.filter((f) => f.status === "fail" || f.status === "warning")).toHaveLength(4);
  });

  test("findings hold no captured values, so redaction leaves them as they are", () => {
    const red = redactSessionExport(exported).value;
    expect(red.qa).toEqual(exported.qa);
    const values = new Set(exported.events.flatMap((e) => e.event.parameters.map((p) => p.rawValue)).filter((v) => v.length > 6));
    for (const f of exported.qa!.findings) for (const v of values) expect(f.message).not.toContain(v);
  });

  test("a formatVersion 1 file (Milestone 3) still imports", async () => {
    const { qa: _qa, ...rest } = structuredClone(exported);
    const v1 = { ...rest, formatVersion: 1 };
    const r = await importFile(v1, "?as=copy");
    expect(r.statusCode).toBe(201);
    expect(ImportResultSchema.parse(r.json())).toMatchObject({ qaInFile: null, imported: { events: 26 } });
  });

  test("a formatVersion 1 file with a qa section is refused", async () => {
    const r = await importFile({ ...exported, formatVersion: 1 }, "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("invalid_export");
  });

  test("the file's findings are validated, reported, and not trusted: they are recomputed with this machine's rules", async () => {
    // Someone else's export, made with stricter rules than ours.
    const theirs = structuredClone(exported);
    theirs.qa!.findings = theirs.qa!.findings.map((f) => ({ ...f, message: "made up elsewhere" }));
    const r = await importFile(theirs, "?as=copy");
    expect(r.statusCode).toBe(201);
    const res = ImportResultSchema.parse(r.json());
    expect(res.qaInFile).toEqual({ findings: exported.qa!.findings.length, engineVersion: "1.0.0", ruleSetRevision: 3 });
    const f = FindingsResponseSchema.parse((await get(`/api/sessions/${res.session.id}/findings`)).json());
    expect(f.results.some((x) => x.message === "made up elsewhere")).toBe(false);
    expect(f.summary).toMatchObject({ fail: 2, warning: 2 });
    // Re-exporting the imported copy: events are byte-identical to the file's (apart from the copy's new ids).
    const again = (await get(`/api/sessions/${res.session.id}/export`)).json() as SessionExport;
    expect(again.events.map((e) => e.event.parameters)).toEqual(exported.events.map((e) => e.event.parameters));
  });

  test.each([
    ["a finding for an event not in the file", (x: SessionExport) => void (x.qa!.findings[0].eventId = "evt_nope")],
    ["a rule set for another app", (x: SessionExport) => void (x.qa!.ruleSet.appIdentifier = "com.example.other")],
  ])("refuses %s (inconsistent_export)", async (_l, mutate) => {
    const x = structuredClone(exported);
    mutate(x);
    const r = await importFile(x, "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("inconsistent_export");
  });

  test("refuses an invalid rule set inside the qa section", async () => {
    const x = structuredClone(exported) as unknown as { qa: { ruleSet: Record<string, unknown> } };
    x.qa.ruleSet.extra = true;
    const r = await importFile(x, "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("invalid_export");
  });
});

describe("delete", () => {
  test("deleting the rules puts the app back on the defaults and is announced", async () => {
    notes.length = 0;
    const r = await app.inject({ method: "DELETE", url: `/api/rules/${PKG}`, headers: auth });
    expect(r.statusCode).toBe(204);
    expect(notes).toEqual([{ type: "rules.updated", payload: { appIdentifier: PKG, revision: null, updatedAt: expect.any(String), deleted: true } }]);
    expect(StoredRuleSetSchema.parse((await get(`/api/rules/${PKG}`)).json()).stored).toBe(false);
    expect((await app.inject({ method: "DELETE", url: `/api/rules/${PKG}`, headers: auth })).statusCode).toBe(404);
  });

  test("rules endpoints need the token", async () => {
    expect((await app.inject({ method: "GET", url: `/api/rules/${PKG}`, headers: { host: auth.host } })).statusCode).toBe(401);
  });
});
