/**
 * iOS in the UI (Milestone 5): validation, the Inspector's iOS view models on
 * real events, the six readiness states and troubleshooting, the REST bodies,
 * and the opt-in rules for relaunching with debug mode.
 */
import { describe, expect, test } from "vitest";
import { DeviceListingSchema, type CaptureStatusInfo, type IosDebugModeStatus } from "@nexus-mobile/event-engine/protocol";
import { appIdLabel, createActions, packageNameError } from "../src/app/actions.ts";
import { initialState, type AppState } from "../src/app/state.ts";
import { readiness } from "../src/features/devices/readiness.ts";
import { IOS_DEBUG_FACTS } from "../src/features/devices/DebugModePanel.tsx";
import { iosFacts, orderedEvidence, paramRows, rawChecks, roleLabel } from "../src/features/inspector/model.ts";
import { createApi, type Api } from "../src/lib/api.ts";
import { createStore } from "../src/lib/store.ts";
import { captureInfo, status } from "./fixtures-state.ts";
import { realEvents } from "./helpers.ts";
import { BUNDLE, iosListing, realIosEvents, realIosEvidence, UDID } from "./ios-helpers.ts";

const events = realIosEvents();

const iosStatus = (observed: IosDebugModeStatus["observed"]["state"] = "unknown", pid: number | null = null): IosDebugModeStatus => ({
  platform: "ios", bundleId: BUNDLE, canLaunch: true, cannotLaunchReason: null, description: "…",
  observed: { state: observed, pid, at: null, detail: `observed ${observed}` },
  commands: { enable: [`xcrun devicectl device process launch --terminate-existing --device D407 ${BUNDLE} -- -FIRDebugEnabled`], disableOnce: ["…"] },
});

function iosCapture(over: Partial<CaptureStatusInfo> = {}, ios: Partial<NonNullable<CaptureStatusInfo["ios"]>> = {}): CaptureStatusInfo {
  return captureInfo({
    platform: "ios", deviceId: UDID, packageName: BUNDLE, collectorCommand: ["/opt/homebrew/bin/idevicesyslog", "-u", UDID, "--no-colors", "-m", "FirebaseAnalytics", "-x"],
    ios: { mode: "stream", processes: [], debug: { state: "unknown", pid: null, at: null, detail: "…" }, devicectlAvailable: true, gaps: 0, launchedPid: null, ...ios },
    ...over,
  });
}

function state(over: Partial<AppState> = {}): AppState {
  return {
    ...initialState({ packageName: BUNDLE, deviceId: UDID }), connection: { kind: "live" }, devices: iosListing(), capture: status(),
    debugMode: { deviceId: UDID, status: iosStatus(), error: null }, ...over,
  };
}
const steps = (s: AppState) => Object.fromEntries(readiness(s).steps.map((x) => [x.id, x.state]));
const step = (s: AppState, id: string) => readiness(s).steps.find((x) => x.id === id)!;
const problem = (s: AppState, id: string) => readiness(s).problems.find((p) => p.id === id);

describe("app identifier per platform", () => {
  test("bundle IDs allow '-', Android packages allow '_'; the label follows the platform", () => {
    expect(packageNameError("com.tactic.cfa-play", "ios")).toBeNull();
    expect(packageNameError("com.tactic.cfa-play", "android")).toMatch(/Android package/);
    expect(packageNameError("com.example.my_app", "android")).toBeNull();
    expect(packageNameError("com.example.my_app", "ios")).toMatch(/bundle ID/);
    expect(packageNameError("", "ios")).toMatch(/bundle ID/);
    expect(packageNameError("com.x; reboot", "ios")).not.toBeNull();
    expect([appIdLabel("ios"), appIdLabel("android")]).toEqual(["Bundle ID", "App package"]);
  });
});

describe("Inspector on real iOS events", () => {
  test("every parameter is found verbatim as its own `    name (_short) = value;` line", () => {
    for (const e of events) {
      const checks = rawChecks(e, realIosEvidence(e));
      expect(checks.every((c) => c === "found"), `${e.eventName}: ${checks.join(",")}`).toBe(true);
      expect(paramRows(e).map((r) => r.rawValue)).toEqual(e.parameters.map((p) => p.rawValue));
    }
  });

  test("evidence: the record first, then the SDK's debug-marked and 'Event logged' copies", () => {
    const e = events.find((x) => x.eventName === "screen_view")!;
    const ev = orderedEvidence(realIosEvidence(e));
    const roles = [...new Set(ev.map((l) => l.role))];
    expect(roles).toEqual(["event", "sdk_debug", "sdk_logged"]);
    expect(roles.map(roleLabel).every((l) => l.length > 0)).toBe(true);
    expect(ev[0].rawText).toContain("[I-ACS023051] Logging event");
  });

  test("iOS facts: the process as printed, attribution by pid, debug mark, and the inferred year and zone", () => {
    const facts = Object.fromEntries(iosFacts(events[0]).map((f) => [f.label, f]));
    expect(facts.Process.value).toBe("CFAPlay(UnityFramework)[1005]");
    expect(facts.Process.note).toMatch(/does not identify the app/);
    expect(facts["Attributed to"].value).toBe(BUNDLE);
    expect(facts["Firebase SDK"].value).toBe("12.12.0 · level Debug");
    expect(facts["Debug mode"]).toMatchObject({ value: "marked debug + real-time (I-ACS023073)", tone: "warn" });
    expect(facts["Device time"].value).toBe("year and zone inferred (UTC-06:00, from the iPhone's clock)");
    expect(events[0].timestamps.deviceText).toBe("Dec  3 12:23:02.044130");
  });

  test("Android events have no iOS section", () => {
    expect(iosFacts(realEvents()[0])).toEqual([]);
  });
});

describe("iOS readiness: six separate states", () => {
  test("trusted iPhone, bundle ID set, not capturing: debug mode is unknown, not assumed", () => {
    const s = state();
    expect(readiness(s).steps.map((x) => x.label)).toEqual(["iPhone detected", "iPhone trusted", "Target app selected", "Firebase debug mode (required on iOS)", "Log stream active", "Events parsed"]);
    expect(steps(s)).toEqual({ detected: "done", authorized: "done", app: "done", debug_mode: "pending", stream: "pending", parsed: "pending" });
    expect(step(s, "authorized").detail).toContain("Developer Mode enabled");
    expect(step(s, "debug_mode").detail).toMatch(/no setting to read/);
  });

  test("capturing with debug on and events: debug mode stays a warning (production property)", () => {
    const c = iosCapture({ counts: { ...captureInfo().counts, rawLines: 2690, events: 47, lastEventName: "user_engagement" } }, { debug: { state: "on", pid: 1005, at: null, detail: "…" } });
    const s = state({ capture: status([c]) });
    expect(steps(s)).toEqual({ detected: "done", authorized: "done", app: "done", debug_mode: "warning", stream: "done", parsed: "done" });
    expect(step(s, "debug_mode").detail).toMatch(/production GA4 property/);
    expect(step(s, "stream").detail).toContain("idevicesyslog running");
  });

  test("debug off for the launch blocks step 4 and explains how to relaunch", () => {
    const c = iosCapture({ counts: { ...captureInfo().counts, rawLines: 40 } }, { debug: { state: "off", pid: 986, at: null, detail: "…" } });
    const s = state({ capture: status([c]) });
    expect(steps(s)).toMatchObject({ debug_mode: "blocked", parsed: "pending" });
    expect(step(s, "parsed").detail).toMatch(/Debug mode is off/);
    const p = problem(s, "ios_debug_off")!;
    expect(p.body).toMatch(/ONLY while the app is in debug mode/);
    expect(p.commands?.[0]).toMatch(/-- -FIRDebugEnabled$/);
  });

  test("the agent's last observation is used for the same bundle ID only", () => {
    expect(steps(state({ debugMode: { deviceId: UDID, status: iosStatus("on", 1005), error: null } })).debug_mode).toBe("warning");
    expect(steps(state({ packageName: "com.cfahome.play", debugMode: { deviceId: UDID, status: iosStatus("on", 1005), error: null } })).debug_mode).toBe("pending");
  });

  test("not trusted: blocked with the Trust instructions", () => {
    const s = state({ devices: iosListing({ trust: "not_trusted" }) });
    expect(steps(s)).toMatchObject({ detected: "done", authorized: "blocked", debug_mode: "pending" });
    expect(problem(s, "ios_not_trusted")!.body).toMatch(/tap Trust/);
  });

  test("ambiguous events are a warning with the reason", () => {
    const c = iosCapture({ counts: { ...captureInfo().counts, rawLines: 2690, events: 47, ambiguousEvents: 47 } }, { devicectlAvailable: false });
    const s = state({ devices: iosListing({ devicectl: false }), capture: status([c]) });
    expect(steps(s).parsed).toBe("warning");
    expect(problem(s, "ios_ambiguous")!.body).toMatch(/never by process name/);
    expect(step(s, "app").detail).toMatch(/not checked: devicectl unavailable/);
  });

  test("disconnected and gaps", () => {
    const d = state({ capture: status([iosCapture({ state: "device_disconnected" })]) });
    expect(steps(d).stream).toBe("blocked");
    expect(problem(d, "disconnected")!.body).toMatch(/lost: the syslog relay sends only new records/);
    const g = state({ capture: status([iosCapture({}, { gaps: 2 })]) });
    expect(problem(g, "ios_gaps")!.title).toBe("2 gaps in this capture");
  });
});

describe("iOS troubleshooting", () => {
  test("devicectl missing: shows how to point the agent at Xcode without changing xcode-select", () => {
    const s = state({ devices: iosListing({ devicectl: false }) });
    const p = problem(s, "devicectl_unavailable")!;
    expect(p.severity).toBe("warning");
    expect(p.body).toMatch(/never changes xcode-select/);
    expect(p.commands).toContain("NEXUS_MOBILE_DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer pnpm dev");
    // The relaunch mode needs it: then it is an error.
    expect(problem(state({ devices: iosListing({ devicectl: false }), iosMode: "launch_debug" }), "devicectl_unavailable")!.severity).toBe("error");
  });

  test("Developer Mode off: fine for stream only, an error for the relaunch mode", () => {
    expect(problem(state({ devices: iosListing({ developerMode: "disabled" }) }), "developer_mode_disabled")!.severity).toBe("info");
    expect(problem(state({ devices: iosListing({ developerMode: "disabled" }), iosMode: "launch_debug" }), "developer_mode_disabled")!.severity).toBe("error");
  });

  test("libimobiledevice missing with no device: install command, Android unaffected", () => {
    const s = state({ selectedDeviceId: null, devices: iosListing({ tools: false }) });
    expect(problem(s, "ios_tools_missing")!.commands).toContain("brew install libimobiledevice");
    expect(problem(s, "no_device")!.body).toMatch(/iPhone/);
  });

  test("the three iOS debug-mode facts are stated plainly", () => {
    expect(IOS_DEBUG_FACTS.join(" ")).toMatch(/ONLY while the app is in Firebase debug mode/);
    expect(IOS_DEBUG_FACTS.join(" ")).toMatch(/PRODUCTION GA4 property/);
    expect(IOS_DEBUG_FACTS.join(" ")).toMatch(/-FIRDebugDisabled turns it off for that one launch only/);
  });

  test("the iOS listing validates against the protocol schema", () => {
    expect(DeviceListingSchema.safeParse(iosListing()).success).toBe(true);
    expect(DeviceListingSchema.safeParse(iosListing({ tools: false, devicectl: false })).success).toBe(true);
  });
});

describe("REST bodies and the opt-in rules", () => {
  function fakeFetch(respond: (url: string, body: unknown) => unknown) {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: String(url), method: init?.method ?? "GET", body });
      return Response.json(respond(String(url), body));
    }) as typeof fetch;
    return { f, calls };
  }

  test("debug-mode status for iOS passes the bundle ID and parses the iOS shape", async () => {
    const { f, calls } = fakeFetch(() => iosStatus("on", 1005));
    const r = await createApi("t", f).debugMode(UDID, BUNDLE);
    expect(calls[0].url).toBe(`/api/devices/${UDID}/debug-mode?bundleId=${BUNDLE}`);
    expect(r).toMatchObject({ platform: "ios", observed: { state: "on" } });
  });

  function setup(over: Partial<AppState> = {}) {
    const store = createStore<AppState>(state(over));
    const sent: Array<{ fn: string; args: unknown[] }> = [];
    const launch = { launch: { bundleId: BUNDLE, argument: "-FIRDebugEnabled", pid: 1005, executable: null, command: [], output: "ok" }, debugMode: iosStatus("on", 1005) };
    const api = {
      startCapture: async (...args: unknown[]) => (sent.push({ fn: "startCapture", args }), { capture: iosCapture() }),
      iosEnableDebug: async (...args: unknown[]) => (sent.push({ fn: "iosEnableDebug", args }), launch),
      iosLaunchDebugOff: async (...args: unknown[]) => (sent.push({ fn: "iosLaunchDebugOff", args }), launch),
      enableDebugMode: async (...args: unknown[]) => (sent.push({ fn: "enableDebugMode", args }), {}),
      debugMode: async () => iosStatus(),
    } as unknown as Api;
    return { store, sent, actions: createActions({ store, api, refresh: () => {} }) };
  }

  test("stream mode starts without any acknowledgement and never sends one", async () => {
    const { sent, actions } = setup();
    await actions.startCapture();
    expect(sent).toEqual([{ fn: "startCapture", args: [UDID, { platform: "ios", packageName: BUNDLE, mode: "stream" }] }]);
  });

  test("launch_debug sends nothing without the dialog's acknowledgement, and the acknowledgement with it", async () => {
    const { sent, actions } = setup({ iosMode: "launch_debug" });
    await actions.startCapture();
    expect(sent).toEqual([]);
    await actions.startCapture(true);
    expect(sent).toEqual([{ fn: "startCapture", args: [UDID, { platform: "ios", packageName: BUNDLE, mode: "launch_debug", acknowledgeProductionImpact: true }] }]);
  });

  test("relaunch with debug / launch once with debug off send their acknowledgements; Android's enable is not used for iOS", async () => {
    const { sent, actions, store } = setup();
    await actions.enableDebugMode(true);
    expect(sent).toEqual([]);
    await actions.iosRelaunchWithDebug({ acknowledgeProductionImpact: true, acknowledgeRelaunch: true });
    await actions.iosLaunchOnceDebugOff({ acknowledgeRelaunch: true });
    expect(sent).toEqual([
      { fn: "iosEnableDebug", args: [UDID, BUNDLE, { acknowledgeProductionImpact: true, acknowledgeRelaunch: true }] },
      { fn: "iosLaunchDebugOff", args: [UDID, BUNDLE, { acknowledgeRelaunch: true }] },
    ]);
    expect(store.get().debugMode?.status).toMatchObject({ platform: "ios", observed: { state: "on" } });
  });

  test("an invalid bundle ID starts nothing", async () => {
    const { sent, actions } = setup({ packageName: "com.example.my_app" });
    await actions.startCapture();
    await actions.iosRelaunchWithDebug({ acknowledgeProductionImpact: true, acknowledgeRelaunch: true });
    expect(sent).toEqual([]);
  });
});
