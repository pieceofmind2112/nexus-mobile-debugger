import { describe, expect, test } from "vitest";
import { initialState, type AppState } from "../src/app/state.ts";
import { readiness } from "../src/features/devices/readiness.ts";
import { captureInfo, listing, SERIAL, status } from "./fixtures-state.ts";
import { PKG } from "./helpers.ts";

const debugOff = { deviceId: SERIAL, status: { property: "debug.firebase.analytics.app", value: "", enabledFor: null, description: "…" }, error: null };

function state(over: Partial<AppState> = {}): AppState {
  return { ...initialState({ packageName: PKG, deviceId: SERIAL }), connection: { kind: "live" }, devices: listing(), capture: status(), debugMode: debugOff, ...over };
}
const steps = (s: AppState) => Object.fromEntries(readiness(s).steps.map((x) => [x.id, x.state]));
const problemIds = (s: AppState) => readiness(s).problems.map((p) => p.id);

describe("readiness: six separate states", () => {
  test("always exactly six steps, in spec order; USB alone is not 'ready'", () => {
    const r = readiness(state());
    expect(r.steps.map((x) => x.id)).toEqual(["detected", "authorized", "app", "debug_mode", "stream", "parsed"]);
    expect(steps(state())).toEqual({ detected: "done", authorized: "done", app: "done", debug_mode: "info", stream: "pending", parsed: "pending" });
  });

  test("capturing with parsed events: every step satisfied, with debug mode deliberately off", () => {
    const c = captureInfo({ counts: { ...captureInfo().counts, rawLines: 120, events: 7, lastEventName: "screen_view" } });
    const s = state({ capture: status([c]) });
    expect(steps(s)).toEqual({ detected: "done", authorized: "done", app: "done", debug_mode: "info", stream: "done", parsed: "done" });
    expect(readiness(s).steps.find((x) => x.id === "parsed")!.detail).toContain("7 events");
  });

  test("lines arriving but no events for the app yet is not 'parsed'", () => {
    const c = captureInfo({ counts: { ...captureInfo().counts, rawLines: 40, otherAppEvents: 3 } });
    const step = readiness(state({ capture: status([c]) })).steps.find((x) => x.id === "parsed")!;
    expect(step.state).toBe("pending");
    expect(step.detail).toContain("3 from other apps");
  });

  test("debug mode on for the target app is a warning; on for another app is flagged too", () => {
    const on = (pkg: string) => ({ ...debugOff, status: { ...debugOff.status, value: pkg, enabledFor: pkg } });
    expect(steps(state({ debugMode: on(PKG) })).debug_mode).toBe("warning");
    expect(readiness(state({ debugMode: on("com.other.app") })).steps[3].detail).toContain("another app");
  });

  test("an invalid package name blocks step 3", () => {
    expect(steps(state({ packageName: "com.x; reboot" })).app).toBe("blocked");
    expect(steps(state({ packageName: "" })).app).toBe("pending");
  });
});

describe("readiness: actionable error states", () => {
  test("adb missing", () => {
    const s = state({ devices: { status: "adb_missing", adb: { available: false, error: "adb not found" }, devices: [], message: "adb was not found." } });
    expect(steps(s).detected).toBe("blocked");
    const p = readiness(s).problems.find((x) => x.id === "adb_missing")!;
    expect(p.commands).toContain("brew install --cask android-platform-tools");
  });

  test("device unauthorized", () => {
    const s = state({ devices: listing("unauthorized"), debugMode: null });
    expect(steps(s)).toMatchObject({ detected: "done", authorized: "blocked", debug_mode: "pending" });
    expect(readiness(s).problems.find((p) => p.id === "unauthorized")!.body).toContain("Allow USB debugging");
  });

  test("no device and offline device", () => {
    expect(problemIds(state({ devices: listing(null) }))).toContain("no_device");
    expect(problemIds(state({ devices: listing("offline") }))).toContain("device_offline");
  });

  test("disconnected during capture", () => {
    const s = state({ capture: status([captureInfo({ state: "device_disconnected" })]) });
    expect(steps(s).stream).toBe("blocked");
    expect(readiness(s).problems.find((p) => p.id === "disconnected")!.body).toContain("without storing anything twice");
  });

  test("collector failed: shows the error and the collector's stderr", () => {
    const failed = captureInfo({ state: "failed", lastError: "collector_failed: logcat exited 5 times in 60 s", stderrTail: "- waiting for device -\nerror: closed" });
    const s = state({ capture: status([], [failed]) });
    expect(steps(s).stream).toBe("blocked");
    const p = readiness(s).problems.find((x) => x.id === "collector_failed")!;
    expect(p.body).toContain("collector_failed");
    expect(p.output).toContain("error: closed");
  });

  test("tag restore pending: shows the manual commands", () => {
    const cmd = `adb -s ${SERIAL} shell setprop log.tag.FA '""'`;
    const s = state({ capture: status([], [], [{ sessionId: "ses_old", deviceId: SERIAL, reason: "Firebase log tags may still be VERBOSE", manualCommands: [cmd] }]) });
    const p = readiness(s).problems.find((x) => x.id === "cleanup_ses_old")!;
    expect(p.severity).toBe("warning");
    expect(p.commands).toEqual([cmd]);
  });

  test("agent unreachable and stale token", () => {
    expect(problemIds(state({ connection: { kind: "waiting", attempt: 2, retryAt: 0, reason: "The agent is not running.", agentReachable: false } }))).toContain("agent_down");
    expect(problemIds(state({ connection: { kind: "waiting", attempt: 2, retryAt: 0, reason: "lost", agentReachable: true } }))).not.toContain("agent_down");
    expect(problemIds(state({ connection: { kind: "auth_failed", message: "reload" } }))).toContain("auth");
  });
});
