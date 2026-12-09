/**
 * Milestone 16: the Compare page's pure parts: the pair Inspector's parameter
 * table, keyboard selection in the Aligned view, "Compare with…" and the
 * reference wording. Events are real (the redacted S21 capture); events a
 * test changes are labelled DERIVED.
 */
import { describe, expect, test } from "vitest";
import { compareRuns, type AlignedRow, type NormalizedEvent, type RunComparison, type SavedRunWithSession } from "@nexus-mobile/event-engine/protocol";
import { href } from "../src/app/route.ts";
import { alignedMarker, compareTargets, countsText, differenceLinks, keyText, referenceWording, versionBanner } from "../src/features/saved/model.ts";
import { alignedKey, filterPairRows, pairFindings, pairLayout, pairParameterRows, pairText, rowOfDifference, type AlignedSelection } from "../src/features/saved/pair.ts";
import { realEvents } from "./helpers.ts";

const EVENTS = realEvents("ses_b", "evt_b");
const nth = (name: string, n = 1) => EVENTS.filter((e) => e.eventName === name)[n - 1];
const v0 = { version: "2027.0.0", versionCode: "423" };
const v1 = { version: "2027.1.0", versionCode: "425" };
const meta = (over: Partial<Pick<RunComparison, "versions" | "volatileParameters">> = {}): Pick<RunComparison, "versions" | "volatileParameters"> => ({
  versions: { baseline: v0, run: v0, differ: false },
  volatileParameters: { builtIn: [], app: [], ruleSetRevision: null },
  ...over,
});
/** DERIVED: an event with parameters changed, added (at the end) or removed. */
function derive(e: NormalizedEvent, changes: Record<string, string | null>, types: Record<string, NormalizedEvent["parameters"][number]["type"]> = {}): NormalizedEvent {
  const params = e.parameters
    .filter((p) => changes[p.name] !== null)
    .map((p) => ({ ...p, rawValue: changes[p.name] ?? p.rawValue, type: types[p.name] ?? p.type }));
  for (const [name, v] of Object.entries(changes)) if (v !== null && !e.parameters.some((p) => p.name === name)) params.push({ name, rawValue: v, type: "unknown", typeSource: "log_text" });
  return { ...e, id: `${e.id}_derived`, parameters: params };
}

describe("the pair Inspector's parameter table", () => {
  const travel1 = nth("cowz_world_fast_travel", 1);
  const travel2 = nth("cowz_world_fast_travel", 2);

  test("one row per name in either event; only the changed value is highlighted (real: two fast travels)", () => {
    const rows = pairParameterRows(travel1, travel2, meta());
    expect(rows.map((r) => r.name)).toEqual(travel1.parameters.map((p) => p.name));
    const changed = rows.filter((r) => r.kind !== "same");
    expect(changed.map((r) => [r.name, r.baseline?.rawValue, r.run?.rawValue, r.kind, r.tone])).toEqual([["location", "Race Track", "Corn Mayze", "changed_value", "warn"]]);
    // ga_screen_id is the same on both (one screen): built-in volatile, still listed and marked.
    expect(rows.find((r) => r.name === "ga_screen_id")).toMatchObject({ kind: "same", volatile: true, tone: null });
  });

  test("missing and added parameters: — on the side that has none; the run's others after the baseline's (DERIVED)", () => {
    const run = derive(travel1, { location: null, speed: "fast" });
    const rows = pairParameterRows(travel1, run, meta());
    expect(rows[rows.length - 1]).toMatchObject({ name: "speed", baseline: null, run: { rawValue: "fast", type: "unknown" }, kind: "added_parameter", tone: "info" });
    expect(rows.find((r) => r.name === "location")).toMatchObject({ baseline: { rawValue: "Race Track" }, run: null, kind: "missing_parameter", tone: "error" });
  });

  test("a type change shows both types; value compared as text, never converted (DERIVED)", () => {
    const base = derive(travel1, { event_count: "1" }, { event_count: "integer" });
    const typeOnly = pairParameterRows(base, derive(travel1, { event_count: "1" }, { event_count: "number" }), meta()).find((r) => r.name === "event_count")!;
    expect(typeOnly).toMatchObject({ kind: "changed_type", typeDiffers: true, valueDiffers: false, tone: "warn" });
    const both = pairParameterRows(base, derive(travel1, { event_count: "1.0" }, { event_count: "number" }), meta()).find((r) => r.name === "event_count")!;
    expect(both).toMatchObject({ kind: "changed_value", typeDiffers: true, valueDiffers: true });
  });

  test("volatile rows stay and are marked, by the built-in list and the app's own (DERIVED)", () => {
    const base = derive(travel1, { session_id: "a" });
    const run = derive(travel1, { session_id: "b" });
    expect(pairParameterRows(base, run, meta()).find((r) => r.name === "session_id")).toMatchObject({ kind: "changed_value", volatile: false });
    const listed = pairParameterRows(base, run, meta({ volatileParameters: { builtIn: [], app: ["session_id"], ruleSetRevision: 3 } }));
    expect(listed.find((r) => r.name === "session_id")).toMatchObject({ kind: "changed_value", volatile: true });
  });

  test("version-linked: a value from the reference's version to the run's, as the comparison marks it (DERIVED)", () => {
    const base = derive(travel1, { build: "423", other: "423" });
    const run = derive(travel1, { build: "425", other: "424" });
    const differ = meta({ versions: { baseline: v0, run: v1, differ: true } });
    const rows = pairParameterRows(base, run, differ);
    expect(rows.find((r) => r.name === "build")?.versionLinked).toBe(true);
    expect(rows.find((r) => r.name === "other")?.versionLinked).toBe(false);
    expect(pairParameterRows(base, run, meta()).find((r) => r.name === "build")?.versionLinked).toBe(false);
    // The same rule as the comparison's own marking.
    const c = compareRuns({ events: [base], findings: [], app: v0 }, { events: [run], findings: [], app: v1 }, { match: "sequence" });
    expect(c.differences.filter((d) => d.versionLinked).map((d) => d.parameter)).toEqual(["build"]);
  });

  test("Only differing parameters", () => {
    const rows = pairParameterRows(travel1, travel2, meta());
    expect(filterPairRows(rows, true).map((r) => r.name)).toEqual(["location"]);
    expect(filterPairRows(rows, false)).toHaveLength(rows.length);
  });

  test("the pair's finding rows, from the comparison", () => {
    const c = compareRuns(
      { events: [travel1], findings: [{ eventId: travel1.id, check: "required", status: "fail", target: { kind: "event" }, ruleLabel: "r", message: "m" }] },
      { events: [travel2], findings: [] },
    );
    const row = c.aligned[0];
    expect(pairFindings(c, row).map((d) => d.kind)).toEqual(["finding_resolved"]);
    expect(pairFindings(c, { baselineEventId: "x", runEventId: "y" })).toEqual([]);
  });
});

describe("the pair Inspector's header and layout", () => {
  const row = (over: Partial<AlignedRow>): AlignedRow => ({
    position: 4,
    eventName: "watch_progress",
    baselineEventId: "b",
    runEventId: "r",
    baselineOccurrence: 2,
    runOccurrence: 3,
    baselineOffsetMs: 0,
    runOffsetMs: 0,
    differences: 1,
    moved: false,
    movedFrom: null,
    ...over,
  });

  test("pair text: matched, moved, missing, added; reference wording", () => {
    expect(pairText(row({}))).toBe("baseline #2 → run #3");
    expect(pairText(row({}), "reference")).toBe("reference #2 → run #3");
    expect(pairText(row({ moved: true, movedFrom: 6 }))).toBe("baseline #2 → run #3 · moved from row 7");
    expect(pairText(row({ moved: true, movedFrom: 10 }), "baseline", 10)).toBe("baseline #2 → run #3 · moved from the end");
    expect(pairText(row({ runEventId: null, runOccurrence: null }))).toBe("baseline #2 · not in this run");
    expect(pairText(row({ baselineEventId: null, baselineOccurrence: null }), "reference")).toBe("run #3 · not in the reference");
  });

  test("the moved marker", () => {
    expect(alignedMarker(row({ moved: true, movedFrom: 6, differences: 1 }))).toEqual({ text: "↕", tone: "info", label: "moved, no other differences, moved from row 7" });
    expect(alignedMarker(row({ moved: true, movedFrom: 0, differences: 3 }))).toMatchObject({ text: "↕ ≠ 2", tone: "warn" });
  });

  test("side by side only when each Inspector gets 400 px", () => {
    expect(pairLayout(816)).toBe("side");
    expect(pairLayout(815)).toBe("switch");
    expect(pairLayout(440)).toBe("switch");
  });

  test("Inspect pair finds the aligned row (sequence: its position; occurrence: its events)", () => {
    const events = realEvents("ses_r", "evt_r");
    const seq = compareRuns({ events: EVENTS, findings: [] }, { events: events.filter((e) => e !== events[5]), findings: [] }, { volatile: "include" });
    for (const d of seq.differences) expect(rowOfDifference(seq, d)).toBe(d.position);
    const occ = compareRuns({ events: EVENTS, findings: [] }, { events: events.filter((e) => e !== events[5]), findings: [] }, { volatile: "include", match: "occurrence" });
    for (const d of occ.differences) {
      const at = rowOfDifference(occ, d)!;
      expect([occ.aligned[at].baselineEventId, occ.aligned[at].runEventId]).toEqual([d.baselineEventId, d.runEventId]);
    }
  });
});

describe("keyboard selection in the Aligned view", () => {
  const closed = (active: number | null): AlignedSelection => ({ active, open: false });
  const shown = [0, 2, 3, 7];

  test("↑ ↓ move among the rows shown; Home and End; from nothing, the first row", () => {
    expect(alignedKey(closed(null), "ArrowDown", shown)).toEqual(closed(0));
    expect(alignedKey(closed(null), "ArrowUp", shown)).toEqual(closed(0));
    expect(alignedKey(closed(0), "ArrowDown", shown)).toEqual(closed(2));
    expect(alignedKey(closed(7), "ArrowDown", shown)).toEqual(closed(7));
    expect(alignedKey(closed(2), "ArrowUp", shown)).toEqual(closed(0));
    expect(alignedKey(closed(3), "Home", shown)).toEqual(closed(0));
    expect(alignedKey(closed(0), "End", shown)).toEqual(closed(7));
  });

  test("a row the filter hides steps to its nearest shown neighbour", () => {
    expect(alignedKey(closed(5), "ArrowDown", shown)).toEqual(closed(7));
    expect(alignedKey(closed(5), "ArrowUp", shown)).toEqual(closed(3));
    expect(alignedKey(closed(9), "ArrowDown", shown)).toEqual(closed(7));
    expect(alignedKey(closed(1), "ArrowUp", shown)).toEqual(closed(0));
  });

  test("Enter opens the pair Inspector; ↑ ↓ keep it open on the new row; Escape closes it", () => {
    expect(alignedKey(closed(null), "Enter", shown)).toEqual(closed(null));
    const open = alignedKey(closed(2), "Enter", shown)!;
    expect(open).toEqual({ active: 2, open: true });
    expect(alignedKey(open, "ArrowDown", shown)).toEqual({ active: 3, open: true });
    expect(alignedKey(open, "Escape", shown)).toEqual({ active: 2, open: false });
    // Escape with nothing open is not the list's key.
    expect(alignedKey(closed(2), "Escape", shown)).toBeNull();
    expect(alignedKey(open, "a", shown)).toBeNull();
    expect(alignedKey(closed(null), "ArrowDown", [])).toEqual(closed(null));
  });
});

describe("Compare with…", () => {
  const run = (id: string, savedAt: string, isBaseline = false) => ({ id, savedAt, isBaseline }) as SavedRunWithSession;

  test("the app's other runs: the baseline first, then newest saved first", () => {
    const runs = [run("r1", "2026-12-01T10:00:00Z"), run("r2", "2026-12-03T10:00:00Z"), run("base", "2026-11-01T10:00:00Z", true), run("r3", "2026-12-02T10:00:00Z")];
    expect(compareTargets(runs[0], runs).map((r) => r.id)).toEqual(["base", "r2", "r3"]);
    expect(compareTargets(runs[2], runs).map((r) => r.id)).toEqual(["r2", "r3", "r1"]);
  });

  test("ties on the saved time are broken by id, so the order is fixed", () => {
    const runs = [run("b", "2026-12-01T10:00:00Z"), run("a", "2026-12-01T10:00:00Z"), run("me", "2026-12-02T10:00:00Z")];
    expect(compareTargets(runs[2], runs).map((r) => r.id)).toEqual(["a", "b"]);
    expect(compareTargets(runs[2], [...runs].reverse()).map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("reference wording and Swap", () => {
  const runA = { id: "run_a", name: "Run A", isBaseline: false };
  const runB = { id: "run_b", name: "Run B", isBaseline: false };
  const base = { id: "run_base", name: "S21 baseline", isBaseline: true };

  test("the app's baseline: the page reads as before", () => {
    expect(referenceWording({ run: runB, baseline: base })).toEqual({ word: "baseline", title: "Run B vs baseline", swapHref: href.compare("run_base", "run_b") });
  });

  test("any other run: the reference", () => {
    expect(referenceWording({ run: runB, baseline: runA })).toEqual({ word: "reference", title: "“Run B” vs “Run A”", swapHref: href.compare("run_a", "run_b") });
  });

  test("Reference replaces Baseline in the banner, the links and the Event cell", () => {
    expect(versionBanner({ versions: { baseline: v0, run: v1, differ: true }, versionLinked: 2 }, "reference")).toEqual({
      title: "Different app versions: reference 2027.0.0 (423), this run 2027.1.0 (425).",
      detail: "2 changes follow the version (a value going from the reference's version to this run's); they are marked “version”.",
    });
    expect(differenceLinks({ baselineEventId: "b", runEventId: "r" }, "ses_r", "ses_b", "reference").map((l) => [l.label, l.title])).toEqual([
      ["Run", "Open in this run's timeline"],
      ["Reference", "Open in the reference's timeline"],
    ]);
    expect(keyText({ key: "a #1", baselineOccurrence: 2, runOccurrence: 1 }, "reference")).toBe("a #1 · reference #2");
  });

  test("moved events in the counts line", () => {
    const c = compareRuns({ events: [], findings: [] }, { events: [], findings: [] });
    expect(countsText({ ...c, counts: { ...c.counts, moved_event: 1, changed_value: 2 } })).toBe("1 × moved event · 2 × changed value");
  });
});
