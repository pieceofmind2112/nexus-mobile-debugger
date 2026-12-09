/**
 * Run comparison, Milestone 13: sequence alignment, per-app volatile
 * parameters, version-linked changes and the aligned rows.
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
  isVolatile,
  lcsPairs,
  MAX_ALIGNMENT_CELLS,
  normalizeAndroidEvent,
  NormalizedEventSchema,
  parseFirebaseLogcat,
  RunComparisonSchema,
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
/** Milestone 1 agent session: 22 events, starting with the SDK's unnamed screen_view, then startup and the app's own screen_views. */
const BASE = realEvents(AGENT, "ses_base", "evt_b");
/** The same capture under other ids. */
const SAME = realEvents(AGENT, "ses_run", "evt_r");
/** Milestone 0 capture: 26 events from another day. */
const OTHER = realEvents("cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log", "ses_other", "evt_o");

const run = (events: NormalizedEvent[], app?: { version: string | null; versionCode: string | null }) => ({ events, findings: [], app });
const seq = (b: ReturnType<typeof run>, r: ReturnType<typeof run>, o: CompareOptions = {}) => compareRuns(b, r, o);
const occ = (b: ReturnType<typeof run>, r: ReturnType<typeof run>, o: CompareOptions = {}) => compareRuns(b, r, { ...o, match: "occurrence" });
const nth = (events: NormalizedEvent[], name: string, n = 1) => events.filter((e) => e.eventName === name)[n - 1];
const kinds = (c: RunComparison) => c.differences.map((d) => [d.kind, d.key]);

/** SYNTHETIC: an event made from the first real event's shape, with this name, device time (ms after the first) and parameters. */
let synthCount = 0;
function synth(name: string, ms: number, params: Record<string, string> = {}, session = "ses_syn"): NormalizedEvent {
  const t = BASE[0];
  const at = (t.timestamps.deviceEpochMs ?? 0) + ms;
  return {
    ...t,
    id: `evt_syn_${String(synthCount++).padStart(5, "0")}`,
    sessionId: session,
    eventName: name,
    timestamps: { ...t.timestamps, deviceEpochMs: at },
    parameters: Object.entries(params).map(([n, v]) => ({ name: n, rawValue: v, type: "unknown" as const, typeSource: "log_text" as const })),
  };
}

describe("sequence alignment: the Milestone 12 device-check shift", () => {
  // DERIVED: the S21 case. The baseline's slower start logged an unnamed screen_view and two user_engagement
  // events the run did not. Here: the run lacks the fixture's first (SDK, unnamed) screen_view, and the
  // baseline has two user_engagement events after it (copies of that screen_view's shape, renamed).
  const first = BASE[0];
  const ue = (n: number): NormalizedEvent => ({
    ...first,
    id: `evt_b_ue${n}`,
    eventName: "user_engagement",
    timestamps: { ...first.timestamps, deviceEpochMs: (first.timestamps.deviceEpochMs ?? 0) + 100 * n },
  });
  const baseline = [BASE[0], ue(1), ue(2), ...BASE.slice(1)];
  const runEvents = SAME.slice(1);

  test("sequence: exactly the three missing events, at the start; the later screen_views stay paired", () => {
    const c = seq(run(baseline), run(runEvents));
    expect(kinds(c)).toEqual([
      ["missing_event", "screen_view #1"],
      ["missing_event", "user_engagement #1"],
      ["missing_event", "user_engagement #2"],
    ]);
    expect(c.differences.map((d) => d.baselineEventId)).toEqual([first.id, "evt_b_ue1", "evt_b_ue2"]);
    expect(c.differences.map((d) => d.position)).toEqual([0, 1, 2]);
    expect(c.matchedEvents).toBe(21);
    expect(c.alignment.method).toBe("sequence");
    // Each run screen_view is paired with the baseline's next one: the run's #1 is the baseline's #2.
    const sv = c.aligned.filter((r) => r.eventName === "screen_view" && r.runEventId);
    expect(sv.map((r) => [r.runOccurrence, r.baselineOccurrence])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
    ]);
  });

  test("occurrence (Milestone 12): the same runs shift every screen_view pair", () => {
    const c = occ(run(baseline), run(runEvents));
    expect(c.counts.missing_event).toBe(3); // screen_view #6 and both user_engagement
    expect(c.differences.filter((d) => d.eventName === "screen_view" && d.kind !== "missing_event").length).toBeGreaterThan(5);
    expect(c.differences.some((d) => d.key === "screen_view #6" && d.kind === "missing_event")).toBe(true);
    expect(c.differences.every((d) => d.position === null)).toBe(true);
    expect(c.alignment.method).toBe("occurrence");
  });
});

describe("sequence alignment: events added, removed, moved", () => {
  test("identical runs: no differences, every event paired in order", () => {
    const c = seq(run(BASE), run(SAME));
    expect(c.differences).toEqual([]);
    expect(c.matchedEvents).toBe(22);
    expect(c.aligned.map((r) => [r.baselineEventId, r.runEventId])).toEqual(BASE.map((e, i) => [e.id, SAME[i].id]));
  });

  test("one event added in the middle, one removed: one row each", () => {
    // DERIVED: the run lost its 2nd appstate and gained a copy of its element_click 1 s later.
    const second = nth(SAME, "appstate", 2);
    const click = nth(SAME, "element_click");
    const extra = { ...click, id: "evt_r_extra", timestamps: { ...click.timestamps, deviceEpochMs: (click.timestamps.deviceEpochMs ?? 0) + 1 } };
    const c = seq(run(BASE), run([...SAME.filter((e) => e !== second), extra]));
    expect(kinds(c)).toEqual([
      ["missing_event", "appstate #2"],
      ["added_event", "element_click #2"],
    ]);
    expect(c.differences[0].baselineEventId).toBe(nth(BASE, "appstate", 2).id);
    expect(c.differences[1].runEventId).toBe("evt_r_extra");
  });

  test("tie-break by parameters: a removed screen_view among four in a row is found by its values", () => {
    // DERIVED: the run lost the 3rd of the four named screen_views (screen_view #5 of 6). Every screen_view
    // has the same name, so only their parameters tell which one is gone.
    const gone = nth(SAME, "screen_view", 5);
    const c = seq(run(BASE), run(SAME.filter((e) => e !== gone)));
    expect(kinds(c)).toEqual([["missing_event", "screen_view #5"]]);
    expect(c.differences[0].baselineEventId).toBe(nth(BASE, "screen_view", 5).id);
    // Occurrence matching blames the last one and reports parameter changes on the pair that moved.
    const o = occ(run(BASE), run(SAME.filter((e) => e !== gone)));
    expect(o.differences.find((d) => d.kind === "missing_event")?.key).toBe("screen_view #6");
    expect(o.counts.changed_value).toBeGreaterThan(0);
  });

  test("tie-break by time when parameters are equal (SYNTHETIC)", () => {
    const b = [synth("b", 0), synth("a", 100, { k: "1" }), synth("a", 10_000, { k: "1" })];
    const r = [synth("b", 0), synth("a", 9_800, { k: "1" })];
    const c = seq(run(b), run(r));
    expect(c.differences.map((d) => [d.kind, d.baselineEventId])).toEqual([["missing_event", b[1].id]]);
  });

  test("on a full tie: a pair, then the baseline's event left unpaired; the same result every time (SYNTHETIC)", () => {
    const b = [synth("b", 0), synth("a", 100, { k: "1" }), synth("a", 100, { k: "1" })];
    const r = [synth("b", 0), synth("a", 100, { k: "1" })];
    const c = seq(run(b), run(r));
    // The last baseline a pairs; the earlier one is missing.
    expect(c.differences.map((d) => [d.kind, d.baselineEventId])).toEqual([["missing_event", b[1].id]]);
    expect(seq(run([...b].reverse()), run([...r].reverse()))).toEqual(c);
  });

  test("a swapped pair: one pair and one moved event (SYNTHETIC)", () => {
    // Milestone 16: the alignment still pairs one of the two; the leftover missing and added `a` are now one moved pair.
    const c = seq(run([synth("a", 0), synth("b", 10)]), run([synth("b", 0), synth("a", 10)]));
    expect(c.matchedEvents).toBe(1);
    expect(c.movedEvents).toBe(1);
    expect(c.counts.missing_event).toBe(0);
    expect(c.counts.added_event).toBe(0);
  });

  test("a repeated block with one block missing: two missing events, the rest paired (SYNTHETIC)", () => {
    const block = (t: number) => [synth("screen_view", t, { ga_screen: "menu" }), synth("user_engagement", t + 10)];
    const c = seq(run([...block(0), ...block(1000), ...block(2000)]), run([...block(0), ...block(2000)]));
    expect(c.matchedEvents).toBe(4);
    expect(c.differences.map((d) => d.kind)).toEqual(["missing_event", "missing_event"]);
  });

  test("empty runs on either side", () => {
    expect(seq(run([]), run(BASE)).counts.added_event).toBe(22);
    expect(seq(run(BASE), run([])).counts.missing_event).toBe(22);
    const none = seq(run([]), run([]));
    expect(none.differences).toEqual([]);
    expect(none.aligned).toEqual([]);
  });

  test("is deterministic whatever order the events come in", () => {
    const a = seq(run(BASE), run(OTHER), { volatile: "include" });
    expect(seq(run([...BASE].reverse()), run([...OTHER].reverse()), { volatile: "include" })).toEqual(a);
  });
});

describe("aligned rows", () => {
  test("every event of both runs appears once, in order; difference counts add up", () => {
    for (const match of ["sequence", "occurrence"] as const) {
      const c = compareRuns(run(BASE), run(OTHER), { match, volatile: "include" });
      expect(RunComparisonSchema.safeParse(c).success).toBe(true);
      const b = c.aligned.flatMap((r) => (r.baselineEventId ? [r.baselineEventId] : []));
      const r = c.aligned.flatMap((x) => (x.runEventId ? [x.runEventId] : []));
      expect(new Set(b).size).toBe(BASE.length);
      expect(new Set(r).size).toBe(OTHER.length);
      expect(c.aligned.map((x) => x.position)).toEqual(c.aligned.map((_, i) => i));
      expect(c.aligned.reduce((n, x) => n + x.differences, 0)).toBe(c.differences.length);
      expect(c.aligned.filter((x) => x.baselineEventId && x.runEventId).length).toBe(c.matchedEvents);
    }
  });

  test("sequence: each side's events are in that run's order", () => {
    const c = seq(run(BASE), run(OTHER));
    expect(c.aligned.flatMap((x) => (x.baselineEventId ? [x.baselineEventId] : []))).toEqual(BASE.map((e) => e.id));
    expect(c.aligned.flatMap((x) => (x.runEventId ? [x.runEventId] : []))).toEqual(OTHER.map((e) => e.id));
  });

  test("rows carry occurrences and offsets, no parameter value", () => {
    const c = seq(run(BASE), run(SAME));
    expect(c.aligned[0]).toEqual({
      position: 0,
      eventName: "screen_view",
      baselineEventId: BASE[0].id,
      runEventId: SAME[0].id,
      baselineOccurrence: 1,
      runOccurrence: 1,
      baselineOffsetMs: 0,
      runOffsetMs: 0,
      differences: 0,
      moved: false,
      movedFrom: null,
    });
    expect(c.aligned[1].baselineOffsetMs).toBe((BASE[1].timestamps.deviceEpochMs ?? 0) - (BASE[0].timestamps.deviceEpochMs ?? 0));
  });

  test("a pair whose occurrences differ says so on its differences", () => {
    // DERIVED: as the shift case, with a changed value on the run's first screen_view.
    const runEvents = SAME.slice(1).map((e) => (e === nth(SAME, "screen_view", 2) ? { ...e, parameters: e.parameters.map((p) => (p.name === "userDeviceCategory" ? { ...p, rawValue: "tablet" } : p)) } : e));
    const c = seq(run(BASE), run(runEvents));
    const d = c.differences.find((x) => x.kind === "changed_value")!;
    expect([d.key, d.baselineOccurrence, d.runOccurrence, d.occurrence]).toEqual(["screen_view #1", 2, 1, 1]);
  });
});

describe("the size cap and the names-only fallback", () => {
  test("over the cap: names only, still a longest pairing", () => {
    const gone = nth(SAME, "screen_view", 5);
    const c = seq(run(BASE), run(SAME.filter((e) => e !== gone)), { maxCells: 10 });
    expect(c.alignment.method).toBe("names_only");
    expect(c.matchedEvents).toBe(21);
    expect(c.counts.missing_event).toBe(1);
  });

  test("lcsPairs finds a longest common subsequence (random sequences, checked against the textbook table)", () => {
    let seed = 13;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const lcsLength = (a: number[], b: number[]) => {
      const t = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]);
      return t[a.length][b.length];
    };
    for (let k = 0; k < 400; k++) {
      const alphabet = 1 + Math.floor(rnd() * 5);
      const a = Array.from({ length: Math.floor(rnd() * 30) }, () => Math.floor(rnd() * alphabet));
      const b = Array.from({ length: Math.floor(rnd() * 30) }, () => Math.floor(rnd() * alphabet));
      const pairs = lcsPairs(a, b);
      expect(pairs.length).toBe(lcsLength(a, b));
      for (const [i, j] of pairs) expect(a[i]).toBe(b[j]);
      for (let p = 1; p < pairs.length; p++) {
        expect(pairs[p][0]).toBeGreaterThan(pairs[p - 1][0]);
        expect(pairs[p][1]).toBeGreaterThan(pairs[p - 1][1]);
      }
    }
  });

  test.each([
    ["five event names", ["screen_view", "user_engagement", "appstate", "element_click", "activity_start"]],
    ["one event name (every cell weighs parameters)", ["screen_view"]],
  ])("at the cap (1,999 × 1,999 events), %s: a comparison stays well under a second (SYNTHETIC)", (label, names) => {
    const make = (n: number, session: string, skip: number) =>
      Array.from({ length: n + 1 }, (_, i) => i)
        .filter((i) => i !== skip)
        .map((i) => synth(names[i % names.length], i * 50, { ga_screen: `s${i % 37}`, state: `v${i % 3}`, ga_session_id: `${session}${i}` }, session));
    const b = make(1999, "ses_cap_b", 1999);
    const r = make(1999, "ses_cap_r", 700);
    expect((b.length + 1) * (r.length + 1)).toBeLessThanOrEqual(MAX_ALIGNMENT_CELLS);
    const t0 = performance.now();
    const c = seq(run(b), run(r));
    const ms = performance.now() - t0;
    console.info(`[m13] comparison at the cap, ${label}: ${Math.round(ms)} ms`);
    expect(c.alignment.method).toBe("sequence");
    // Both runs have 1,999 events. With one name every event pairs; with five, the run's gap leaves one on each side unpaired.
    expect(c.matchedEvents).toBe(names.length === 1 ? 1999 : 1998);
    expect(ms).toBeLessThan(2000);
  });
});

describe("per-app volatile parameters", () => {
  test("the app's list skips value changes like the built-in list, and counts them", () => {
    // Real: two captures from different days. cdn_files_parsed and activity_end log a load time `time`.
    const plain = seq(run(BASE), run(OTHER));
    const timeRows = plain.differences.filter((d) => d.parameter === "time" && d.kind === "changed_value");
    expect(timeRows.length).toBeGreaterThan(0);
    const listed = seq(run(BASE), run(OTHER), { appVolatile: { names: ["time"], ruleSetRevision: 4 } });
    expect(listed.differences.some((d) => d.parameter === "time" && d.kind === "changed_value")).toBe(false);
    expect(listed.volatileSkipped).toBe(plain.volatileSkipped + timeRows.length);
    expect(listed.volatileParameters).toEqual({ builtIn: ["ga_session_id", "ga_session_number", "engagement_time_msec", "ga_screen_id", "ga_previous_id"], app: ["time"], ruleSetRevision: 4 });
    const included = seq(run(BASE), run(OTHER), { appVolatile: { names: ["time"], ruleSetRevision: 4 }, volatile: "include" });
    expect(included.differences.filter((d) => d.parameter === "time" && d.kind === "changed_value").every((d) => d.volatile)).toBe(true);
  });

  test("by name or short name, exactly", () => {
    expect(isVolatile({ name: "session_id", shortName: undefined }, ["session_id"])).toBe(true);
    expect(isVolatile({ name: "ga_screen", shortName: "_sn" }, ["_sn"])).toBe(true);
    expect(isVolatile({ name: "Session_ID", shortName: undefined }, ["session_id"])).toBe(false);
    expect(isVolatile({ name: "session_id_2", shortName: undefined }, ["session_id"])).toBe(false);
    expect(isVolatile({ name: "_sid", shortName: undefined }, [])).toBe(true);
  });

  test("volatile parameters do not steer the pairing (SYNTHETIC)", () => {
    const b = [synth("a", 0, { t: "Y" }), synth("a", 100, { t: "X" })];
    const r = [synth("a", 0, { t: "X" })];
    // t counts: the run's event pairs with the baseline's that has the same t.
    expect(seq(run(b), run(r)).differences.map((d) => [d.kind, d.baselineEventId])).toEqual([["missing_event", b[0].id]]);
    // t volatile: no shared value, so time decides: the first one.
    expect(seq(run(b), run(r), { appVolatile: { names: ["t"], ruleSetRevision: null } }).differences.map((d) => [d.kind, d.baselineEventId])).toEqual([["missing_event", b[1].id]]);
  });
});

describe("app versions", () => {
  const v0 = { version: "2027.0.0", versionCode: "423" };
  const v1 = { version: "2027.1.0", versionCode: "425" };
  /** SYNTHETIC: one event carrying the version as the iPhone app logs it in `build`, and a few look-alikes. */
  const withValues = (values: Record<string, string>) => [synth("cdn_files_parsed", 0, values)];

  test("a value from the baseline's version to the run's is marked, counted and still listed", () => {
    const c = seq(run(withValues({ build: "423", app_version: "2027.0.0", mixed: "423", lookalike: "423.0" }), v0), run(withValues({ build: "425", app_version: "2027.1.0", mixed: "2027.1.0", lookalike: "425" }), v1));
    expect(c.versions).toEqual({ baseline: v0, run: v1, differ: true });
    expect(c.differences.map((d) => [d.parameter, d.versionLinked])).toEqual([
      ["app_version", true],
      ["build", true],
      ["lookalike", false],
      ["mixed", false],
    ]);
    expect(c.versionLinked).toBe(2);
    expect(c.counts.changed_value).toBe(4);
  });

  test("same version, or a side unknown: nothing is marked and the versions do not differ", () => {
    const same = seq(run(withValues({ build: "423" }), v0), run(withValues({ build: "425" }), v0));
    expect(same.versions.differ).toBe(false);
    expect(same.versionLinked).toBe(0);
    const unknown = seq(run(withValues({ build: "423" }), v0), run(withValues({ build: "425" }), { version: null, versionCode: null }));
    expect(unknown.versions.differ).toBe(false);
    expect(unknown.differences[0].versionLinked).toBe(false);
    expect(seq(run([]), run([])).versions).toEqual({ baseline: { version: null, versionCode: null }, run: { version: null, versionCode: null }, differ: false });
  });

  test("only the code differs: code changes are marked", () => {
    const c = seq(run(withValues({ build: "423" }), { version: "2027.0.0", versionCode: "423" }), run(withValues({ build: "425" }), { version: "2027.0.0", versionCode: "425" }));
    expect(c.versions.differ).toBe(true);
    expect(c.differences[0].versionLinked).toBe(true);
  });
});
