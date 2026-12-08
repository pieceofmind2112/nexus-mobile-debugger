/**
 * Run comparison (Milestone 12). Both runs are real Galaxy S21 captures of
 * CFA Play from the redacted fixtures, parsed and normalized by the agent's
 * own code. Anything changed by a test is labelled DERIVED.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { compareRuns as compareAny, isVolatile, normalizeAndroidEvent, NormalizedEventSchema, parseFirebaseLogcat, type ComparableFinding, type NormalizedEvent, VOLATILE_PARAMETERS } from "../src/index.ts";
import { defaultRunName, RunNameSchema, UpdateSavedRunBodySchema } from "../src/saved.ts";

const PKG = "com.chickfila.play";
const fixture = (p: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${p}`, import.meta.url)), "utf8");

function realEvents(file: string, sessionId: string, prefix: string): NormalizedEvent[] {
  return parseFirebaseLogcat(fixture(file))
    .events.filter((e) => e.appId === PKG && e.source === "logging_event_line")
    .map((e, i) =>
      NormalizedEventSchema.parse(
        normalizeAndroidEvent(e, {
          id: `${prefix}_${String(i).padStart(3, "0")}`,
          sessionId,
          device: { id: "R5CR206FTHB", model: "SM-G991U1", osVersion: "Android 15" },
          app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
          receivedAt: new Date(Date.UTC(2026, 11, 3, 17, 15, 40) + i).toISOString(),
          parserVersion: "test",
        }),
      ),
    );
}

/** Milestone 1 agent session: 22 events. Used as the baseline. */
const BASE = realEvents("cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log", "ses_base", "evt_b");
/** The same capture under other ids: the "same build, same path" run. */
const SAME = realEvents("cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log", "ses_run", "evt_r");
/** Milestone 0 capture: 26 events from another day. */
const OTHER = realEvents("cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log", "ses_other", "evt_o");

/** Milestone 12's matching, set explicitly since Milestone 13 made sequence alignment the default. */
const compareRuns = (...[b, r, o]: Parameters<typeof compareAny>) => compareAny(b, r, { ...o, match: "occurrence" });

const none = { events: [] as NormalizedEvent[], findings: [] as ComparableFinding[] };
const run = (events: NormalizedEvent[], findings: ComparableFinding[] = []) => ({ events, findings });
const nth = (events: NormalizedEvent[], name: string, n = 1) => events.filter((e) => e.eventName === name)[n - 1];

/** DERIVED: one event of a run, changed. */
function derive(events: NormalizedEvent[], name: string, change: (e: NormalizedEvent) => NormalizedEvent, n = 1): NormalizedEvent[] {
  const target = nth(events, name, n);
  return events.map((e) => (e === target ? change(e) : e));
}
const withParam = (e: NormalizedEvent, name: string, change: (p: NormalizedEvent["parameters"][number]) => NormalizedEvent["parameters"][number] | null): NormalizedEvent => ({
  ...e,
  parameters: e.parameters.flatMap((p) => (p.name === name ? (change(p) ?? []) : [p])),
});

describe("compareRuns: events", () => {
  test("the same capture under other ids matches event for event, with no differences", () => {
    const c = compareRuns(run(BASE), run(SAME));
    expect(c.differences).toEqual([]);
    expect(c.matchedEvents).toBe(BASE.length);
    expect(c.baselineEvents).toBe(22);
    expect(c.runEvents).toBe(22);
  });

  test("events match by name and occurrence: the 4 appstate events are appstate #1..#4", () => {
    // DERIVED: the run lost its second appstate. The 2nd..4th pair up in order, so "appstate #4" is the one missing.
    const second = nth(SAME, "appstate", 2);
    const c = compareRuns(run(BASE), run(SAME.filter((e) => e !== second)));
    const missing = c.differences.filter((d) => d.kind === "missing_event");
    expect(missing.map((d) => d.key)).toEqual(["appstate #4"]);
    expect(missing[0].baselineEventId).toBe(nth(BASE, "appstate", 4).id);
    expect(missing[0].runEventId).toBeNull();
  });

  test("an event only the run has is added; one only the baseline has is missing", () => {
    // DERIVED: element_click renamed in the run.
    const events = derive(SAME, "element_click", (e) => ({ ...e, eventName: "element_tap" }));
    const c = compareRuns(run(BASE), run(events));
    expect(c.differences.filter((d) => d.kind !== "changed_value").map((d) => [d.kind, d.key])).toEqual([
      ["missing_event", "element_click #1"],
      ["added_event", "element_tap #1"],
    ]);
    expect(c.counts.missing_event).toBe(1);
    expect(c.counts.added_event).toBe(1);
  });

  test("an empty side: everything is added or missing", () => {
    expect(compareRuns(none, run(BASE)).counts.added_event).toBe(22);
    expect(compareRuns(run(BASE), none).counts.missing_event).toBe(22);
    expect(compareRuns(none, none).differences).toEqual([]);
  });
});

describe("compareRuns: parameters", () => {
  test("missing, added, changed value and changed type are reported per matched event", () => {
    // DERIVED: character removed, location changed, a new parameter, and number_of_players typed as a number.
    let events = derive(SAME, "cowz_world_character_select", (e) => withParam(e, "character", () => null));
    events = derive(events, "cowz_world_fast_travel", (e) => ({
      ...withParam(e, "location", (p) => ({ ...p, rawValue: "Barn" })),
      parameters: [...withParam(e, "location", (p) => ({ ...p, rawValue: "Barn" })).parameters, { name: "derived_flag", rawValue: "1", type: "unknown", typeSource: "log_text" }],
    }));
    events = derive(events, "cowz_world_start", (e) => withParam(e, "number_of_players", (p) => ({ ...p, type: "number", value: 1 })));
    const c = compareRuns(run(BASE), run(events));
    expect(c.differences.map((d) => [d.kind, d.key, d.parameter, d.before, d.after])).toEqual([
      ["changed_type", "cowz_world_start #1", "number_of_players", "unknown", "number"],
      ["missing_parameter", "cowz_world_character_select #1", "character", "Daisy", null],
      ["added_parameter", "cowz_world_fast_travel #1", "derived_flag", null, "1"],
      ["changed_value", "cowz_world_fast_travel #1", "location", "Race Track", "Barn"],
    ]);
  });

  test("values are compared as logged: no coercion ('1' is not '1.0', 'False' is not 'false')", () => {
    // DERIVED
    let events = derive(SAME, "cowz_world_start", (e) => withParam(e, "event_count", (p) => ({ ...p, rawValue: "1.0" })));
    events = derive(events, "cowz_world_start", (e) => withParam(e, "first_time_user", (p) => ({ ...p, rawValue: "false" })));
    const c = compareRuns(run(BASE), run(events));
    expect(c.differences.map((d) => [d.parameter, d.before, d.after])).toEqual([
      ["event_count", "1", "1.0"],
      ["first_time_user", "False", "false"],
    ]);
  });

  test("volatile parameters: changed values are skipped by default, counted, and shown when included", () => {
    // Two real captures from different days: screen ids and engagement times differ.
    const ignored = compareRuns(run(BASE), run(OTHER));
    expect(ignored.volatile).toBe("ignore");
    expect(ignored.volatileSkipped).toBeGreaterThan(0);
    expect(ignored.differences.some((d) => d.volatile)).toBe(false);
    const included = compareRuns(run(BASE), run(OTHER), { volatile: "include" });
    expect(included.volatileSkipped).toBe(0);
    const vol = included.differences.filter((d) => d.volatile);
    expect(vol.length).toBe(ignored.volatileSkipped);
    const names = new Set(vol.map((d) => d.parameter));
    expect(names.has("ga_screen_id")).toBe(true);
    for (const n of names) expect(VOLATILE_PARAMETERS.map((v) => v.name)).toContain(n);
    for (const d of vol) expect(["changed_value", "changed_type"]).toContain(d.kind);
  });

  test("a volatile parameter that disappears is still reported, marked volatile", () => {
    // DERIVED: the run's first screen_view lost ga_screen_id.
    const events = derive(SAME, "screen_view", (e) => withParam(e, "ga_screen_id", () => null));
    const c = compareRuns(run(BASE), run(events));
    expect(c.differences).toEqual([
      expect.objectContaining({ kind: "missing_parameter", key: "screen_view #1", parameter: "ga_screen_id", before: "1946976456542905916", after: null, volatile: true }),
    ]);
  });

  test("short names are volatile too (_sid, _sno, _et, _si, _pi)", () => {
    for (const [name, shortName] of [["ga_session_id", "_sid"], ["ga_session_number", "_sno"], ["engagement_time_msec", "_et"], ["ga_screen_id", "_si"], ["ga_previous_id", "_pi"]]) {
      expect(isVolatile({ name, shortName })).toBe(true);
      expect(isVolatile({ name: shortName, shortName: undefined })).toBe(true);
    }
    expect(isVolatile({ name: "ga_screen", shortName: "_sn" })).toBe(false);
  });
});

describe("compareRuns: QA findings", () => {
  const finding = (eventId: string, over: Partial<ComparableFinding> = {}): ComparableFinding => ({
    eventId,
    check: "required",
    status: "fail",
    target: { kind: "parameter", name: "character", index: null },
    ruleLabel: "cowz_world_character_select",
    message: "Required parameter character is missing.",
    ...over,
  });
  const base = nth(BASE, "cowz_world_character_select").id;
  const mine = nth(SAME, "cowz_world_character_select").id;

  test("a finding only the run has is added; one only the baseline has is resolved", () => {
    expect(compareRuns(run(BASE), run(SAME, [finding(mine)])).differences.map((d) => d.kind)).toEqual(["finding_added"]);
    const resolved = compareRuns(run(BASE, [finding(base)]), run(SAME)).differences;
    expect(resolved).toEqual([expect.objectContaining({ kind: "finding_resolved", key: "cowz_world_character_select #1", after: null })]);
    expect(resolved[0].before).toContain("Required parameter character is missing.");
  });

  test("the same finding on both sides is no difference, even if the parameter moved", () => {
    const c = compareRuns(run(BASE, [finding(base, { target: { kind: "parameter", name: "character", index: 3 } })]), run(SAME, [finding(mine, { target: { kind: "parameter", name: "character", index: 7 } })]));
    expect(c.differences).toEqual([]);
  });

  test("findings of unmatched events are not compared (the event difference says it)", () => {
    const c = compareRuns(run(BASE, [finding(base)]), run(SAME.filter((e) => e.id !== mine)));
    expect(c.differences.map((d) => d.kind)).toEqual(["missing_event"]);
  });
});

describe("compareRuns: order", () => {
  test("differences are in run order (time since each run's first event), then by key", () => {
    // DERIVED: a change early and a change late in the run.
    let events = derive(SAME, "cowz_world_activity_complete", (e) => withParam(e, "time", (p) => ({ ...p, rawValue: "1" })));
    events = derive(events, "startup", (e) => withParam(e, "userDeviceCategory", (p) => ({ ...p, rawValue: "tablet" })));
    const c = compareRuns(run(BASE), run(events));
    expect(c.differences.map((d) => d.key)).toEqual(["startup #1", "cowz_world_activity_complete #1"]);
  });

  test("is deterministic whatever order the events come in", () => {
    const a = compareRuns(run(BASE), run(OTHER), { volatile: "include" });
    const b = compareRuns(run([...BASE].reverse()), run([...OTHER].reverse()), { volatile: "include" });
    expect(b).toEqual(a);
  });
});

describe("saved run names", () => {
  test("default name: app and start time", () => {
    expect(defaultRunName(PKG, "2026-12-03T17:15:40.000Z", () => "Dec 3, 2026, 12:15:40 PM")).toBe(`${PKG} · Dec 3, 2026, 12:15:40 PM`);
  });
  test("names are trimmed, not empty, at most 120 characters", () => {
    expect(RunNameSchema.parse("  baseline 2026.6.1  ")).toBe("baseline 2026.6.1");
    expect(RunNameSchema.safeParse("   ").success).toBe(false);
    expect(RunNameSchema.safeParse("x".repeat(121)).success).toBe(false);
    expect(UpdateSavedRunBodySchema.safeParse({}).success).toBe(false);
    expect(UpdateSavedRunBodySchema.safeParse({ baseline: true }).success).toBe(true);
  });
});
