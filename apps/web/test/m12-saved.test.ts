/** Milestone 12: saved events and runs, the pure parts of the pages. */
import { describe, expect, test } from "vitest";
import { DEFAULT_RETENTION, type RetentionCandidate, type RetentionPreview, type RunComparison, type SavedRunWithSession } from "@nexus-mobile/event-engine/protocol";
import { href, navSection, parseRoute } from "../src/app/route.ts";
import { compareBlocked, countsText, filterDifferences, runsByApp, savedFromError, savedInSummary, savedText } from "../src/features/saved/model.ts";
import { previewSummary } from "../src/features/settings/model.ts";
import { PKG } from "./helpers.ts";

describe("routes", () => {
  test("saved events, saved runs and a comparison", () => {
    expect(parseRoute(href.saved())).toEqual({ page: "saved", eventId: null });
    expect(parseRoute(href.saved("evt_a"))).toEqual({ page: "saved", eventId: "evt_a" });
    expect(parseRoute(href.runs())).toEqual({ page: "runs" });
    expect(parseRoute(href.compare("run_a", "run_b"))).toEqual({ page: "compare", runId: "run_a", baselineId: "run_b" });
    expect(navSection(parseRoute(href.compare("run_a", "run_b")))).toBe("runs");
    expect(navSection(parseRoute(href.saved("evt_a")))).toBe("saved");
  });

  test("ids that are not ids fall back to Live", () => {
    expect(parseRoute("#/saved/events/<script>")).toEqual({ page: "live" });
    expect(parseRoute("#/runs/run_a/compare/")).toEqual({ page: "live" });
    expect(parseRoute(`#/runs/${"x".repeat(101)}/compare/run_b`)).toEqual({ page: "live" });
  });
});

describe("delete confirmations name what is saved", () => {
  test("from a session summary", () => {
    expect(savedInSummary({ id: "s1", saved_run: null, saved_event_count: 0 })).toBeNull();
    expect(savedInSummary({ id: "s1" })).toBeNull();
    expect(savedInSummary({ id: "s1", saved_run: { id: "run_1", name: "baseline", isBaseline: true }, saved_event_count: 2 })).toEqual({ sessionId: "s1", runName: "baseline", savedEvents: 2 });
  });

  test("one sentence", () => {
    expect(savedText([])).toBe("");
    expect(savedText([{ sessionId: "s1", runName: "baseline", savedEvents: 0 }])).toBe("This also removes the saved run “baseline”.");
    expect(savedText([{ sessionId: "s1", runName: null, savedEvents: 1 }])).toBe("This also removes 1 saved event.");
    expect(
      savedText([
        { sessionId: "s1", runName: "a", savedEvents: 2 },
        { sessionId: "s2", runName: "b", savedEvents: 1 },
      ]),
    ).toBe("This also removes 2 saved runs and 3 saved events.");
  });

  test("from the agent's 409 session_saved", () => {
    expect(savedFromError("session_active", {})).toBeNull();
    expect(savedFromError("session_saved", { saved: [{ sessionId: "s1", runName: null, savedEvents: 3 }] })).toEqual([{ sessionId: "s1", runName: null, savedEvents: 3 }]);
    // Details the page cannot read still mean "something is saved".
    expect(savedFromError("session_saved", "nonsense")).toEqual([]);
  });
});

describe("saved runs page", () => {
  const run = (id: string, app: string, isBaseline = false) => ({ id, appIdentifier: app, isBaseline }) as SavedRunWithSession;

  test("grouped by app, apps sorted, each with its baseline", () => {
    const groups = runsByApp([run("r1", "com.b"), run("r2", "com.a", true), run("r3", "com.b"), run("r4", "com.a")]);
    expect(groups.map((g) => [g.app, g.baseline?.id ?? null, g.runs.map((r) => r.id)])).toEqual([
      ["com.a", "r2", ["r2", "r4"]],
      ["com.b", null, ["r1", "r3"]],
    ]);
  });

  test("compare needs a baseline that is another run", () => {
    expect(compareBlocked(run("r1", PKG), null)).toMatch(/Choose a baseline/);
    expect(compareBlocked(run("r1", PKG, true), run("r1", PKG, true))).toMatch(/is the baseline/);
    expect(compareBlocked(run("r1", PKG), run("r2", PKG, true))).toBeNull();
  });
});

describe("comparison page", () => {
  /** Milestone 13 fields, with the values occurrence matching gives these rows. */
  const m13 = (b: number | null, r: number | null) => ({ baselineOccurrence: b, runOccurrence: r, position: null, versionLinked: false });
  const c: RunComparison = {
    volatile: "ignore",
    match: "occurrence",
    alignment: { method: "occurrence" },
    baselineEvents: 3,
    runEvents: 3,
    matchedEvents: 2,
    movedEvents: 0,
    volatileSkipped: 4,
    versionLinked: 0,
    counts: { missing_event: 1, added_event: 1, moved_event: 0, missing_parameter: 0, added_parameter: 0, changed_value: 2, changed_type: 0, finding_added: 0, finding_resolved: 0 },
    differences: [
      { kind: "changed_value", key: "a #1", eventName: "a", occurrence: 1, baselineEventId: "e1", runEventId: "f1", parameter: "p", before: "1", after: "2", volatile: false, ...m13(1, 1) },
      { kind: "missing_event", key: "b #1", eventName: "b", occurrence: 1, baselineEventId: "e2", runEventId: null, parameter: null, before: "b", after: null, volatile: false, ...m13(1, null) },
      { kind: "changed_value", key: "c #1", eventName: "c", occurrence: 1, baselineEventId: "e3", runEventId: "f3", parameter: "q", before: "x", after: "y", volatile: false, ...m13(1, 1) },
      { kind: "added_event", key: "d #1", eventName: "d", occurrence: 1, baselineEventId: null, runEventId: "f4", parameter: null, before: null, after: "d", volatile: false, ...m13(null, 1) },
    ],
    aligned: [],
    versions: { baseline: { version: null, versionCode: null }, run: { version: null, versionCode: null }, differ: false },
    volatileParameters: { builtIn: [], app: [], ruleSetRevision: null },
  };

  test("filter by kind; none chosen shows everything", () => {
    expect(filterDifferences(c, new Set())).toHaveLength(4);
    expect(filterDifferences(c, new Set(["changed_value"] as const)).map((d) => d.key)).toEqual(["a #1", "c #1"]);
  });

  test("counts in kind order, only kinds that occur", () => {
    expect(countsText(c)).toBe("1 × missing event · 1 × added event · 2 × changed value");
    expect(countsText({ ...c, counts: { ...c.counts, missing_event: 0, added_event: 0, changed_value: 0 }, differences: [] })).toBe("No differences");
  });
});

describe("retention keeps saved sessions", () => {
  const cand = (id: string, status = "stopped"): RetentionCandidate => ({ sessionId: id, startedAt: "", importedAt: null, deviceId: "d", appIdentifier: PKG, platform: "android", status, events: 2, rawLines: 3, dataBytes: 10, reasons: ["count"] });
  const p = (candidates: number, saved: number): RetentionPreview => ({
    settings: { ...DEFAULT_RETENTION, maxSessions: 1 },
    evaluatedAt: "",
    databaseFileBytes: 1,
    candidates: Array.from({ length: candidates }, (_, i) => cand(`s${i}`)),
    skippedActive: [],
    skippedSaved: Array.from({ length: saved }, (_, i) => cand(`k${i}`)),
    totals: { sessions: candidates + 1 + saved, keptSessions: 1 + saved, dataBytes: 0, deleteDataBytes: candidates * 10, deleteEvents: candidates * 2, deleteRawLines: candidates * 3 },
  });

  test("the preview summary says so", () => {
    expect(previewSummary(p(0, 2))).toMatch(/^Nothing to delete now: 2 saved sessions match a limit and are kept regardless, and the others are within the limits\.$/);
    expect(previewSummary(p(2, 1))).toMatch(/1 session that matches a limit is kept because it holds a saved run or saved events\.$/);
    expect(previewSummary(p(2, 0))).not.toMatch(/saved/);
  });
});
