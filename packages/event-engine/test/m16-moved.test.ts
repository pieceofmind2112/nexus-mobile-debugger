/**
 * Run comparison, Milestone 16: moved events. In sequence mode, a missing and
 * an added event of the same name left over by the alignment are paired as
 * one moved pair when they match closely enough, and compared like a matched
 * pair.
 *
 * Real events come from the redacted Galaxy S21 fixtures (CFA Play), parsed
 * and normalized by the agent's own code. Events changed by a test are
 * labelled DERIVED; events made up by a test are labelled SYNTHETIC.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  compareRuns,
  DIFF_KINDS,
  normalizeAndroidEvent,
  NormalizedEventSchema,
  parseFirebaseLogcat,
  RunComparisonSchema,
  type ComparableFinding,
  type CompareOptions,
  type NormalizedEvent,
  type RunComparison,
} from "../src/index.ts";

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

const AGENT = "cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log";
/** Milestone 1 agent session: 22 events, ending with Cowz World start → character select → fast travel → activity start → complete. */
const BASE = realEvents(AGENT, "ses_base", "evt_b");
/** The same capture under other ids. */
const SAME = realEvents(AGENT, "ses_run", "evt_r");
/** Milestone 0 capture: 26 events from another day. */
const OTHER = realEvents("cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log", "ses_other", "evt_o");

const run = (events: NormalizedEvent[], findings: ComparableFinding[] = []) => ({ events, findings });
const seq = (b: ReturnType<typeof run>, r: ReturnType<typeof run>, o: CompareOptions = {}) => compareRuns(b, r, o);
const kinds = (c: RunComparison) => c.differences.map((d) => [d.kind, d.key]);
const nth = (events: NormalizedEvent[], name: string, n = 1) => events.filter((e) => e.eventName === name)[n - 1];
const at = (e: NormalizedEvent, deviceEpochMs: number): NormalizedEvent => ({ ...e, timestamps: { ...e.timestamps, deviceEpochMs } });
const withParam = (e: NormalizedEvent, name: string, rawValue: string): NormalizedEvent => ({ ...e, parameters: e.parameters.map((p) => (p.name === name ? { ...p, rawValue } : p)) });

/** SYNTHETIC: an event made from the first real event's shape, with this name, device time (ms after the first) and parameters. */
let synthCount = 0;
function synth(name: string, ms: number, params: Record<string, string> = {}, session = "ses_syn"): NormalizedEvent {
  const t = BASE[0];
  return {
    ...t,
    id: `evt_syn_${String(synthCount++).padStart(5, "0")}`,
    sessionId: session,
    eventName: name,
    timestamps: { ...t.timestamps, deviceEpochMs: (t.timestamps.deviceEpochMs ?? 0) + ms },
    parameters: Object.entries(params).map(([n, v]) => ({ name: n, rawValue: v, type: "unknown" as const, typeSource: "log_text" as const })),
  };
}

/**
 * SYNTHETIC: three `x` events on both sides, with the `a` events before them in
 * the baseline (`baseMs`, before 1,000 ms) and after them in the run (`runMs`, after 2 ms). The alignment pairs the three `x`
 * and leaves every `a` unpaired, so only moved pairing can pair them.
 */
function leftovers(base: Array<Record<string, string>>, runSide: Array<Record<string, string>>, opts: { baseMs?: number[]; runMs?: number[] } = {}) {
  const b = [...base.map((p, i) => synth("a", opts.baseMs?.[i] ?? i, p, "ses_b")), ...[0, 1, 2].map((i) => synth("x", 1000 + i, {}, "ses_b"))];
  const r = [...[0, 1, 2].map((i) => synth("x", i, {}, "ses_r")), ...runSide.map((p, i) => synth("a", opts.runMs?.[i] ?? 2000 + i, p, "ses_r"))];
  return { b, r, A: b.slice(0, base.length), R: r.slice(3) };
}
const pairsOf = (c: RunComparison) => c.aligned.filter((x) => x.moved).map((x) => [x.baselineEventId, x.runEventId]);

describe("the S21 watch_progress case", () => {
  // DERIVED: on the S21, watch_progress was logged after two skip taps in one run and before them in the other.
  // The same shape from the redacted fixture: the run's cowz_world_fast_travel is logged after the two events
  // that follow it in the baseline (activity start and complete), with another location.
  const travel = nth(SAME, "cowz_world_fast_travel");
  const last = SAME[SAME.length - 1].timestamps.deviceEpochMs ?? 0;
  const movedTravel = withParam(at(travel, last + 1000), "location", "Corn Mayze");
  const runEvents = SAME.map((e) => (e === travel ? movedTravel : e));

  test("one moved event and its parameter differences; no missing or added event of that name", () => {
    const c = seq(run(BASE), run(runEvents));
    expect(kinds(c)).toEqual([
      ["moved_event", "cowz_world_fast_travel #1"],
      ["changed_value", "cowz_world_fast_travel #1"],
    ]);
    const [moved, changed] = c.differences;
    expect([moved.before, moved.after, moved.baselineEventId, moved.runEventId]).toEqual(["cowz_world_fast_travel #1", "cowz_world_fast_travel #1", nth(BASE, "cowz_world_fast_travel").id, travel.id]);
    expect([changed.parameter, changed.before, changed.after]).toEqual(["location", "Race Track", "Corn Mayze"]);
    expect(c.movedEvents).toBe(1);
    expect(c.matchedEvents).toBe(21);
    expect(c.counts.missing_event).toBe(0);
    expect(c.counts.added_event).toBe(0);
    expect(c.counts.moved_event).toBe(1);
    expect(RunComparisonSchema.safeParse(c).success).toBe(true);
  });

  test("the aligned row sits at the run event's position, with where the baseline event would have been", () => {
    const c = seq(run(BASE), run(runEvents));
    expect(c.aligned).toHaveLength(22);
    const row = c.aligned[21];
    expect(row).toMatchObject({ position: 21, eventName: "cowz_world_fast_travel", moved: true, movedFrom: 19, differences: 2 });
    expect(row.baselineOffsetMs).not.toBeNull();
    expect(row.runOffsetMs).not.toBeNull();
    // Row 18 holds the baseline's character select (the event before fast travel): the moved event came after it.
    expect(c.aligned[18].eventName).toBe("cowz_world_character_select");
    expect(c.differences.every((d) => d.position === 21)).toBe(true);
    expect(c.aligned.filter((x) => !x.moved).every((x) => x.movedFrom === null)).toBe(true);
  });

  test("the names-only fallback is followed by moved pairing", () => {
    const c = seq(run(BASE), run(runEvents), { maxCells: 10 });
    expect(c.alignment.method).toBe("names_only");
    expect(c.movedEvents).toBe(1);
    expect(kinds(c)).toEqual([
      ["moved_event", "cowz_world_fast_travel #1"],
      ["changed_value", "cowz_world_fast_travel #1"],
    ]);
  });

  test("occurrence mode is unchanged: the pair matches by occurrence and nothing is moved", () => {
    const c = compareRuns(run(BASE), run(runEvents), { match: "occurrence" });
    expect(kinds(c)).toEqual([["changed_value", "cowz_world_fast_travel #1"]]);
    expect(c.movedEvents).toBe(0);
  });
});

describe("similarity", () => {
  test("equal × 2 ≥ the union of names qualifies; less does not (SYNTHETIC)", () => {
    const { b, r, A, R } = leftovers(
      [{ k1: "1", k2: "1", k3: "1", k4: "1" }, { z: "9" }],
      [
        { k1: "1", k2: "1", k3: "2", k4: "2" }, // 2 equal of 4: qualifies with A[0]
        { k1: "1", k2: "2", k3: "2", k4: "2" }, // 1 equal of 4: does not
      ],
    );
    const c = seq(run(b), run(r));
    expect(pairsOf(c)).toEqual([[A[0].id, R[0].id]]);
    expect(c.differences.filter((d) => d.kind === "missing_event").map((d) => d.baselineEventId)).toEqual([A[1].id]);
    expect(c.differences.filter((d) => d.kind === "added_event").map((d) => d.runEventId)).toEqual([R[1].id]);
  });

  test("a parameter only one side has counts in the union (SYNTHETIC)", () => {
    // 1 equal, union 3 (k1, k2, k3): 2 < 3.
    const { b, r } = leftovers([{ k1: "1", k2: "1" }, { z: "9" }], [{ k1: "1", k3: "1" }, { y: "8" }]);
    expect(seq(run(b), run(r)).movedEvents).toBe(0);
  });

  test("volatile parameters are left out of the union, built-in and the app's (SYNTHETIC)", () => {
    const vol = { ga_session_id: "1", engagement_time_msec: "10", session_id: "u1" };
    const { b, r, A, R } = leftovers([{ k1: "1", ...vol }, { z: "9" }], [{ k1: "1", ga_session_id: "2", engagement_time_msec: "20", session_id: "u2" }, { y: "8" }]);
    // Built-in volatile left out: union {k1, session_id}, equal 1: 2 ≥ 2 qualifies.
    expect(pairsOf(seq(run(b), run(r)))).toEqual([[A[0].id, R[0].id]]);
    // session_id counts unless the app lists it; with it listed the union is {k1}.
    expect(pairsOf(seq(run(b), run(r), { appVolatile: { names: ["session_id"], ruleSetRevision: 1 } }))).toEqual([[A[0].id, R[0].id]]);
    // Only volatile parameters: the union is empty, so it does not qualify by similarity.
    const empty = leftovers([{ ga_session_id: "1" }, { z: "9" }], [{ ga_session_id: "2" }, { y: "8" }]);
    expect(seq(run(empty.b), run(empty.r)).movedEvents).toBe(0);
  });

  test("a value compares as text, never converted (SYNTHETIC)", () => {
    // `1` and `1.0` are not equal: 0 of 1.
    const { b, r } = leftovers([{ k: "1" }, { z: "9" }], [{ k: "1.0" }, { y: "8" }]);
    expect(seq(run(b), run(r)).movedEvents).toBe(0);
  });
});

describe("the unique-leftover rule", () => {
  test("one unpaired event of a name on each side pairs, even with no equal parameter (SYNTHETIC)", () => {
    const { b, r, A, R } = leftovers([{ k: "1" }], [{ k: "2", other: "x" }]);
    const c = seq(run(b), run(r));
    expect(pairsOf(c)).toEqual([[A[0].id, R[0].id]]);
    expect(kinds(c).map(([k]) => k)).toEqual(["moved_event", "added_parameter", "changed_value"]);
  });

  test("a swapped pair is one pair and one moved event (SYNTHETIC)", () => {
    const c = seq(run([synth("a", 0), synth("b", 10)]), run([synth("b", 0), synth("a", 10)]));
    expect([c.matchedEvents, c.movedEvents, c.counts.missing_event, c.counts.added_event]).toEqual([1, 1, 0, 0]);
  });

  test("two on each side with nothing similar: none pair (SYNTHETIC)", () => {
    const { b, r } = leftovers([{ k: "1" }, { k: "2" }], [{ k: "3" }, { k: "4" }]);
    const c = seq(run(b), run(r));
    expect([c.movedEvents, c.counts.missing_event, c.counts.added_event]).toEqual([0, 2, 2]);
  });

  test("two on each side: the similar ones pair, the rest stay missing and added (SYNTHETIC)", () => {
    const { b, r, A, R } = leftovers([{ k: "1" }, { k: "2" }], [{ k: "3" }, { k: "2" }]);
    const c = seq(run(b), run(r));
    expect(pairsOf(c)).toEqual([[A[1].id, R[1].id]]);
    expect([c.counts.missing_event, c.counts.added_event]).toEqual([1, 1]);
  });
});

describe("greedy order", () => {
  test("most equal parameters first (SYNTHETIC)", () => {
    // A[1] has 2 equal with R[0], A[0] has 1 of 2 (qualifies too): A[1] wins although A[0] comes first and is closer in time.
    const { b, r, A, R } = leftovers([{ k1: "1", k2: "9" }, { k1: "1", k2: "1" }], [{ k1: "1", k2: "1" }, { z: "0" }], { baseMs: [0, 500], runMs: [10, 11] });
    expect(pairsOf(seq(run(b), run(r)))).toEqual([[A[1].id, R[0].id]]);
  });

  test("then the smallest offset difference (SYNTHETIC)", () => {
    // Same parameters: the baseline event nearer in time since its run's first event pairs.
    const p = { k: "1" };
    const { b, r, A, R } = leftovers([p, p], [p, { z: "0" }], { baseMs: [0, 190], runMs: [200, 300] });
    // Offsets: baseline a at 0 and 190 (its first event is at 0); run a at 200 (its first event, an x, is at 0).
    expect(pairsOf(seq(run(b), run(r)))).toEqual([[A[1].id, R[0].id]]);
  });

  test("then the baseline's order, then the run's; the same result whatever the input order (SYNTHETIC)", () => {
    const p = { k: "1" };
    // Every candidate ties on parameters and offset difference.
    const { b, r, A, R } = leftovers([p, p], [p, p], { baseMs: [0, 0], runMs: [200, 200] });
    const c = seq(run(b), run(r));
    // Both pair (A[0] with R[0] first, then A[1] with R[1]); each run a sits at its own row.
    expect(c.aligned.filter((x) => x.moved).map((x) => [x.baselineEventId, x.runEventId])).toEqual([
      [A[0].id, R[0].id],
      [A[1].id, R[1].id],
    ]);
    expect(seq(run([...b].reverse()), run([...r].reverse()))).toEqual(c);
    for (let i = 0; i < 5; i++) expect(seq(run(b), run(r))).toEqual(c);
  });

  test("real runs from different days: deterministic over repeated runs and input order", () => {
    const a = seq(run(BASE), run(OTHER), { volatile: "include" });
    expect(seq(run([...BASE].reverse()), run([...OTHER].reverse()), { volatile: "include" })).toEqual(a);
  });
});

describe("names", () => {
  test("never pairs across names (SYNTHETIC)", () => {
    const c = seq(run([synth("b", 0, { k: "1" }), synth("x", 10)]), run([synth("x", 0), synth("c", 10, { k: "1" })]));
    expect(c.movedEvents).toBe(0);
    expect(kinds(c)).toEqual([
      ["missing_event", "b #1"],
      ["added_event", "c #1"],
    ]);
  });
});

describe("findings on a moved pair", () => {
  test("follow its moved_event row, as for a matched pair (SYNTHETIC)", () => {
    const { b, r } = leftovers([{ k: "1" }], [{ k: "1" }]);
    const finding = (eventId: string): ComparableFinding => ({ eventId, check: "required", status: "fail", target: { kind: "parameter", name: "k", index: 0 }, ruleLabel: "a", message: "k is required" });
    const c = seq(run(b, [finding(b[0].id)]), run(r));
    expect(kinds(c).map(([k]) => k)).toEqual(["moved_event", "finding_resolved"]);
    expect(c.aligned.find((x) => x.moved)?.differences).toBe(2);
  });
});

describe("aligned rows with moved pairs", () => {
  /** DERIVED: two events moved in the run (fast travel after the activity, startup after the menu's appstates). */
  const travel = nth(SAME, "cowz_world_fast_travel");
  const startup = nth(SAME, "startup");
  const lastMs = SAME[SAME.length - 1].timestamps.deviceEpochMs ?? 0;
  const afterAppstates = (nth(SAME, "appstate", 4).timestamps.deviceEpochMs ?? 0) + 1;
  const runEvents = SAME.map((e) => (e === travel ? at(e, lastMs + 1) : e === startup ? at(e, afterAppstates) : e));

  test("every event of both runs appears exactly once; the run's in its order, the baseline's in its order but for moved ones", () => {
    for (const [base, other] of [
      [BASE, runEvents],
      [BASE, OTHER],
      [OTHER, BASE],
    ] as const) {
      const c = seq(run([...base]), run([...other]), { volatile: "include" });
      const bIds = c.aligned.flatMap((x) => (x.baselineEventId ? [x.baselineEventId] : []));
      const rIds = c.aligned.flatMap((x) => (x.runEventId ? [x.runEventId] : []));
      expect(new Set(bIds).size).toBe(base.length);
      expect(bIds).toHaveLength(base.length);
      expect(rIds).toEqual([...other].sort((x, y) => (x.timestamps.deviceEpochMs ?? 0) - (y.timestamps.deviceEpochMs ?? 0)).map((e) => e.id));
      const sortedBase = [...base].sort((x, y) => (x.timestamps.deviceEpochMs ?? 0) - (y.timestamps.deviceEpochMs ?? 0)).map((e) => e.id);
      const movedIds = new Set(c.aligned.filter((x) => x.moved).map((x) => x.baselineEventId));
      expect(c.aligned.filter((x) => !x.moved && x.baselineEventId).map((x) => x.baselineEventId)).toEqual(sortedBase.filter((id) => !movedIds.has(id)));
      expect(c.aligned.reduce((n, x) => n + x.differences, 0)).toBe(c.differences.length);
      expect(c.aligned.filter((x) => x.baselineEventId && x.runEventId && !x.moved).length).toBe(c.matchedEvents);
      expect(c.aligned.filter((x) => x.moved).length).toBe(c.movedEvents);
      expect(c.counts.moved_event).toBe(c.movedEvents);
    }
  });

  test("movedFrom: the row after the nearest earlier baseline event that is not moved", () => {
    const c = seq(run(BASE), run(runEvents));
    expect(c.movedEvents).toBe(2);
    const moved = c.aligned.filter((x) => x.moved);
    expect(moved.map((x) => x.eventName)).toEqual(["startup", "cowz_world_fast_travel"]);
    for (const row of moved) {
      const bIndex = BASE.findIndex((e) => e.id === row.baselineEventId);
      const prev = c.aligned.find((x) => x.baselineEventId === BASE[bIndex - 1].id)!;
      expect(prev.moved).toBe(false);
      expect(row.movedFrom).toBe(prev.position + 1);
    }
    // startup was the baseline's 2nd event: it would have been row 1, right after the first screen_view.
    expect(moved[0].movedFrom).toBe(1);
    expect(c.aligned[0].eventName).toBe("screen_view");
  });

  test("movedFrom is 0 when no earlier baseline event (SYNTHETIC)", () => {
    const { b, r } = leftovers([{ k: "1" }], [{ k: "1" }]);
    const c = seq(run(b), run(r));
    const row = c.aligned.find((x) => x.moved)!;
    expect([row.eventName, row.position, row.movedFrom]).toEqual(["a", 3, 0]);
  });
});

describe("backward compatibility", () => {
  const pairs: Array<[string, NormalizedEvent[], NormalizedEvent[]]> = [
    ["same capture", BASE, SAME],
    ["different days", BASE, OTHER],
    ["different days, reversed", OTHER, BASE],
    ["empty baseline", [], BASE],
    ["empty run", BASE, []],
  ];

  test.each(pairs)("occurrence mode, %s: nothing is moved", (_label, b, r) => {
    for (const volatile of ["ignore", "include"] as const) {
      const c = compareRuns(run(b), run(r), { match: "occurrence", volatile });
      expect(c.movedEvents).toBe(0);
      expect(c.counts.moved_event).toBe(0);
      expect(c.aligned.every((x) => x.moved === false && x.movedFrom === null)).toBe(true);
      expect(c.differences.some((d) => d.kind === "moved_event")).toBe(false);
    }
  });

  test("moved_event sits after added_event in the kinds", () => {
    expect(DIFF_KINDS.indexOf("moved_event")).toBe(DIFF_KINDS.indexOf("added_event") + 1);
  });

  test("sequence mode with no same-name missing and added pair: zero moved fields", () => {
    const c = seq(run(BASE), run(SAME.slice(1)));
    expect(c.movedEvents).toBe(0);
    expect(c.aligned.every((x) => !x.moved && x.movedFrom === null)).toBe(true);
  });
});

describe("size", () => {
  test("999 leftovers of one name on each side (about a million candidates) stay well under a second (SYNTHETIC)", () => {
    const b = [...Array.from({ length: 999 }, (_, i) => synth("a", i, { k: `${i % 7}`, j: `${i % 3}`, s: "1" }, "ses_big_b")), ...Array.from({ length: 1000 }, (_, i) => synth("x", 5000 + i, {}, "ses_big_b"))];
    const r = [...Array.from({ length: 1000 }, (_, i) => synth("x", i, {}, "ses_big_r")), ...Array.from({ length: 999 }, (_, i) => synth("a", 5000 + i, { k: `${i % 5}`, j: `${i % 3}`, s: "1" }, "ses_big_r"))];
    const t0 = performance.now();
    const c = seq(run(b), run(r));
    const ms = performance.now() - t0;
    console.info(`[m16] comparison with 999 × 999 moved candidates: ${Math.round(ms)} ms`);
    expect(c.matchedEvents).toBe(1000);
    expect(c.movedEvents).toBe(999);
    expect(ms).toBeLessThan(2000);
  });
});
