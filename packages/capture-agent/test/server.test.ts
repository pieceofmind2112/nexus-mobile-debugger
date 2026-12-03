import { afterAll, describe, expect, test } from "vitest";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { parseAdbDevices } from "../src/adb/devices.ts";
import { buildServer } from "../src/server/app.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const TOKEN = "test-token-0123456789";
const HOST = "127.0.0.1:4173";

function setup(findAdb: () => string | null = () => "/fake/adb") {
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb, repo, timing: { killGraceMs: 500 } });
  const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb, token: TOKEN, host: "127.0.0.1", port: 4173 });
  return { adb, repo, manager, app };
}
const auth = { host: HOST, authorization: `Bearer ${TOKEN}` };

describe("local API security", () => {
  const { app, manager } = setup();
  afterAll(async () => {
    await manager.stopAll("test");
    await app.close();
  });

  test("health is open on the loopback host", async () => {
    const r = await app.inject({ method: "GET", url: "/api/health", headers: { host: HOST } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, parserVersions: { android: "1.0.0" } });
  });

  test("other hosts are refused (DNS rebinding)", async () => {
    const r = await app.inject({ method: "GET", url: "/api/health", headers: { host: "evil.example:4173" } });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("bad_host");
  });

  test("foreign origins are refused, including on state-changing requests with a valid token", async () => {
    const r = await app.inject({
      method: "POST", url: `/api/devices/${SERIAL}/capture/start`,
      headers: { ...auth, origin: "https://evil.example", "content-type": "application/json" }, payload: { packageName: PKG },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("bad_origin");
    const ok = await app.inject({ method: "GET", url: "/api/capture/status", headers: { ...auth, origin: "http://127.0.0.1:4173" } });
    expect(ok.statusCode).toBe(200);
  });

  test("the token is required", async () => {
    for (const authorization of [undefined, "Bearer wrong", `Bearer ${TOKEN}x`]) {
      const r = await app.inject({ method: "GET", url: "/api/devices", headers: { host: HOST, ...(authorization ? { authorization } : {}) } });
      expect(r.statusCode).toBe(401);
    }
  });

  test("form posts are refused", async () => {
    const r = await app.inject({
      method: "POST", url: `/api/devices/${SERIAL}/capture/start`,
      headers: { ...auth, "content-type": "application/x-www-form-urlencoded" }, payload: "packageName=com.chickfila.play",
    });
    expect(r.statusCode).toBe(415);
  });

  test("package names are validated before they can reach adb shell", async () => {
    const r = await app.inject({
      method: "POST", url: `/api/devices/${SERIAL}/capture/start`,
      headers: { ...auth, "content-type": "application/json" }, payload: { packageName: "com.x; reboot" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("invalid_request");
  });
});

describe("API behaviour", () => {
  test("device states: adb missing, no device, unauthorized, offline, connected", async () => {
    const missing = setup(() => null);
    const r1 = await missing.app.inject({ method: "GET", url: "/api/devices", headers: auth });
    expect(r1.json()).toMatchObject({ status: "adb_missing", adb: { available: false }, devices: [] });

    const { app, adb } = setup();
    adb.deviceState = null;
    expect((await app.inject({ method: "GET", url: "/api/devices", headers: auth })).json()).toMatchObject({ status: "no_device", devices: [] });
    adb.deviceState = "unauthorized";
    expect((await app.inject({ method: "GET", url: "/api/devices", headers: auth })).json().devices[0]).toMatchObject({ state: "unauthorized", rawState: "unauthorized" });
    adb.deviceState = "offline";
    expect((await app.inject({ method: "GET", url: "/api/devices", headers: auth })).json().devices[0]).toMatchObject({ state: "offline" });
    adb.deviceState = "device";
    expect((await app.inject({ method: "GET", url: "/api/devices", headers: auth })).json()).toMatchObject({
      status: "ok", adb: { available: true, version: "1.0.41" },
      devices: [{ id: SERIAL, platform: "android", state: "connected", model: "SM-G991U1", osVersion: "Android 15", capture: null }],
    });
  });

  test("debug mode is opt-in only, explains the production impact, and can be disabled", async () => {
    const { app, adb } = setup();
    const refused = await app.inject({
      method: "POST", url: `/api/devices/${SERIAL}/debug-mode/enable`, headers: { ...auth, "content-type": "application/json" }, payload: { packageName: PKG },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.details.description).toMatch(/PRODUCTION GA4 property.*BigQuery export/);
    expect(adb.props["debug.firebase.analytics.app"]).toBe("");

    const on = await app.inject({
      method: "POST", url: `/api/devices/${SERIAL}/debug-mode/enable`, headers: { ...auth, "content-type": "application/json" },
      payload: { packageName: PKG, acknowledgeProductionImpact: true },
    });
    expect(on.json().debugMode).toMatchObject({ enabledFor: PKG });
    const off = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/debug-mode/disable`, headers: auth });
    expect(off.json().debugMode).toMatchObject({ enabledFor: null, value: ".none." });
    expect(adb.setpropCalls()).toEqual([`debug.firebase.analytics.app ${PKG}`, "debug.firebase.analytics.app .none."]);
  });

  test("capture start/stop, sessions, events with evidence, 409 on duplicate, delete", async () => {
    const { app, adb } = setup();
    const json = { ...auth, "content-type": "application/json" };
    const start = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/start`, headers: json, payload: { packageName: PKG } });
    expect(start.statusCode).toBe(201);
    const sessionId = start.json().capture.sessionId as string;
    const dup = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/start`, headers: json, payload: { packageName: PKG } });
    expect(dup.statusCode).toBe(409);

    let events: Array<{ id: string; eventName: string }> = [];
    await waitFor(() => adb.spawns.length > 0);
    for (let i = 0; i < 200 && events.length < 26; i++) {
      events = (await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/events?limit=1000`, headers: auth })).json().events;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(events).toHaveLength(26);
    const detail = (await app.inject({ method: "GET", url: `/api/events/${events[0].id}`, headers: auth })).json();
    expect(detail.evidence.find((e: { role: string }) => e.role === "event").rawText).toContain("Logging event:");

    const status = (await app.inject({ method: "GET", url: "/api/capture/status", headers: auth })).json();
    expect(status.captures[0]).toMatchObject({ sessionId, state: "running", packageName: PKG });
    expect((await app.inject({ method: "DELETE", url: `/api/sessions/${sessionId}`, headers: auth })).statusCode).toBe(409);

    const stop = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/stop`, headers: auth });
    expect(stop.json().stopped).toMatchObject({ status: "stopped", logTags: { restored: true }, debugMode: { enabled: false } });
    const sessions = (await app.inject({ method: "GET", url: "/api/sessions", headers: auth })).json().sessions;
    expect(sessions[0]).toMatchObject({ id: sessionId, status: "stopped", event_count: 26, rejected_count: 1, log_tags_restored: 1 });
    expect((await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/rejected-events`, headers: auth })).json().rejectedEvents).toHaveLength(1);

    expect((await app.inject({ method: "DELETE", url: `/api/sessions/${sessionId}`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/api/sessions/${sessionId}`, headers: auth })).statusCode).toBe(404);
  });
});

test("adb devices parsing (real Galaxy line + adb's other state words)", () => {
  expect(parseAdbDevices("List of devices attached\nR5CR206FTHB            device usb:34603008X product:o1quew model:SM_G991U1 device:o1q transport_id:1\n\n")).toEqual([
    { serial: SERIAL, rawState: "device", state: "connected", attrs: { usb: "34603008X", product: "o1quew", model: "SM_G991U1", device: "o1q", transport_id: "1" } },
  ]);
  expect(parseAdbDevices("* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n\n")).toEqual([]);
  expect(parseAdbDevices("List of devices attached\nABC unauthorized usb:1 transport_id:2\nDEF offline transport_id:3\n").map((d) => d.state)).toEqual(["unauthorized", "offline"]);
});
