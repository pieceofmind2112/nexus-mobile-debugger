/** Milestone 13: the comparison page's pure parts (versions, links, the aligned view) and the "Treat as volatile…" draft. */
import { describe, expect, test } from "vitest";
import { checkRuleSet, defaultRuleSet, type AlignedRow, type RunComparison, type RunDifference } from "@nexus-mobile/event-engine/protocol";
import { href } from "../src/app/route.ts";
import { ruleSummary, withVolatileParameter } from "../src/features/qa/model.ts";
import {
  alignedMarker,
  canTreatAsVolatile,
  differenceLinks,
  filterAligned,
  filterDifferences,
  keyText,
  matchNote,
  offsetText,
  versionBanner,
  versionText,
} from "../src/features/saved/model.ts";
import { PKG } from "./helpers.ts";

const diff = (over: Partial<RunDifference>): RunDifference => ({
  kind: "changed_value",
  key: "screen_view #1",
  eventName: "screen_view",
  occurrence: 1,
  baselineOccurrence: 1,
  runOccurrence: 1,
  position: 0,
  baselineEventId: "evt_b",
  runEventId: "evt_r",
  parameter: "build",
  before: "423",
  after: "425",
  volatile: false,
  versionLinked: false,
  ...over,
});

const v0 = { version: "2027.0.0", versionCode: "423" };
const v1 = { version: "2027.1.0", versionCode: "425" };
const comparison = (over: Partial<RunComparison> = {}): RunComparison => ({
  volatile: "ignore",
  match: "sequence",
  alignment: { method: "sequence" },
  baselineEvents: 1,
  runEvents: 1,
  matchedEvents: 1,
  movedEvents: 0,
  volatileSkipped: 0,
  versionLinked: 0,
  counts: { missing_event: 0, added_event: 0, moved_event: 0, missing_parameter: 0, added_parameter: 0, changed_value: 0, changed_type: 0, finding_added: 0, finding_resolved: 0 },
  differences: [],
  aligned: [],
  versions: { baseline: v0, run: v0, differ: false },
  volatileParameters: { builtIn: [], app: [], ruleSetRevision: null },
  ...over,
});

describe("app versions", () => {
  test("version text, with unknown parts", () => {
    expect(versionText(v1)).toBe("2027.1.0 (425)");
    expect(versionText({ version: "2027.1.0", versionCode: null })).toBe("2027.1.0");
    expect(versionText({ version: null, versionCode: "425" })).toBe("unknown (425)");
    expect(versionText({ version: null, versionCode: null })).toBe("unknown");
  });

  test("the banner only when the versions differ, with the version-linked count", () => {
    expect(versionBanner(comparison())).toBeNull();
    expect(versionBanner(comparison({ versions: { baseline: v0, run: v1, differ: true }, versionLinked: 3 }))).toEqual({
      title: "Different app versions: baseline 2027.0.0 (423), this run 2027.1.0 (425).",
      detail: "3 changes follow the version (a value going from the baseline's version to this run's); they are marked “version”.",
    });
    expect(versionBanner(comparison({ versions: { baseline: v0, run: v1, differ: true }, versionLinked: 0 }))?.detail).toBeNull();
    expect(versionBanner(comparison({ versions: { baseline: v0, run: v1, differ: true }, versionLinked: 1 }))?.detail).toMatch(/^1 change follows .* it is marked/);
  });

  test("hiding the changes that follow the version keeps the kind filter", () => {
    const c = comparison({ differences: [diff({ versionLinked: true }), diff({ parameter: "time" }), diff({ kind: "missing_event", parameter: null })] });
    expect(filterDifferences(c, new Set(), { hideVersionLinked: true }).map((d) => d.parameter)).toEqual(["time", null]);
    expect(filterDifferences(c, new Set(["changed_value"] as const), { hideVersionLinked: true }).map((d) => d.parameter)).toEqual(["time"]);
    expect(filterDifferences(c, new Set())).toHaveLength(3);
  });
});

describe("rows of the differences table", () => {
  test("the key names the baseline's occurrence when it differs", () => {
    expect(keyText(diff({ baselineOccurrence: 2, runOccurrence: 1 }))).toBe("screen_view #1 · baseline #2");
    expect(keyText(diff({}))).toBe("screen_view #1");
    expect(keyText(diff({ kind: "missing_event", baselineOccurrence: 5, runOccurrence: null, key: "screen_view #5" }))).toBe("screen_view #5");
  });

  test("a matched row links to both events, each in its own run's timeline", () => {
    expect(differenceLinks(diff({}), "ses_run", "ses_base")).toEqual([
      { side: "run", label: "Run", href: href.session("ses_run", "evt_r"), title: "Open in this run's timeline" },
      { side: "baseline", label: "Baseline", href: href.session("ses_base", "evt_b"), title: "Open in the baseline's timeline" },
    ]);
    expect(differenceLinks(diff({ runEventId: null }), "ses_run", "ses_base").map((l) => l.side)).toEqual(["baseline"]);
    expect(differenceLinks(diff({ baselineEventId: null }), "ses_run", "ses_base").map((l) => l.side)).toEqual(["run"]);
  });

  test("Treat as volatile… only on value or type changes of a parameter that is not volatile", () => {
    expect(canTreatAsVolatile(diff({}))).toBe(true);
    expect(canTreatAsVolatile(diff({ kind: "changed_type" }))).toBe(true);
    expect(canTreatAsVolatile(diff({ volatile: true }))).toBe(false);
    expect(canTreatAsVolatile(diff({ kind: "added_parameter" }))).toBe(false);
    expect(canTreatAsVolatile(diff({ kind: "missing_event", parameter: null }))).toBe(false);
  });

  test("the note says how events were paired, and when the size cap applied", () => {
    expect(matchNote({ match: "occurrence", alignment: { method: "occurrence" } })).toMatch(/occurrence order/);
    expect(matchNote({ match: "sequence", alignment: { method: "sequence" } })).toMatch(/like a text diff/);
    expect(matchNote({ match: "sequence", alignment: { method: "names_only" } })).toMatch(/by name only/);
  });
});

describe("the aligned view", () => {
  const row = (over: Partial<AlignedRow>): AlignedRow => ({
    position: 0,
    eventName: "a",
    baselineEventId: "b",
    runEventId: "r",
    baselineOccurrence: 1,
    runOccurrence: 1,
    baselineOffsetMs: 0,
    runOffsetMs: 0,
    differences: 0,
    moved: false,
    movedFrom: null,
    ...over,
  });

  test("markers", () => {
    expect(alignedMarker(row({})).text).toBe("=");
    expect(alignedMarker(row({ differences: 3 }))).toMatchObject({ text: "≠ 3", label: "3 differences" });
    expect(alignedMarker(row({ runEventId: null, differences: 1 }))).toMatchObject({ text: "−", label: "missing in this run" });
    expect(alignedMarker(row({ baselineEventId: null, differences: 1 }))).toMatchObject({ text: "+", label: "added in this run" });
  });

  test("only rows with differences", () => {
    const rows = [row({ position: 0 }), row({ position: 1, differences: 2 }), row({ position: 2, runEventId: null, differences: 1 })];
    expect(filterAligned(rows, true).map((r) => r.position)).toEqual([1, 2]);
    expect(filterAligned(rows, false)).toHaveLength(3);
  });

  test("offsets", () => {
    expect(offsetText(null)).toBe("");
    expect(offsetText(0)).toBe("+0.0 s");
    expect(offsetText(12_400)).toBe("+12.4 s");
    expect(offsetText(95_000)).toBe("+1 min 35 s");
  });
});

describe("Treat as volatile… on the Rules page", () => {
  test("adds the parameter to comparison.volatileParameters once; the result is a valid rule set", () => {
    const first = withVolatileParameter(defaultRuleSet(PKG), "session_id");
    expect(first.added).toBe(true);
    expect(first.ruleSet.comparison).toEqual({ volatileParameters: ["session_id"] });
    expect(checkRuleSet(first.ruleSet).ok).toBe(true);
    const second = withVolatileParameter(first.ruleSet, "time");
    expect(second.ruleSet.comparison?.volatileParameters).toEqual(["session_id", "time"]);
    expect(withVolatileParameter(second.ruleSet, "time")).toEqual({ ruleSet: second.ruleSet, added: false });
  });

  test("the rules summary lists the app's volatile parameters", () => {
    expect(ruleSummary(defaultRuleSet(PKG)).at(-1)).toMatch(/only the built-in volatile parameters/);
    expect(ruleSummary(withVolatileParameter(defaultRuleSet(PKG), "session_id").ruleSet).at(-1)).toMatch(/^Run comparison: session_id differs on every run/);
  });
});
