/**
 * Milestone 15: the agent announces every change to what is saved with one
 * `saved.changed` message (the totals after the change), so every open page
 * updates its nav counts and row marks. The sessions are a real capture of the
 * redacted Galaxy S21 fixture (fake adb) and an imported copy of it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { parseAgentMessage, PROTOCOL_VERSION, type AgentNotification, type SessionExport } from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { buildServer } from "../src/server/app.ts";
import { AgentBus } from "../src/server/ws-hub.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const TOKEN = "test-token-0123456789";
const auth = { host: "127.0.0.1:4173", authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const adb = new FakeAdb();
const repo = new Repository(openDatabase(":memory:"));
const bus = new AgentBus();
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, bus });

const send = (method: "POST" | "PATCH" | "PUT", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });
const put = (url: string) => app.inject({ method: "PUT", url, headers: auth });
const del = (url: string) => app.inject({ method: "DELETE", url, headers: auth });

const notes: AgentNotification[] = [];
bus.subscribe((n) => notes.push(n));
const changed = () => notes.filter((n) => n.type === "saved.changed").map((n) => n.payload);

let sessionA = "";
let eventsA: string[] = [];

/** A copy of session A (its export imported again): a second session to save and delete. */
async function importCopy(): Promise<{ id: string; events: string[] }> {
  const exported = (await app.inject({ method: "GET", url: `/api/sessions/${sessionA}/export`, headers: auth })).json() as SessionExport;
  delete exported.qa;
  const imp = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify(exported) });
  if (imp.statusCode !== 201) throw new Error(`import refused: ${imp.body}`);
  const id = imp.json().session.id as string;
  const events = ((await app.inject({ method: "GET", url: `/api/sessions/${id}/events?limit=1000`, headers: auth })).json().events as Array<{ id: string }>).map((e) => e.id);
  return { id, events };
}

beforeAll(async () => {
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  sessionA = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
  eventsA = ((await app.inject({ method: "GET", url: `/api/sessions/${sessionA}/events?limit=1000`, headers: auth })).json().events as Array<{ id: string }>).map((e) => e.id);
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

beforeEach(() => {
  notes.length = 0;
});

describe("saved.changed in the protocol", () => {
  test("parses, with the totals; a negative or missing total is refused", () => {
    const msg = { v: PROTOCOL_VERSION, seq: 4, at: "2026-12-08T22:00:00.000Z", type: "saved.changed", payload: { events: 2, runs: 1 } };
    expect(parseAgentMessage(JSON.stringify(msg))).toEqual({ ok: true, message: msg });
    expect(parseAgentMessage(JSON.stringify({ ...msg, payload: { events: -1, runs: 0 } }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseAgentMessage(JSON.stringify({ ...msg, payload: { events: 1 } }))).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("one message per saved action, with the totals after it", () => {
  test("saving and unsaving events; a repeat save or an unsave of an unsaved event sends nothing", async () => {
    expect((await put(`/api/saved-events/${eventsA[0]}`)).statusCode).toBe(200);
    expect(changed()).toEqual([{ events: 1, runs: 0 }]);
    expect((await put(`/api/saved-events/${eventsA[1]}`)).statusCode).toBe(200);
    expect(changed()).toEqual([{ events: 1, runs: 0 }, { events: 2, runs: 0 }]);
    notes.length = 0;
    expect((await put(`/api/saved-events/${eventsA[1]}`)).statusCode).toBe(200); // already saved
    expect(changed()).toEqual([]);
    expect((await del(`/api/saved-events/${eventsA[0]}`)).statusCode).toBe(204);
    expect(changed()).toEqual([{ events: 1, runs: 0 }]);
    notes.length = 0;
    expect((await del(`/api/saved-events/${eventsA[0]}`)).statusCode).toBe(404); // not saved
    expect(changed()).toEqual([]);
    expect((await del(`/api/saved-events/${eventsA[1]}`)).statusCode).toBe(204);
    expect(changed()).toEqual([{ events: 0, runs: 0 }]);
  });

  test("saving a run, renaming it, changing the baseline and removing it", async () => {
    const created = await send("POST", "/api/saved-runs", { sessionId: sessionA, name: "Run A" });
    expect(created.statusCode).toBe(201);
    const runId = created.json().run.id as string;
    expect(changed()).toEqual([{ events: 0, runs: 1 }]);

    const step = async (body: unknown, expected: unknown[]) => {
      notes.length = 0;
      expect((await send("PATCH", `/api/saved-runs/${runId}`, body)).statusCode).toBe(200);
      expect(changed()).toEqual(expected);
    };
    await step({ name: "Run A, renamed" }, [{ events: 0, runs: 1 }]);
    await step({ baseline: true }, [{ events: 0, runs: 1 }]);
    // Both in one request: still one message.
    await step({ name: "Run A again", baseline: false }, [{ events: 0, runs: 1 }]);
    // Nothing changed: nothing sent.
    await step({ name: "Run A again", baseline: false }, []);

    notes.length = 0;
    expect((await send("POST", "/api/saved-runs", { sessionId: sessionA, name: "twice" })).statusCode).toBe(409);
    expect(changed()).toEqual([]);
    expect((await del(`/api/saved-runs/${runId}`)).statusCode).toBe(204);
    expect(changed()).toEqual([{ events: 0, runs: 0 }]);
    notes.length = 0;
    expect((await del(`/api/saved-runs/${runId}`)).statusCode).toBe(404);
    expect(changed()).toEqual([]);
  });
});

describe("deletes that remove saved items", () => {
  test("deleting a session with saved items sends one message after sessions.deleted; without saved items, none", async () => {
    const b = await importCopy();
    await put(`/api/saved-events/${b.events[0]}`);
    await put(`/api/saved-events/${b.events[1]}`);
    await put(`/api/saved-events/${eventsA[2]}`); // in session A: stays
    expect((await send("POST", "/api/saved-runs", { sessionId: b.id, name: "Copy" })).statusCode).toBe(201);
    notes.length = 0;

    // Refused without the confirmation: nothing changed, nothing sent.
    expect((await del(`/api/sessions/${b.id}`)).statusCode).toBe(409);
    expect(changed()).toEqual([]);

    expect((await del(`/api/sessions/${b.id}?includeSaved=true`)).statusCode).toBe(204);
    expect(notes.map((n) => n.type)).toEqual(["sessions.deleted", "saved.changed"]);
    expect(changed()).toEqual([{ events: 1, runs: 0 }]);

    // A session with nothing saved in it.
    const c = await importCopy();
    notes.length = 0;
    expect((await send("POST", "/api/sessions/delete", { ids: [c.id] })).statusCode).toBe(200);
    expect(notes.map((n) => n.type)).toEqual(["sessions.deleted"]);
  });

  test("bulk delete with saved items: one message for the request", async () => {
    const b = await importCopy();
    const c = await importCopy();
    await put(`/api/saved-events/${b.events[0]}`);
    await put(`/api/saved-events/${c.events[0]}`);
    notes.length = 0;
    expect((await send("POST", "/api/sessions/delete", { ids: [b.id, c.id], includeSaved: true })).statusCode).toBe(200);
    expect(changed()).toEqual([{ events: 1, runs: 0 }]);
  });

  test("Delete all local data: one message when something was saved, none otherwise", async () => {
    expect(repo.savedTotals()).toEqual({ events: 1, runs: 0 });
    const all = { confirm: "delete all local data" };
    expect((await send("POST", "/api/data/delete-all", all)).statusCode).toBe(200);
    expect(changed()).toEqual([{ events: 0, runs: 0 }]);
    notes.length = 0;
    expect((await send("POST", "/api/data/delete-all", all)).statusCode).toBe(200);
    expect(notes.map((n) => n.type)).toEqual(["sessions.deleted"]);
  });
});
