/**
 * Milestone 19 through the HTTP API: a stored version 1 sequence is served as
 * version 2 and stays version 1 in the database until it is saved again; a
 * version 1 file is imported as version 2; a test returns near misses.
 *
 * The session is a real capture: fake adb replays the redacted Galaxy S21
 * fixture through the real collector, parser and ingest code.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { newSequence, SequenceListSchema, SequenceTestResponseSchema, StoredSequenceSchema, type Sequence } from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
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
const logger = createLogger({ dir: null, console: "json", write: () => {} });
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173, logger, bus: new AgentBus() });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const send = (method: "POST" | "PUT", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });
const storedJson = (id: string) => JSON.parse(repo.getSequenceRow(id)!.json) as { formatVersion: number; steps: unknown[] };

/** As Milestone 17 wrote it. */
const V1 = {
  ...newSequence(PKG, "Featured, v1"),
  formatVersion: 1,
  strict: false,
  steps: [{ eventName: "screen_view", conditions: [{ parameter: "ga_screen", equals: "menu_featured" }] }, { eventName: "element_click", conditions: [{ parameter: "name" }] }],
};

let sessionId = "";

beforeAll(async () => {
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  sessionId = start.json().capture.sessionId;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  await send("POST", `/api/devices/${SERIAL}/capture/stop`, {});
  await waitFor(() => !manager.isSessionActive(sessionId), 8000, "stopped");
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

describe("version 1 rows and files", () => {
  test("a stored version 1 row is served as version 2, and stays version 1 until saved", async () => {
    const now = "2026-12-09T00:00:00.000Z";
    expect(repo.insertSequence({ id: "seq_v1row", app_identifier: PKG, name: V1.name, json: JSON.stringify(V1), created_at: now, updated_at: now })).toBe(true);
    const r = await get(`/api/sequences?app=${PKG}`);
    expect(r.statusCode).toBe(200);
    const s = StoredSequenceSchema.parse(SequenceListSchema.parse(r.json()).sequences.find((x) => x.id === "seq_v1row"));
    expect(s.sequence.formatVersion).toBe(2);
    expect(s.sequence.steps[0].conditions).toEqual([{ parameter: "ga_screen", check: "equals", value: "menu_featured" }]);
    expect(s.sequence.steps[1].conditions).toEqual([{ parameter: "name", check: "present" }]);
    expect(storedJson("seq_v1row").formatVersion).toBe(1);

    const saved = await send("PUT", "/api/sequences/seq_v1row", { sequence: { ...s.sequence, description: "saved" }, baseRevision: 1 });
    expect(saved.statusCode).toBe(200);
    expect(storedJson("seq_v1row").formatVersion).toBe(2);
    expect(storedJson("seq_v1row").steps[0]).toEqual({ eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] });
  });

  test("a version 1 file is imported (created) as version 2", async () => {
    const r = await send("POST", "/api/sequences", { sequence: { ...V1, name: "Imported v1" } });
    expect(r.statusCode).toBe(201);
    expect(storedJson(r.json().id).formatVersion).toBe(2);
  });

  test("a sequence with a bad pattern is refused with its place", async () => {
    const bad: Sequence = { ...newSequence(PKG, "Bad"), steps: [{ eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "pattern", pattern: "menu_(" }] }] };
    const r = await send("POST", "/api/sequences", { sequence: bad });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.details.issues[0]).toMatch(/^Step 1, condition 1, pattern: invalid regular expression/);
  });
});

describe("test results carry near misses", () => {
  test("a wrong screen and a cross-step comparison on the real S21 capture", async () => {
    const seq: Sequence = {
      ...newSequence(PKG, "Near misses"),
      strict: false,
      steps: [
        { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "pattern", pattern: "menu_.*" }] },
        { eventName: "element_click", conditions: [{ parameter: "name", check: "one_of", values: ["not_this", "nor_this"] }] },
        { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "same_as_step", step: 1 }] },
      ],
    };
    const created = await send("POST", "/api/sequences", { sequence: seq });
    expect(created.statusCode).toBe(201);
    const r = await get(`/api/sequences/${created.json().id}/test?session=${sessionId}`);
    expect(r.statusCode).toBe(200);
    const body = SequenceTestResponseSchema.parse(r.json());
    const click = body.result.attempts.flatMap((a) => a.steps.filter((s) => s.step === 1));
    expect(click.length).toBeGreaterThan(0);
    const withMisses = click.filter((s) => s.status === "missing" && s.nearMisses);
    expect(withMisses.length).toBeGreaterThan(0);
    for (const s of withMisses) {
      expect(s.nearMisses!.events[0].eventName).toBe("element_click");
      expect(s.nearMisses!.events[0].failed[0]).toMatchObject({ condition: 0, reason: "is not one of the 2 values" });
    }
  });
});
