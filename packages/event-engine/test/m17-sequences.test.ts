/**
 * Sequences, Milestone 17: the `nexus-mobile.sequence` format and
 * `evaluateSequence` (attempts, strict mode, the window).
 *
 * Real events come from the redacted Galaxy S21 fixture (CFA Play), parsed and
 * normalized by the agent's own code. Events changed by a test are labelled
 * DERIVED; events made up by a test are labelled SYNTHETIC.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  checkSequence,
  issuePlace,
  conditionText,
  DEFAULT_IGNORED_EVENTS,
  evaluateSequence,
  newSequence,
  normalizeAndroidEvent,
  NormalizedEventSchema,
  parseFirebaseLogcat,
  SequenceTestResultSchema,
  SequenceWindowError,
  sequenceFileName,
  stepMatches,
  type NormalizedEvent,
  type Sequence,
  type SequenceStep,
} from "../src/index.ts";

const PKG = "com.chickfila.play";
const fixture = (p: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${p}`, import.meta.url)), "utf8");

const REAL: NormalizedEvent[] = parseFirebaseLogcat(fixture("cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log"))
  .events.filter((e) => e.appId === PKG && e.source === "logging_event_line")
  .map((e, i) =>
    NormalizedEventSchema.parse(
      normalizeAndroidEvent(e, {
        id: `evt_${String(i).padStart(3, "0")}`,
        sessionId: "ses_s21",
        device: { id: "R5CR206FTHB", model: "SM-G991U1", osVersion: "Android 15" },
        app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
        receivedAt: new Date(Date.UTC(2026, 11, 3, 17, 15, 40) + i).toISOString(),
        parserVersion: "test",
      }),
    ),
  );

/** SYNTHETIC: an event with this name, device time (ms) and parameters. */
let synthCount = 0;
function ev(name: string, ms: number, params: Record<string, string> = {}, extra: Partial<NormalizedEvent> = {}): NormalizedEvent {
  const t = REAL[0];
  return {
    ...t,
    id: `evt_syn_${String(synthCount++).padStart(5, "0")}`,
    sessionId: "ses_syn",
    eventName: name,
    eventShortName: undefined,
    timestamps: { ...t.timestamps, deviceEpochMs: 1_800_000_000_000 + ms },
    parameters: Object.entries(params).map(([n, v]) => ({ name: n, rawValue: v, type: "unknown" as const, typeSource: "log_text" as const })),
    ...extra,
  };
}

const seq = (steps: Array<string | SequenceStep>, o: Partial<Sequence> = {}): Sequence => ({
  ...newSequence(PKG, "test"),
  steps: steps.map((s) => (typeof s === "string" ? { eventName: s } : s)),
  ...o,
});
/** SYNTHETIC: events a, b, c… one per 10 ms, by name. */
const line = (...names: string[]) => names.map((n, i) => ev(n, i * 10));
const marks = (r: ReturnType<typeof evaluateSequence>, a = 0) => r.attempts[a].events.map((e) => `${e.eventName}:${e.mark}`);
const stepStates = (r: ReturnType<typeof evaluateSequence>, a = 0) => r.attempts[a].steps.map((s) => s.status);

describe("format", () => {
  test("a new sequence is valid, strict, with the default ignore list", () => {
    const s = newSequence(PKG);
    expect(checkSequence(s)).toEqual({ ok: true, value: s });
    expect(s.strict).toBe(true);
    expect(s.ignoredEvents).toEqual([...DEFAULT_IGNORED_EVENTS]);
    expect(DEFAULT_IGNORED_EVENTS).not.toContain("screen_view");
  });

  test("round trip gives the same JSON", () => {
    const s = seq([{ eventName: "screen_view", label: "Home", conditions: [{ parameter: "ga_screen", check: "equals", value: "Home", ignoreCase: true }, { parameter: "item_id", check: "present" }] }, "add_to_cart"], {
      description: "d",
    });
    const c = checkSequence(JSON.parse(JSON.stringify(s)));
    expect(c.ok && c.value).toEqual(s);
    // A parsed sequence (schema key order, as the agent stores it) reads back as the same JSON text.
    const again = checkSequence(JSON.parse(JSON.stringify(c.ok && c.value)));
    expect(again.ok && JSON.stringify(again.value)).toBe(JSON.stringify(c.ok && c.value));
  });

  test("refuses unknown keys, wrong format, wrong version and bad bounds", () => {
    expect(checkSequence([]).ok).toBe(false);
    expect(checkSequence({ ...newSequence(PKG), extra: 1 })).toMatchObject({ ok: false, code: "invalid_sequence" });
    expect(checkSequence({ ...newSequence(PKG), format: "nexus-mobile.rules" })).toMatchObject({ ok: false, code: "not_a_sequence" });
    expect(checkSequence({ ...newSequence(PKG), formatVersion: 3 })).toMatchObject({ ok: false, code: "unsupported_version" });
    expect(checkSequence({ ...newSequence(PKG), steps: [] })).toMatchObject({ ok: false, code: "invalid_sequence" });
    expect(checkSequence({ ...newSequence(PKG), steps: Array.from({ length: 51 }, () => ({ eventName: "a" })) }).ok).toBe(false);
    expect(checkSequence({ ...newSequence(PKG), name: "   " }).ok).toBe(false);
    expect(checkSequence({ ...newSequence(PKG), appIdentifier: "not an app" }).ok).toBe(false);
  });

  test("refuses a duplicate condition parameter, a duplicate ignored name, and ignoreCase without equals", () => {
    // Milestone 19: the condition rules below are version 1's, still applied to a version 1 file.
    const v1 = (steps: unknown[]) => ({ ...newSequence(PKG, "test"), formatVersion: 1, steps });
    const dupCond = checkSequence(v1([{ eventName: "a", conditions: [{ parameter: "x" }, { parameter: "x", equals: "1" }] }]));
    expect(dupCond.ok === false && dupCond.issues[0]).toMatch(/^Step 1, condition 2, parameter: /);
    const dupIgnore = checkSequence(seq(["a"], { ignoredEvents: ["x", "x"] }));
    expect(dupIgnore.ok === false && dupIgnore.issues[0]).toMatch(/^Ignored event 2: /);
    const ic = checkSequence(v1([{ eventName: "a", conditions: [{ parameter: "x", ignoreCase: true }] }]));
    expect(ic.ok === false && ic.issues[0]).toMatch(/^Step 1, condition 1, ignore case: /);
    const empty = checkSequence(seq(["a", { eventName: "b", conditions: [{ parameter: "", check: "present" }] }, ""]));
    expect(empty.ok === false && empty.issues).toEqual(["Step 2, condition 1, parameter: is empty", "Step 3, event name: is empty"]);
    expect(issuePlace([])).toBe("File");
    expect(issuePlace(["name"])).toBe("Name");
  });

  test("condition text and the export file name", () => {
    expect(conditionText({ eventName: "a", conditions: [{ parameter: "ga_screen", check: "equals", value: "Home" }, { parameter: "id", check: "present" }, { parameter: "x", check: "equals", value: "Y", ignoreCase: true }] })).toBe(
      'ga_screen = "Home", id present, x = "Y" (any case)',
    );
    expect(sequenceFileName({ appIdentifier: PKG, name: "Featured → watch / A" })).toBe("com.chickfila.play-Featured-watch-A.sequence.json");
  });
});

describe("matching", () => {
  const sv = REAL.find((e) => e.eventName === "screen_view" && e.parameters.some((p) => p.rawValue === "menu_featured"))!;

  test("by logged name and by short name", () => {
    expect(sv.eventShortName).toBe("_vs");
    expect(stepMatches(sv, { eventName: "screen_view" })).toBe(true);
    expect(stepMatches(sv, { eventName: "_vs" })).toBe(true);
    expect(stepMatches(sv, { eventName: "view_item" })).toBe(false);
  });

  test("present and equals, by parameter name or short name", () => {
    expect(stepMatches(sv, { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "present" }] })).toBe(true);
    expect(stepMatches(sv, { eventName: "screen_view", conditions: [{ parameter: "_sn", check: "equals", value: "menu_featured" }] })).toBe(true);
    expect(stepMatches(sv, { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "MENU_FEATURED" }] })).toBe(false);
    expect(stepMatches(sv, { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "MENU_FEATURED", ignoreCase: true }] })).toBe(true);
    expect(stepMatches(sv, { eventName: "screen_view", conditions: [{ parameter: "item_id", check: "present" }] })).toBe(false);
  });

  test("no coercion: 1 and 1.0 differ", () => {
    const e = ev("x", 0, { value: "1.0" });
    expect(stepMatches(e, { eventName: "x", conditions: [{ parameter: "value", check: "equals", value: "1" }] })).toBe(false);
    expect(stepMatches(e, { eventName: "x", conditions: [{ parameter: "value", check: "equals", value: "1.0" }] })).toBe(true);
  });
});

describe("walking", () => {
  test("a clean pass, with events before the first attempt and ignored events", () => {
    const r = evaluateSequence(line("x", "a", "user_engagement", "b", "c"), seq(["a", "b", "c"]));
    expect(SequenceTestResultSchema.parse(r)).toEqual(r);
    expect(r.beforeFirstAttempt).toBe(1);
    expect(r.summary).toEqual({ attempts: 1, passed: 1, failed: 0, inProgress: 0 });
    expect(marks(r)).toEqual(["a:step", "user_engagement:ignored", "b:step", "c:step"]);
    expect(r.attempts[0].findings).toBe(0);
    expect(r.stepCounts).toBeNull();
  });

  test("a skipped step that comes late is out of order, not missing", () => {
    const r = evaluateSequence(line("a", "c", "b"), seq(["a", "b", "c"]));
    expect(stepStates(r)).toEqual(["matched", "out_of_order", "matched"]);
    expect(marks(r)).toEqual(["a:step", "c:step", "b:out_of_order"]);
    expect(r.attempts[0]).toMatchObject({ status: "failed", findings: 1 });
  });

  test("a skipped step that never comes is missing", () => {
    const r = evaluateSequence(line("a", "c"), seq(["a", "b", "c"]));
    expect(stepStates(r)).toEqual(["matched", "missing", "matched"]);
    expect(r.attempts[0].status).toBe("failed");
  });

  test("a duplicate is a finding in strict mode only", () => {
    const strict = evaluateSequence(line("a", "b", "b", "c"), seq(["a", "b", "c"]));
    expect(marks(strict)).toEqual(["a:step", "b:step", "b:duplicate", "c:step"]);
    expect(strict.attempts[0]).toMatchObject({ status: "failed", findings: 1 });
    const loose = evaluateSequence(line("a", "b", "b", "c"), seq(["a", "b", "c"], { strict: false }));
    expect(marks(loose)).toEqual(["a:step", "b:step", "b:duplicate", "c:step"]);
    expect(loose.attempts[0]).toMatchObject({ status: "passed", findings: 0 });
  });

  test("unexpected (strict), not a step (non-strict), and after the journey", () => {
    const strict = evaluateSequence(line("a", "noise", "b", "tail"), seq(["a", "b"]));
    expect(marks(strict)).toEqual(["a:step", "noise:unexpected", "b:step", "tail:after"]);
    expect(strict.attempts[0]).toMatchObject({ status: "failed", findings: 1 });
    const loose = evaluateSequence(line("a", "noise", "b", "tail"), seq(["a", "b"], { strict: false }));
    expect(marks(loose)).toEqual(["a:step", "noise:other", "b:step", "tail:other"]);
    expect(loose.attempts[0].status).toBe("passed");
  });

  test("a later step with step 1's name is matched before a new attempt starts (rule 2.1 before 2.2)", () => {
    const r = evaluateSequence(line("screen_view", "tap", "screen_view"), seq(["screen_view", "tap", "screen_view"]));
    expect(r.summary.attempts).toBe(1);
    expect(stepStates(r)).toEqual(["matched", "matched", "matched"]);
  });

  test("several attempts, each with its own result and event range", () => {
    const events = line("a", "b", "c", "a", "c", "a", "b");
    const r = evaluateSequence(events, seq(["a", "b", "c"]));
    expect(r.summary).toEqual({ attempts: 3, passed: 1, failed: 2, inProgress: 0 });
    expect(r.attempts.map((a) => a.status)).toEqual(["passed", "failed", "failed"]);
    expect(r.attempts.map((a) => [a.startEventId, a.endEventId])).toEqual([
      [events[0].id, events[2].id],
      [events[3].id, events[4].id],
      [events[5].id, events[6].id],
    ]);
    expect(stepStates(r, 1)).toEqual(["matched", "missing", "matched"]);
    expect(stepStates(r, 2)).toEqual(["matched", "matched", "missing"]);
  });

  test("open: the last attempt's unreached steps are waiting (in progress); earlier attempts are unchanged", () => {
    const r = evaluateSequence(line("a", "b", "a", "b"), seq(["a", "b", "c"]), { open: true });
    expect(r.attempts.map((a) => a.status)).toEqual(["failed", "in_progress"]);
    expect(stepStates(r, 1)).toEqual(["matched", "matched", "waiting"]);
    const failedOpen = evaluateSequence(line("a", "noise"), seq(["a", "b"]), { open: true });
    expect(failedOpen.attempts[0].status).toBe("in_progress"); // trailing noise is after the journey
    const skippedOpen = evaluateSequence(line("a", "c"), seq(["a", "b", "c", "d"]), { open: true });
    expect(stepStates(skippedOpen)).toEqual(["matched", "missing", "matched", "waiting"]);
    expect(skippedOpen.attempts[0].status).toBe("failed");
  });

  test("no attempt: step counts", () => {
    const r = evaluateSequence(line("b", "b", "c"), seq(["a", "b", "c"]));
    expect(r.attempts).toEqual([]);
    expect(r.beforeFirstAttempt).toBe(3);
    expect(r.stepCounts).toEqual([0, 2, 1]);
    expect(r.summary.attempts).toBe(0);
  });

  test("conditions tell repeated screen_views apart", () => {
    const events = [ev("screen_view", 0, { ga_screen: "home" }), ev("screen_view", 10, { ga_screen: "cart" }), ev("screen_view", 20, { ga_screen: "checkout" })];
    const s = seq([
      { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "home" }] },
      { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "checkout" }] },
    ]);
    const r = evaluateSequence(events, s);
    expect(marks(r)).toEqual(["screen_view:step", "screen_view:unexpected", "screen_view:step"]);
  });
});

describe("window", () => {
  const events = line("a", "b", "c", "a", "b", "c");

  test("from and to cut the device-time order, both included", () => {
    const r = evaluateSequence(events, seq(["a", "b", "c"]), { from: events[3].id, to: events[5].id });
    expect(r.windowEventCount).toBe(3);
    expect(r.summary).toMatchObject({ attempts: 1, passed: 1 });
  });

  test("unknown and reversed windows are errors", () => {
    expect(() => evaluateSequence(events, seq(["a"]), { from: "evt_nope" })).toThrow(SequenceWindowError);
    expect(() => evaluateSequence(events, seq(["a"]), { from: events[4].id, to: events[1].id })).toThrow(expect.objectContaining({ code: "window_reversed" }));
  });

  test("input order does not matter; device-time ties break on received time, then id", () => {
    const shuffled = [events[4], events[0], events[2], events[5], events[1], events[3]];
    expect(evaluateSequence(shuffled, seq(["a", "b", "c"]))).toEqual(evaluateSequence(events, seq(["a", "b", "c"])));
    const tieA = ev("a", 0, {}, { id: "evt_tie_2", timestamps: { ...events[0].timestamps, received: "2026-12-09T10:00:00.000Z" } });
    const tieB = ev("b", 0, {}, { id: "evt_tie_1", timestamps: { ...events[0].timestamps, received: "2026-12-09T10:00:00.000Z" } });
    // Same device and received time: the id decides, so b (evt_tie_1) comes first and a starts the attempt after it.
    const r = evaluateSequence([tieA, tieB], seq(["a", "b"]));
    expect(r.beforeFirstAttempt).toBe(1);
    expect(stepStates(r)).toEqual(["matched", "missing"]);
  });
});

describe("the S21 journey (real events)", () => {
  const journey = (strict: boolean) =>
    seq(
      [
        { eventName: "screen_view", label: "Featured", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] },
        { eventName: "element_click", conditions: [{ parameter: "name", check: "equals", value: "cowz_world" }] },
        { eventName: "screen_view", label: "Cowz World start-up", conditions: [{ parameter: "ga_screen", check: "equals", value: "cowz_world_start_up" }] },
        "cowz_world_start",
        "cowz_world_character_select",
        "cowz_world_fast_travel",
      ],
      { strict, ignoredEvents: [...DEFAULT_IGNORED_EVENTS, "activity_start", "activity_end", "appstate", "error", "cdn_files_parsed"] },
    );

  test("passes as captured (order only); strict flags the loader screen_views between the steps", () => {
    const loose = evaluateSequence(REAL, journey(false));
    expect(loose.summary).toEqual({ attempts: 1, passed: 1, failed: 0, inProgress: 0 });
    expect(loose.beforeFirstAttempt).toBe(2);
    const strict = evaluateSequence(REAL, journey(true));
    const unexpected = strict.attempts[0].events.filter((e) => e.mark === "unexpected");
    expect(unexpected.map((e) => e.eventName)).toEqual(["screen_view", "screen_view", "screen_view"]);
    expect(strict.attempts[0].steps.every((s) => s.status === "matched")).toBe(true);
  });

  test("DERIVED: character select logged before Cowz World start gives exactly one out-of-order step", () => {
    const start = REAL.find((e) => e.eventName === "cowz_world_start")!;
    const select = REAL.find((e) => e.eventName === "cowz_world_character_select")!;
    const swapped = REAL.map((e) =>
      e.id === start.id ? { ...e, timestamps: select.timestamps } : e.id === select.id ? { ...e, timestamps: start.timestamps } : e,
    );
    const r = evaluateSequence(swapped, journey(false));
    expect(r.attempts[0].steps.map((s) => s.status)).toEqual(["matched", "matched", "matched", "out_of_order", "matched", "matched"]);
    expect(r.attempts[0].steps[3].eventId).toBe(start.id);
    expect(r.attempts[0].findings).toBe(1);
  });
});

describe("size", () => {
  test("20,000 SYNTHETIC events × 50 steps", () => {
    const names = Array.from({ length: 50 }, (_, i) => `step_${i}`);
    const events: NormalizedEvent[] = [];
    for (let i = 0; i < 20_000; i++) events.push(ev(i % 7 === 3 ? "user_engagement" : names[i % 50], i, { i: String(i) }));
    const t0 = performance.now();
    const r = evaluateSequence(events, seq(names));
    const ms = performance.now() - t0;
    console.log(`[m17] 20,000 events × 50 steps: ${ms.toFixed(0)} ms, ${r.summary.attempts} attempts`);
    expect(r.summary.attempts).toBeGreaterThan(300);
    expect(ms).toBeLessThan(2000);
  });
});
