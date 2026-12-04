/**
 * The local API with iOS on (fake libimobiledevice / devicectl): merged device
 * listing, start with mode + acknowledgement, the iOS debug-mode routes, QA
 * findings on an iOS session (bundle id as app identifier), and session
 * export (formatVersion 3) / import.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  defaultRuleSet,
  DeviceListingSchema,
  FindingsResponseSchema,
  IosDebugModeStatusSchema,
  IosLaunchResultSchema,
  SessionExportSchema,
  type RuleSet,
  type SessionExport,
} from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { buildServer } from "../src/server/app.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, SERIAL, waitFor } from "./helpers/fake-adb.ts";
import { DEVICECTL_ID, FakeIos, TF_BUNDLE, UDID } from "./helpers/fake-ios.ts";

const TOKEN = "test-token-0123456789";
const auth = { host: "127.0.0.1:4173", authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const ios = new FakeIos();
const adb = new FakeAdb();
const repo = new Repository(openDatabase(":memory:"));
const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { killGraceMs: 500 }, ios, resolverTiming: { retryMs: 20 } });
const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => adb.path, token: TOKEN, host: "127.0.0.1", port: 4173 });

const get = (url: string) => app.inject({ method: "GET", url, headers: auth });
const post = (url: string, payload: unknown = {}) => app.inject({ method: "POST", url, headers: json, payload: JSON.stringify(payload) });

afterAll(async () => {
  await manager.stopAll("test");
  await app.close();
});

describe("device listing", () => {
  test("iPhones are listed next to Android devices, with trust, Developer Mode and devicectl status", async () => {
    const r = await get("/api/devices");
    expect(r.statusCode).toBe(200);
    const l = DeviceListingSchema.parse(r.json());
    expect(l.devices.map((d) => [d.id, d.platform])).toEqual([[SERIAL, "android"], [UDID, "ios"]]);
    const phone = l.devices.find((d) => d.platform === "ios")!;
    expect(phone).toMatchObject({
      state: "connected", model: "iPhone 16 Pro (iPhone17,1)", osVersion: "iOS 27.2.1", capture: null,
      ios: { trust: "trusted", developerMode: "enabled", devicectlId: DEVICECTL_ID, pairingState: "paired" },
    });
    expect(l.ios).toMatchObject({ status: "ok", tools: { version: "1.4.0" }, devicectl: { available: true, how: "fallback", developerDir: "/Applications/Xcode.app/Contents/Developer" } });
  });

  test("an untrusted iPhone is listed as unauthorized with a plain message", async () => {
    ios.trusted = false;
    try {
      const l = DeviceListingSchema.parse((await get("/api/devices")).json());
      expect(l.devices.find((d) => d.id === UDID)).toMatchObject({ state: "unauthorized", ios: { trust: "not_trusted" } });
      expect(l.ios?.message).toMatch(/Trust/);
    } finally {
      ios.trusted = true;
    }
  });

  test("missing libimobiledevice is reported, and Android is still listed", async () => {
    ios.toolsInstalled = false;
    try {
      const l = DeviceListingSchema.parse((await get("/api/devices")).json());
      expect(l.ios).toMatchObject({ status: "tools_missing" });
      expect(l.ios?.message).toMatch(/brew install libimobiledevice/);
      expect(l.devices.map((d) => d.platform)).toEqual(["android"]);
    } finally {
      ios.toolsInstalled = true;
    }
  });
});

describe("debug mode routes (iOS)", () => {
  test("status explains the production impact and shows the exact devicectl commands", async () => {
    const r = await get(`/api/devices/${UDID}/debug-mode?bundleId=${TF_BUNDLE}`);
    expect(r.statusCode).toBe(200);
    const s = IosDebugModeStatusSchema.parse(r.json());
    expect(s).toMatchObject({ platform: "ios", bundleId: TF_BUNDLE, canLaunch: true, cannotLaunchReason: null, observed: { state: "unknown" } });
    expect(s.description).toMatch(/ONLY while the app is in Firebase debug mode/);
    expect(s.description).toMatch(/PRODUCTION GA4 property/);
    expect(s.description).toMatch(/for that one launch only/);
    expect(s.commands.enable).toEqual([
      `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun devicectl device process launch --terminate-existing --device ${DEVICECTL_ID} ${TF_BUNDLE} -- -FIRDebugEnabled`,
    ]);
    expect(s.commands.disableOnce[0]).toMatch(/-- -FIRDebugDisabled$/);
  });

  test("enable is refused without both acknowledgements and launches nothing", async () => {
    for (const payload of [{ packageName: TF_BUNDLE }, { packageName: TF_BUNDLE, acknowledgeProductionImpact: true }, { packageName: TF_BUNDLE, acknowledgeRelaunch: true }]) {
      const r = await post(`/api/devices/${UDID}/debug-mode/enable`, payload);
      expect(r.statusCode).toBe(400);
      expect(r.json().error.code).toBe("acknowledgement_required");
    }
    expect((await post(`/api/devices/${UDID}/debug-mode/disable`, { packageName: TF_BUNDLE })).statusCode).toBe(400);
    expect(ios.devicectlCalls("device process launch")).toHaveLength(0);
  });

  test("Developer Mode off: no launch is possible, and the reason says so", async () => {
    ios.developerMode = "disabled";
    try {
      const s = IosDebugModeStatusSchema.parse((await get(`/api/devices/${UDID}/debug-mode?bundleId=${TF_BUNDLE}`)).json());
      expect(s.canLaunch).toBe(false);
      expect(s.cannotLaunchReason).toMatch(/Developer Mode/);
      const r = await post(`/api/devices/${UDID}/debug-mode/enable`, { packageName: TF_BUNDLE, acknowledgeProductionImpact: true, acknowledgeRelaunch: true });
      expect(r.statusCode).toBe(409);
      expect(r.json().error.code).toBe("developer_mode_disabled");
    } finally {
      ios.developerMode = "enabled";
    }
  });

  test("with both acknowledgements it relaunches with -FIRDebugEnabled; disable launches once with -FIRDebugDisabled", async () => {
    const r = await post(`/api/devices/${UDID}/debug-mode/enable`, { packageName: TF_BUNDLE, acknowledgeProductionImpact: true, acknowledgeRelaunch: true });
    expect(r.statusCode).toBe(200);
    expect(IosLaunchResultSchema.parse(r.json()).launch).toMatchObject({ bundleId: TF_BUNDLE, argument: "-FIRDebugEnabled", pid: 1005 });
    const d = await post(`/api/devices/${UDID}/debug-mode/disable`, { packageName: TF_BUNDLE, acknowledgeRelaunch: true });
    expect(d.statusCode).toBe(200);
    expect(ios.devicectlCalls("device process launch").map((c) => c.args.at(-1))).toEqual(["-FIRDebugEnabled", "-FIRDebugDisabled"]);
    // The App Store build is never launched by these routes unless asked for by bundle id.
    expect(ios.devicectlCalls("device process launch").every((c) => c.args.includes(TF_BUNDLE))).toBe(true);
  });
});

describe("an iOS session through the shared pipeline", () => {
  let sessionId = "";
  let exported: SessionExport;
  const RULES: RuleSet = {
    ...defaultRuleSet(TF_BUNDLE),
    events: [{ eventName: "screen_view", parameters: [{ name: "ga_screen", required: true }, { name: "ga_screen_class", allowedValues: ["UnityDefaultViewController"] }] }],
  };

  const seen: Record<string, { status: number; body: Record<string, unknown> }> = {};
  const keep = async (k: string, p: Promise<{ statusCode: number; json: () => unknown }>) => {
    const r = await p;
    seen[k] = { status: r.statusCode, body: r.json() as Record<string, unknown> };
    return seen[k];
  };

  beforeAll(async () => {
    await keep("rules", app.inject({ method: "PUT", url: `/api/rules/${TF_BUNDLE}`, headers: json, payload: JSON.stringify({ ruleSet: RULES, baseRevision: null }) }));
    await keep("noAck", post(`/api/devices/${UDID}/capture/start`, { packageName: TF_BUNDLE, mode: "launch_debug" }));
    await keep("badBundle", post(`/api/devices/${UDID}/capture/start`, { packageName: "not a bundle" }));
    const r = await keep("start", post(`/api/devices/${UDID}/capture/start`, { packageName: TF_BUNDLE }));
    sessionId = (r.body.capture as { sessionId: string }).sessionId;
    await waitFor(() => manager.get(UDID)?.status().counts.events === 47, 8000, "47 events");
    await keep("stop", post(`/api/devices/${UDID}/capture/stop`));
    exported = SessionExportSchema.parse((await get(`/api/sessions/${sessionId}/export`)).json());
  });

  test("start: launch_debug needs the acknowledgement, a bad bundle id is a 400, stream starts; stop restores nothing", () => {
    expect(seen.rules.status).toBe(200);
    expect(seen.noAck).toMatchObject({ status: 400, body: { error: { code: "acknowledgement_required" } } });
    expect(seen.badBundle.status).toBe(400);
    expect(seen.start.status).toBe(201);
    expect(seen.start.body.capture).toMatchObject({ platform: "ios", deviceId: UDID, packageName: TF_BUNDLE, ios: { mode: "stream" } });
    expect(seen.stop.status).toBe(200);
    expect(seen.stop.body.stopped).toMatchObject({ logTags: { notApplicable: true }, ios: { debug: { state: "on" } } });
  });

  test("the device list shows no capture after stop", async () => {
    const l = DeviceListingSchema.parse((await get("/api/devices")).json());
    expect(l.devices.find((d) => d.id === UDID)?.capture).toBeNull();
  });

  test("QA rules apply by bundle id", async () => {
    const f = FindingsResponseSchema.parse((await get(`/api/sessions/${sessionId}/findings`)).json());
    expect(f).toMatchObject({ appIdentifier: TF_BUNDLE, ruleSetStored: true, eventCount: 47 });
    const sv = f.results.filter((r) => r.eventName === "screen_view");
    expect(sv.length).toBeGreaterThan(0);
    expect(sv.filter((r) => r.check === "required").every((r) => r.status === "pass")).toBe(true);
  });

  test("export is formatVersion 3 with the capture mode and platform details", () => {
    expect(exported.formatVersion).toBe(3);
    expect(exported.session).toMatchObject({ platform: "ios", app_identifier: TF_BUNDLE, capture_mode: "stream" });
    expect(exported.session.platform_details).toMatchObject({ devicectlId: DEVICECTL_ID, clock: { source: "device_clock" } });
    expect(exported.events).toHaveLength(47);
    expect(exported.rawRecords.length).toBe(2691);
  });

  test("import as a copy reproduces the session, and a format 2 file may not carry iOS fields", async () => {
    const r = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify(exported) });
    expect(r.statusCode).toBe(201);
    const copy = r.json().session;
    expect(copy).toMatchObject({ platform: "ios", app_identifier: TF_BUNDLE, event_count: 47, capture_mode: "stream" });
    expect(copy.platform_details).toMatchObject({ devicectlId: DEVICECTL_ID });
    const row = repo.getSession(copy.id)!;
    expect(row.capture_mode).toBe("stream");
    expect(JSON.parse(row.platform_details!)).toEqual(JSON.parse(repo.getSession(sessionId)!.platform_details!));
    const v2 = await app.inject({ method: "POST", url: "/api/sessions/import?as=copy", headers: json, payload: JSON.stringify({ ...exported, formatVersion: 2 }) });
    expect(v2.statusCode).toBe(400);
  });
});
