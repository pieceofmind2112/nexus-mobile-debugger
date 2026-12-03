/**
 * Fixtures captured during Milestone 1 (2026-12-03), all real device output,
 * redacted with scripts/redact-fixture.ts.
 */
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseFirebaseLogcat, parseFirebaseSyslog } from "../src/index.ts";

const fixture = (p: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/${p}`, import.meta.url)), "utf8");

describe("Android: a live agent session (Galaxy S21, CFA Play 2026.6.1, verbose logging only)", () => {
  const r = parseFirebaseLogcat(fixture("android/cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log"));
  const cfa = r.events.filter((e) => e.appId === "com.chickfila.play");

  test("every line is recognised and every CFA Play event is attributed with high confidence", () => {
    expect(r.stats.unrecognisedLines).toBe(0);
    expect(r.diagnostics).toEqual([]);
    expect(cfa).toHaveLength(22);
    expect(cfa.every((e) => e.confidence === "high" && e.androidUser === 0 && e.rawIds.length === 4)).toBe(true);
  });

  test("the startup sequence and a Cowz World run are captured in order", () => {
    expect(cfa.map((e) => e.eventName)).toEqual([
      "screen_view", "startup", "screen_view", "activity_start", "appstate", "appstate", "appstate", "appstate", "error",
      "cdn_files_parsed", "element_click", "activity_end", "screen_view", "screen_view", "screen_view", "screen_view",
      "activity_start", "cowz_world_start", "cowz_world_character_select", "cowz_world_fast_travel",
      "cowz_world_activity_start", "cowz_world_activity_complete",
    ]);
    const done = Object.fromEntries(cfa.at(-1)!.params.map((p) => [p.name, p.raw]));
    expect(done).toMatchObject({ activity_name: "Kart Racing", golden_acorns_found: "True", vehicle_selection: "Circus Burger Truck" });
  });

  test("the same SDK rejection as in Milestone 0 is reproduced", () => {
    expect(r.rejected.map((x) => [x.eventName, x.appId])).toEqual([["age-requested", "com.chickfila.play"]]);
  });
});

describe("iOS: idevicesyslog -m FirebaseAnalytics while the app was in use (TestFlight build 423, debug mode on)", () => {
  const r = parseFirebaseSyslog(fixture("ios/cfa-play-testflight-build423_idevicesyslog-m-FirebaseAnalytics.log"));

  test("every multi-line record survives the -m filter: no orphan lines, no truncated blocks", () => {
    expect(r.orphanLines).toEqual([]);
    expect(r.events).toHaveLength(47);
    expect(r.events.every((e) => e.warnings.length === 0)).toBe(true);
    expect(r.events.every((e) => e.loggedParams !== undefined && e.debugMode)).toBe(true);
  });

  test("events are captured with their parameters exactly as logged", () => {
    const bail = r.events.find((e) => e.eventName === "cowz_world_activity_bail")!;
    expect(bail).toBeDefined();
    const start = r.events.find((e) => e.eventName === "cowz_world_start")!;
    const p = Object.fromEntries(start.params.map((x) => [x.name, x.raw]));
    expect(p.build).toBe("423");
    expect(p.first_time_user).toBe("False");
    expect(p.user_id).toMatch(/^00000000-0000-4000-8000-\d{12}$/); // redacted UUID
    expect(start.params.every((x) => x.type === "unknown")).toBe(true);
  });

  test("the debug-logging state of the launch is read from the SDK's own notice", () => {
    expect(r.processes).toHaveLength(1);
    expect(r.processes[0]).toMatchObject({ process: "CFAPlay", debugLogging: true, hintArgument: "-noFIRAnalyticsDebugEnabled" });
  });

  test("the SDK-side rejection of age-requested is surfaced", () => {
    expect(r.rejected.map((x) => x.eventName)).toEqual(["age-requested"]);
  });
});

describe("iOS: launch with -FIRDebugDisabled, then a plain launch (same capture)", () => {
  const r = parseFirebaseSyslog(fixture("ios/cfa-play-testflight-build423_debug-disabled-then-plain-launch.log"));
  const [disabled, plain] = r.processes;

  test("with debug mode disabled, no Logging event record reaches the syslog at all", () => {
    expect(disabled).toMatchObject({ debugLogging: false, hintArgument: "-FIRAnalyticsDebugEnabled" });
    expect(r.events.filter((e) => e.pid === disabled.pid)).toEqual([]);
    // …although the app ran its startup flow: the Error-level rejection is still printed.
    expect(r.rejected.filter((x) => x.pid === disabled.pid).map((x) => x.eventName)).toEqual(["age-requested"]);
  });

  test("the next plain launch is back in debug mode: -FIRDebugDisabled did not persist on this build", () => {
    expect(plain).toMatchObject({ debugLogging: true });
    const events = r.events.filter((e) => e.pid === plain.pid);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.debugMode)).toBe(true);
  });
});
