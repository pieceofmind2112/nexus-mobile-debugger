/**
 * Run comparison, Milestone 16, through the HTTP API: any two runs of one app
 * compare (neither needs to be the baseline), and a moved event comes back as
 * one `moved_event`. The API's shape is unchanged: `?against=` is the
 * reference and the response key stays `baseline`.
 *
 * The capture is real: fake adb replays the redacted Galaxy S21 fixture
 * through the real collector, parser and ingest code. The runs compared are
 * that session's export, changed (DERIVED) and imported as copies.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { RunComparisonResponseSchema, SavedRunResponseSchema, type SessionExport } from "@nexus-mobile/event-engine";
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
const send = (method: "POST" | "PATCH", url: string, payload: unknown) => app.inject({ method, url, headers: json, payload: JSON.stringify(payload) });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

let baseRun = "";
let runA = "";
let runB = "";

async function importRun(x: SessionExport, name: string): Promise<string> {
  const imp = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify(x) });
  if (imp.statusCode !== 201) throw new Error(`import refused: ${imp.body}`);
  const r = await send("POST", "/api/saved-runs", { sessionId: imp.json().session.id, name });
  if (r.statusCode !== 201) throw new Error(`run not saved: ${r.body}`);
  return SavedRunResponseSchema.parse(r.json()).run.id;
}

beforeAll(async () => {
  const start = await send("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG, relaunch: false });
  const session = start.json().capture.sessionId as string;
  await waitFor(() => manager.get(SERIAL)?.status().counts.events === 26, 8000, "26 events");
  await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
  const exported = (await get(`/api/sessions/${session}/export`)).json() as SessionExport;
  delete exported.qa;

  baseRun = await importRun(clone(exported), "baseline");
  await send("PATCH", `/api/saved-runs/${baseRun}`, { baseline: true });
  runA = await importRun(clone(exported), "Run A");

  // DERIVED Run B: cdn_files_parsed logged after the two events that follow it in the capture.
  const b = clone(exported);
  const sorted = [...b.events].sort((x, y) => (x.event.timestamps.deviceEpochMs ?? 0) - (y.event.timestamps.deviceEpochMs ?? 0));
  const i = sorted.findIndex((e) => e.event.eventName === "cdn_files_parsed");
  if (i < 0 || i + 2 >= sorted.length) throw new Error("no cdn_files_parsed to move");
  sorted[i].event.timestamps.deviceEpochMs = (sorted[i + 2].event.timestamps.deviceEpochMs ?? 0) + 1;
  runB = await importRun(b, "Run B");
});

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

const compare = async (run: string, against: string, query = "") => {
  const r = await get(`/api/saved-runs/${run}/compare?against=${against}${query}`);
  expect(r.statusCode).toBe(200);
  return RunComparisonResponseSchema.parse(r.json());
};

describe("any two runs of one app", () => {
  test("two runs that are not the baseline compare; the reference comes back as `baseline`", async () => {
    const r = await compare(runB, runA);
    expect([r.run.id, r.run.isBaseline, r.baseline.id, r.baseline.isBaseline]).toEqual([runB, false, runA, false]);
    expect(r.comparison.movedEvents).toBe(1);
    expect(r.comparison.differences.map((d) => [d.kind, d.key])).toEqual([["moved_event", "cdn_files_parsed #1"]]);
    const row = r.comparison.aligned.find((x) => x.moved)!;
    expect(row.eventName).toBe("cdn_files_parsed");
    expect(row.movedFrom).not.toBeNull();
  });

  test("swapped: the moved event the other way", async () => {
    const r = await compare(runA, runB);
    expect([r.run.id, r.baseline.id]).toEqual([runA, runB]);
    expect(r.comparison.movedEvents).toBe(1);
    expect(r.comparison.counts.missing_event + r.comparison.counts.added_event).toBe(0);
  });

  test("the baseline compared with a run (the reverse of Compare with baseline)", async () => {
    const r = await compare(baseRun, runA);
    expect(r.baseline.isBaseline).toBe(false);
    expect(r.comparison.differences).toEqual([]);
  });

  test("occurrence matching moves nothing", async () => {
    const r = await compare(runB, runA, "&match=occurrence");
    expect(r.comparison.movedEvents).toBe(0);
    expect(r.comparison.aligned.every((x) => !x.moved && x.movedFrom === null)).toBe(true);
    expect(r.comparison.differences).toEqual([]);
  });
});
