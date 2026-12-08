/**
 * Session history, export and import ("reopen locally") through the HTTP API.
 * The session is a real capture: fake adb replays the redacted Galaxy S21
 * fixture through the real collector, parser and ingest code.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkSessionExport,
  EventDetailSchema,
  ImportResultSchema,
  redactSessionExport,
  RejectedEventListSchema,
  SessionDetailSchema,
  SessionDiagnosticListSchema,
  SessionExportSchema,
  SessionListSchema,
  type SessionExport,
} from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { buildServer, IMPORT_BODY_LIMIT } from "../src/server/app.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const TOKEN = "test-token-0123456789";
const auth = { host: "127.0.0.1:4173", authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const adb = new FakeAdb();
const repo = new Repository(openDatabase(":memory:"));
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173 });

const get = async (url: string) => app.inject({ method: "GET", url, headers: auth });
const importFile = (payload: unknown, query = "") =>
  app.inject({ method: "POST", url: `/api/sessions/import${query}`, headers: json, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
const clone = <T>(v: T): T => structuredClone(v);

let sessionId = "";
let exported: SessionExport;
let deleteWhileCapturing: { status: number; code: string };
let exportHeaders: Record<string, unknown>;

beforeAll(async () => {
  const start = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/start`, headers: json, payload: { packageName: PKG, relaunch: false } });
  sessionId = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  // While capturing: delete is refused, export is a snapshot.
  const del = await app.inject({ method: "DELETE", url: `/api/sessions/${sessionId}`, headers: auth });
  deleteWhileCapturing = { status: del.statusCode, code: del.json().error?.code };
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
  const r = await get(`/api/sessions/${sessionId}/export`);
  exportHeaders = { status: r.statusCode, disposition: r.headers["content-disposition"] };
  exported = r.json();
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

const sessionCount = async () => SessionListSchema.parse((await get("/api/sessions")).json()).total;

/** Everything a reopened session must reproduce: events (stored JSON), their evidence lines, rejected events, diagnostics. */
async function snapshot(id: string) {
  const events = (await get(`/api/sessions/${id}/events?limit=1000`)).json().events as Array<{ id: string }>;
  const details = [];
  for (const e of events) details.push(EventDetailSchema.parse((await get(`/api/events/${e.id}`)).json()));
  return {
    details,
    rejected: RejectedEventListSchema.parse((await get(`/api/sessions/${id}/rejected-events`)).json()).rejectedEvents,
    diagnostics: SessionDiagnosticListSchema.parse((await get(`/api/sessions/${id}/diagnostics`)).json()).diagnostics,
    raw: (await get(`/api/sessions/${id}/raw-records?limit=5000`)).json().rawRecords,
  };
}

describe("session history", () => {
  test("a session cannot be deleted while it is capturing", () => {
    expect(deleteWhileCapturing).toEqual({ status: 409, code: "session_active" });
  });

  test("the list is paged, newest first, with device and counts", async () => {
    const list = SessionListSchema.parse((await get("/api/sessions?limit=1&offset=0")).json());
    expect(list).toMatchObject({ total: 1, limit: 1, offset: 0 });
    expect(list.sessions[0]).toMatchObject({
      id: sessionId, status: "stopped", app_identifier: PKG, device_model: "SM-G991U1", device_os_version: "Android 15",
      event_count: 26, rejected_count: 1, imported_at: null,
    });
    expect(list.sessions[0].raw_count).toBeGreaterThan(26);
    expect(SessionListSchema.parse((await get("/api/sessions?offset=1")).json()).sessions).toEqual([]);
    expect((await get("/api/sessions?limit=0")).statusCode).toBe(400);
    expect((await get("/api/sessions?limit=5000")).statusCode).toBe(400);
  });

  test("session detail, rejected events and diagnostics match the protocol schemas", async () => {
    const d = SessionDetailSchema.parse((await get(`/api/sessions/${sessionId}`)).json());
    expect(d.session).toMatchObject({ id: sessionId, eventCount: 26, event_count: 26 });
    expect(d.session.rawRecordStatus.event).toBe(26);
    RejectedEventListSchema.parse((await get(`/api/sessions/${sessionId}/rejected-events`)).json());
    SessionDiagnosticListSchema.parse((await get(`/api/sessions/${sessionId}/diagnostics`)).json());
  });
});

describe("export", () => {
  test("is a valid, self-consistent session file with every raw line", async () => {
    expect(exportHeaders).toEqual({ status: 200, disposition: `attachment; filename="nexus-mobile-session-${sessionId}.json"` });
    expect(SessionExportSchema.safeParse(exported).success).toBe(true);
    expect(checkSessionExport(exported).ok).toBe(true);
    const listed = SessionListSchema.parse((await get("/api/sessions")).json()).sessions[0];
    expect(exported).toMatchObject({ format: "nexus-mobile.session", formatVersion: 2, eventModelVersion: 1, redaction: null, parserVersions: { android: "1.0.0" } });
    // No rules saved for the app: the defaults (duplicate heuristic only) were used.
    expect(exported.qa).toMatchObject({ engineVersion: "1.0.0", rulesFormatVersion: 2, ruleSetRevision: null, ruleSet: { appIdentifier: PKG, events: [] } });
    expect(exported.rawRecords).toHaveLength(listed.raw_count);
    expect(exported.events).toHaveLength(26);
    expect(exported.rejectedEvents).toHaveLength(1);
    expect(exported.events.every((e) => e.evidence.some((l) => l.role === "event"))).toBe(true);
    expect(exported.events[0].event.capture.parserVersion).toBe("1.0.0");
    // Raw text is exact: the event line contains "Logging event:".
    const ev = exported.events[0];
    const line = exported.rawRecords.find((r) => r.id === ev.evidence.find((l) => l.role === "event")!.rawRecordId)!;
    expect(line.raw_text).toContain("Logging event:");
    expect(line.raw_text).toContain(`name=${ev.event.eventName}`);
  });

  test("404 for an unknown session", async () => {
    expect((await get("/api/sessions/ses_missing/export")).statusCode).toBe(404);
  });
});

describe("import (reopen locally)", () => {
  test("refuses a session that is already stored, then imports a consistent copy", async () => {
    const dup = await importFile(exported);
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toMatchObject({ code: "session_exists", details: { sessionId } });

    const r = await importFile(exported, "?as=copy");
    expect(r.statusCode).toBe(201);
    const res = ImportResultSchema.parse(r.json());
    expect(res).toMatchObject({ copy: true, rawIdsRemapped: true, statusChanged: null, redacted: false, imported: { events: 26, rejectedEvents: 1 } });
    expect(res.session.id).not.toBe(sessionId);
    expect(res.session.imported_at).not.toBeNull();

    const a = await snapshot(sessionId);
    const b = await snapshot(res.session.id);
    expect(b.details).toHaveLength(26);
    // Same events and evidence text; ids are new and raw ids consistently remapped.
    const rawMap = new Map<number, number>(a.raw.map((r: { id: number }, i: number) => [r.id, b.raw[i].id]));
    expect(b.raw.map((r: { raw_text: string }) => r.raw_text)).toEqual(a.raw.map((r: { raw_text: string }) => r.raw_text));
    for (let i = 0; i < 26; i++) {
      const [x, y] = [a.details[i], b.details[i]];
      expect(y.event.id).not.toBe(x.event.id);
      expect(y.event).toEqual({
        ...x.event,
        id: y.event.id,
        sessionId: res.session.id,
        capture: { ...x.event.capture, rawRecordIds: x.event.capture.rawRecordIds.map((id) => rawMap.get(id)) },
      });
      expect(y.evidence.map((l) => [l.role, l.rawText])).toEqual(x.evidence.map((l) => [l.role, l.rawText]));
      expect(y.evidence.map((l) => l.rawRecordId)).toEqual(x.evidence.map((l) => rawMap.get(l.rawRecordId)));
    }
    expect(b.rejected.map((r) => [r.event_name, r.reason, r.evidence.map((e) => e.rawText)])).toEqual(a.rejected.map((r) => [r.event_name, r.reason, r.evidence.map((e) => e.rawText)]));
    await app.inject({ method: "DELETE", url: `/api/sessions/${res.session.id}`, headers: auth });
  });

  test("export → delete → import gives back identical events, evidence, rejected events and diagnostics", async () => {
    const before = await snapshot(sessionId);
    expect((await app.inject({ method: "DELETE", url: `/api/sessions/${sessionId}`, headers: auth })).statusCode).toBe(204);
    expect((await get(`/api/sessions/${sessionId}`)).statusCode).toBe(404);

    const r = await importFile(exported);
    expect(r.statusCode).toBe(201);
    expect(ImportResultSchema.parse(r.json())).toMatchObject({ copy: false, rawIdsRemapped: false, session: { id: sessionId, status: "stopped" } });

    const after = await snapshot(sessionId);
    expect(after).toEqual(before);
    // Byte for byte, key order included.
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    // And exporting again gives the same file, apart from when it was made and the import mark.
    const again = (await get(`/api/sessions/${sessionId}/export`)).json() as SessionExport;
    expect(again.session.imported_at).not.toBeNull();
    // The qa section is recomputed at export time (same rules here, so only computedAt differs).
    const noTimes = (x: SessionExport) => ({ ...x, exportedAt: "", qa: x.qa ? { ...x.qa, computedAt: "" } : undefined });
    expect(noTimes({ ...again, session: { ...again.session, imported_at: null } })).toEqual(noTimes(exported));
  });

  test("a file exported mid-capture is stored ended, never as an active capture, and never with a pending cleanup", async () => {
    const x = clone(exported);
    x.session = { ...x.session, id: "ses_live_snapshot", status: "running", ended_at: null, end_reason: null, cleanup_pending: 1 };
    for (const e of x.events) e.event.sessionId = "ses_live_snapshot";
    const r = await importFile(x, "?as=copy");
    expect(r.statusCode).toBe(201);
    const res = ImportResultSchema.parse(r.json());
    expect(res.statusChanged).toEqual({ from: "running", to: "aborted" });
    const row = repo.getSession(res.session.id)!;
    expect(row).toMatchObject({ status: "aborted", end_reason: "imported_snapshot_of_active_capture", cleanup_pending: 0, ended_at: x.exportedAt });
    expect(repo.abortOrphanedSessions(new Date().toISOString())).toEqual([]);
    expect(repo.pendingCleanups()).toEqual([]);
    await app.inject({ method: "DELETE", url: `/api/sessions/${res.session.id}`, headers: auth });
  });

  test("a redacted export still imports, with no trace of the serial or the original ids", async () => {
    const red = redactSessionExport(exported);
    const text = JSON.stringify(red.value);
    expect(text).not.toContain(SERIAL);
    expect(red.byRule.device_serial).toBeGreaterThan(0);
    expect(red.value.redaction).toMatchObject({ replacements: red.replacements });
    // ga_session_id: the parameter value and the log line were replaced consistently.
    const withSid = red.value.events.find((e) => e.event.parameters.some((p) => p.name === "ga_session_id"))!;
    const p = withSid.event.parameters.find((q) => q.name === "ga_session_id")!;
    const line = red.value.rawRecords.find((r) => r.id === withSid.evidence.find((l) => l.role === "event")!.rawRecordId)!;
    expect(line.raw_text).toContain(`ga_session_id(_sid)=${p.rawValue}`);
    expect(red.byRule.ga_session_id).toBeGreaterThan(0);
    const r = await importFile(red.value, "?as=copy");
    expect(r.statusCode).toBe(201);
    const res = ImportResultSchema.parse(r.json());
    expect(res).toMatchObject({ redacted: true, session: { device_id: "REDACTED-DEVICE-1" } });
    await app.inject({ method: "DELETE", url: `/api/sessions/${res.session.id}`, headers: auth });
  });
});

describe("import refuses malformed or hostile files, and stores nothing", () => {
  const cases: Array<[string, () => unknown, string]> = [
    ["not an object", () => [1, 2], "not_an_export"],
    ["a single-event export", () => ({ ...exported, format: "nexus-mobile.event" }), "not_a_session_export"],
    ["an unknown format version", () => ({ ...exported, formatVersion: 99 }), "unsupported_version"],
    ["an unknown event model version", () => ({ ...exported, eventModelVersion: 2 }), "unsupported_version"],
    ["an unknown top-level key", () => ({ ...exported, extra: true }), "invalid_export"],
    ["an unknown session key", () => ({ ...exported, session: { ...exported.session, cleanup_commands: ["adb reboot"] } }), "invalid_export"],
    ["a path-like session id", () => ({ ...exported, session: { ...exported.session, id: "../../etc/passwd" } }), "invalid_export"],
    ["a shell-like package name", () => ({ ...exported, session: { ...exported.session, app_identifier: "com.x; reboot" } }), "invalid_export"],
    ["a bad device id", () => ({ ...exported, session: { ...exported.session, device_id: "a b" } }), "invalid_export"],
    ["a non-ISO timestamp", () => ({ ...exported, session: { ...exported.session, started_at: "yesterday" } }), "invalid_export"],
    ["a duplicated raw record id", () => ({ ...exported, rawRecords: [...exported.rawRecords, exported.rawRecords[0]] }), "inconsistent_export"],
    [
      "an event pointing at a raw record that is not in the file",
      () => {
        const x = clone(exported);
        x.events[0].evidence.push({ rawRecordId: 999_999_999, role: "context" });
        return x;
      },
      "inconsistent_export",
    ],
    [
      "an event of another session",
      () => {
        const x = clone(exported);
        x.events[0].event.sessionId = "ses_other";
        return x;
      },
      "inconsistent_export",
    ],
    [
      "an event id that is not evt_…",
      () => {
        const x = clone(exported);
        x.events[0].event.id = "<script>";
        return x;
      },
      "inconsistent_export",
    ],
    [
      "an event field the model does not define (it would be lost silently)",
      () => {
        const x = clone(exported);
        Object.assign(x.events[0].event.capture, { injected: "<b>x</b>" });
        return x;
      },
      "inconsistent_export",
    ],
    [
      "absurdly deep nesting in a parameter value",
      () => {
        const x = clone(exported);
        let v: unknown = "x";
        for (let i = 0; i < 500; i++) v = [v];
        Object.assign(x.events[0].event.parameters[0], { type: "array", typeSource: "upload_batch", value: v });
        return x;
      },
      "too_deep",
    ],
  ];

  test.each(cases)("%s", async (_name, make, code) => {
    const before = await sessionCount();
    const r = await importFile(make(), "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe(code);
    expect(await sessionCount()).toBe(before);
  });

  test("__proto__ keys (rejected by the JSON parser)", async () => {
    const body = JSON.stringify(exported).replace('"format":', '"__proto__":{"polluted":1},"format":');
    const r = await importFile(body, "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("not JSON, wrong content type, unknown query, oversized body", async () => {
    expect((await importFile("{not json", "?as=copy")).statusCode).toBe(400);
    const form = await app.inject({ method: "POST", url: "/api/sessions/import", headers: { ...auth, "content-type": "text/plain" }, payload: "x" });
    expect(form.statusCode).toBe(415);
    expect((await importFile(exported, "?as=overwrite")).statusCode).toBe(400);
    const big = await importFile(`{"pad":"${"x".repeat(IMPORT_BODY_LIMIT)}"}`);
    expect(big.statusCode).toBe(413);
    expect(big.json().error.code).toBe("too_large");
  });

  test("the token is required", async () => {
    const r = await app.inject({ method: "POST", url: "/api/sessions/import", headers: { host: auth.host, "content-type": "application/json" }, payload: "{}" });
    expect(r.statusCode).toBe(401);
  });

  test("a failure part-way through rolls the whole import back", async () => {
    const before = await sessionCount();
    const rawBefore = (await get(`/api/sessions/${sessionId}/raw-records?limit=5000`)).json().rawRecords.length;
    const original = repo.insertImportedEvent.bind(repo);
    let n = 0;
    repo.insertImportedEvent = (...a) => {
      if (++n === 5) throw new Error("disk full (simulated)");
      return original(...a);
    };
    try {
      const r = await importFile(exported, "?as=copy");
      expect(r.statusCode).toBe(500);
    } finally {
      repo.insertImportedEvent = original;
    }
    expect(await sessionCount()).toBe(before);
    expect(repo.listSessions().every((s) => s.raw_count > 0)).toBe(true);
    expect((await get(`/api/sessions/${sessionId}/raw-records?limit=5000`)).json().rawRecords.length).toBe(rawBefore);
  });
});

// Milestone 9: only the nexus-mobile.* ids import. Files exported by Milestone 7 (old ids) get the existing errors.
// The old ids are built from parts so the leftover scan never matches a test.
describe("Milestone 9: format ids", () => {
  const OLD = ["ga4", "md"].join("");
  const asM7 = () => {
    const x = clone(exported) as unknown as Record<string, unknown> & { qa: { ruleSet: Record<string, unknown> } };
    x.format = `${OLD}.session`;
    x.qa.ruleSet.format = `${OLD}.rules`;
    return x;
  };

  test("a nexus-mobile.session export imports, and exporting it again writes the same ids", async () => {
    const r = await importFile(exported, "?as=copy");
    expect(r.statusCode).toBe(201);
    const copy = ImportResultSchema.parse(r.json()).session.id;
    try {
      const again = await get(`/api/sessions/${copy}/export`);
      expect(again.headers["content-disposition"]).toBe(`attachment; filename="nexus-mobile-session-${copy}.json"`);
      expect(again.body).not.toContain(OLD);
      expect(again.json()).toMatchObject({ format: "nexus-mobile.session", qa: { ruleSet: { format: "nexus-mobile.rules" } } });
    } finally {
      await app.inject({ method: "DELETE", url: `/api/sessions/${copy}`, headers: auth });
    }
    const c = checkSessionExport(exported);
    expect(c.ok && c.value.format).toBe("nexus-mobile.session");
  });

  test("a Milestone 7 session export is rejected (not_a_session_export); nothing is stored", async () => {
    const before = repo.listSessions().length;
    const r = await importFile(asM7(), "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("not_a_session_export");
    expect(checkSessionExport(asM7())).toMatchObject({ ok: false, code: "not_a_session_export" });
    expect(repo.listSessions().length).toBe(before);
  });

  test("a nexus-mobile.session export with Milestone 7 rules inside is rejected; nothing is stored", async () => {
    const before = repo.listSessions().length;
    const x = clone(exported) as unknown as Record<string, unknown> & { qa: { ruleSet: Record<string, unknown> } };
    x.qa.ruleSet.format = `${OLD}.rules`;
    const r = await importFile(x, "?as=copy");
    expect(r.statusCode).toBe(400);
    expect(checkSessionExport(x).ok).toBe(false);
    expect(repo.listSessions().length).toBe(before);
  });

  test("a single-event export: the new id gets the hint; the Milestone 7 id gets the same error without it", async () => {
    const r = await importFile({ ...exported, format: "nexus-mobile.event" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("not_a_session_export");
    expect(JSON.stringify(r.json())).toContain("single-event export");
    const old = await importFile({ ...exported, format: `${OLD}.event` });
    expect(old.statusCode).toBe(400);
    expect(old.json().error.code).toBe("not_a_session_export");
    expect(JSON.stringify(old.json())).not.toContain("single-event export");
  });

  test("a rule set saved with the new id is read and saved as before", async () => {
    const app2 = "com.example.m9rules";
    const rules = { format: "nexus-mobile.rules", formatVersion: 1, appIdentifier: app2, eventNameConvention: { enabled: false, preset: "snake_case" }, duplicates: { enabled: true, windowMs: 1000, ignoreParameters: [] }, events: [] };
    const put = await app.inject({ method: "PUT", url: `/api/rules/${app2}`, headers: json, payload: { ruleSet: rules, baseRevision: null } });
    expect(put.statusCode).toBe(200);
    // Milestone 13: a formatVersion 1 rule set is read (and stored) as version 2.
    expect((await get(`/api/rules/${app2}`)).json()).toMatchObject({ stored: true, revision: 1, ruleSet: { ...rules, formatVersion: 2 } });
  });

  test("saving rules with the Milestone 7 id is refused (not_a_rule_set)", async () => {
    const app3 = "com.example.m7rules";
    const m7 = { format: `${OLD}.rules`, formatVersion: 1, appIdentifier: app3, eventNameConvention: { enabled: false, preset: "snake_case" }, duplicates: { enabled: true, windowMs: 1000, ignoreParameters: [] }, events: [] };
    const put = await app.inject({ method: "PUT", url: `/api/rules/${app3}`, headers: json, payload: { ruleSet: m7, baseRevision: null } });
    expect(put.statusCode).toBe(400);
    expect(put.json().error.code).toBe("not_a_rule_set");
    expect(repo.getRuleSetRow(app3)).toBeUndefined();
  });
});
