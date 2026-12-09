/**
 * Milestone 17, page side: the sequence routes, the builder's edits, the
 * capture list, the Live tab's label and throttle, the per-app sequence
 * preference, and `sequences.changed` in the page state. Sequences and
 * sessions here are SYNTHETIC.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_IGNORED_EVENTS,
  newSequence,
  type SavedRunWithSession,
  type SequenceTestResult,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { href, navSection, parseRoute } from "../src/app/route.ts";
import { applyMessage, initialState } from "../src/app/state.ts";
import {
  addCondition,
  addIgnored,
  addStep,
  captureOptions,
  checkDraft,
  copyName,
  groupByApp,
  liveTabLabel,
  moveStep,
  nextEvalDelay,
  noAttemptText,
  removeCondition,
  removeIgnored,
  removeStep,
  resetIgnored,
  sequenceFromFile,
  setDescription,
  summaryText,
  updateCondition,
  updateStep,
} from "../src/features/sequences/model.ts";
import { formatLocal } from "../src/features/sessions/history.ts";
import { loadPrefs, loadSequenceChoice, MAX_SEQUENCE_APPS, parseSequenceByApp, savePrefs, saveSequenceChoice } from "../src/lib/prefs.ts";
import { PREFS_KEY } from "../src/lib/storage-keys.ts";
import { msg, PKG } from "./helpers.ts";

afterEach(() => vi.unstubAllGlobals());

describe("routes", () => {
  test("list, new, one sequence, one sequence tested on a session", () => {
    expect(parseRoute("#/sequences")).toEqual({ page: "sequences" });
    expect(parseRoute(`#/sequences/new/${PKG}`)).toEqual({ page: "sequence-new", app: PKG });
    expect(parseRoute("#/sequences/seq_abc")).toEqual({ page: "sequence", sequenceId: "seq_abc", sessionId: null });
    expect(parseRoute("#/sequences/seq_abc/test/ses_1")).toEqual({ page: "sequence", sequenceId: "seq_abc", sessionId: "ses_1" });
    expect(parseRoute("#/sequences/new")).toEqual({ page: "live" });
    expect(parseRoute("#/sequences/seq abc")).toEqual({ page: "live" });
  });

  test("href round trips, and the nav highlights Sequences", () => {
    expect(parseRoute(href.sequences())).toEqual({ page: "sequences" });
    expect(parseRoute(href.sequence("seq_1"))).toEqual({ page: "sequence", sequenceId: "seq_1", sessionId: null });
    expect(parseRoute(href.sequence("seq_1", "ses_2"))).toEqual({ page: "sequence", sequenceId: "seq_1", sessionId: "ses_2" });
    expect(parseRoute(href.newSequence(PKG))).toEqual({ page: "sequence-new", app: PKG });
    expect(navSection(parseRoute(href.sequences()))).toBe("sequences");
    expect(navSection(parseRoute(href.sequence("seq_1", "ses_2")))).toBe("sequences");
    expect(navSection(parseRoute(href.newSequence(PKG)))).toBe("sequences");
  });
});

describe("builder edits", () => {
  const base = newSequence(PKG, "Journey");

  test("steps: add, update (an empty label is dropped), move, remove (never the last one)", () => {
    let s = addStep(addStep(base, "add_to_cart"), "purchase");
    expect(s.steps.map((x) => x.eventName)).toEqual(["screen_view", "add_to_cart", "purchase"]);
    s = updateStep(s, 1, { label: "Cart" });
    expect(s.steps[1]).toEqual({ eventName: "add_to_cart", label: "Cart" });
    expect(updateStep(s, 1, { label: "  " }).steps[1]).toEqual({ eventName: "add_to_cart" });
    expect(moveStep(s, 2, -1).steps.map((x) => x.eventName)).toEqual(["screen_view", "purchase", "add_to_cart"]);
    expect(moveStep(s, 0, -1)).toBe(s);
    expect(moveStep(s, 2, 1)).toBe(s);
    expect(removeStep(s, 0).steps.map((x) => x.eventName)).toEqual(["add_to_cart", "purchase"]);
    expect(removeStep(base, 0)).toBe(base);
    expect(base.steps).toEqual([{ eventName: "screen_view" }]);
  });

  test("conditions: present, equals with ignore case, back to present, removed", () => {
    let s = addCondition(base, 0);
    // Milestone 19: conditions have a `check` (format version 2).
    expect(s.steps[0].conditions).toEqual([{ parameter: "", check: "present" }]);
    s = updateCondition(s, 0, 0, { parameter: "ga_screen" });
    s = updateCondition(s, 0, 0, { check: "equals", value: "Home" });
    expect(s.steps[0].conditions).toEqual([{ parameter: "ga_screen", check: "equals", value: "Home" }]);
    s = updateCondition(s, 0, 0, { ignoreCase: true });
    expect(s.steps[0].conditions).toEqual([{ parameter: "ga_screen", check: "equals", value: "Home", ignoreCase: true }]);
    expect(checkDraft(s).ok).toBe(true);
    expect(updateCondition(s, 0, 0, { check: "present" }).steps[0].conditions).toEqual([{ parameter: "ga_screen", check: "present" }]);
    expect(removeCondition(s, 0, 0).steps[0]).toEqual({ eventName: "screen_view" });
  });

  test("an unfinished step or condition is reported, not saved", () => {
    const c = checkDraft(addCondition(addStep(base), 0));
    expect(c.ok).toBe(false);
  });

  test("ignore list: add (trimmed, no duplicates), remove, reset to defaults; description", () => {
    let s = addIgnored(base, "  appstate ");
    expect(s.ignoredEvents.at(-1)).toBe("appstate");
    expect(addIgnored(s, "appstate")).toBe(s);
    expect(addIgnored(s, " ")).toBe(s);
    s = removeIgnored(s, "user_engagement");
    expect(s.ignoredEvents).not.toContain("user_engagement");
    expect(resetIgnored(s).ignoredEvents).toEqual([...DEFAULT_IGNORED_EVENTS]);
    expect(setDescription(base, "x").description).toBe("x");
    expect("description" in setDescription(setDescription(base, "x"), "")).toBe(false);
  });

  test("the name is trimmed when checked; copy names; a sequence file", () => {
    const c = checkDraft({ ...base, name: "  Journey  " });
    expect(c.ok && c.value.name).toBe("Journey");
    expect(copyName("Journey", [])).toBe("Journey (copy)");
    expect(copyName("Journey", ["Journey (copy)", "Journey (copy 2)"])).toBe("Journey (copy 3)");
    expect(sequenceFromFile("{")).toMatchObject({ ok: false, code: "not_json" });
    expect(sequenceFromFile(JSON.stringify({ format: "nexus-mobile.rules" }))).toMatchObject({ ok: false, code: "not_a_sequence" });
    expect(sequenceFromFile(JSON.stringify(base))).toEqual({ ok: true, value: base });
  });
});

describe("lists", () => {
  const stored = (app: string, name: string, updatedAt: string): StoredSequence => ({ id: `seq_${name}`, revision: 1, createdAt: updatedAt, updatedAt, sequence: newSequence(app, name) });

  test("sequences grouped by app, apps A–Z, the agent's order kept inside a group", () => {
    const g = groupByApp([stored("com.b", "b2", "2026-12-09"), stored("com.a", "a1", "2026-12-08"), stored("com.b", "b1", "2026-12-07")]);
    expect(g.map((x) => [x.app, x.sequences.map((s) => s.sequence.name)])).toEqual([
      ["com.a", ["a1"]],
      ["com.b", ["b2", "b1"]],
    ]);
  });

  test("captures: the app's runs (baseline first, then newest saved), then its other sessions newest first; a capturing session is marked", () => {
    const session = (id: string, started: string, status = "stopped", app = PKG) =>
      ({ id, app_identifier: app, started_at: started, status, device_id: "R5CR206FTHB", device_model: "SM-G991U1" }) as unknown as SessionSummary;
    const run = (id: string, sessionId: string, savedAt: string, isBaseline: boolean, app = PKG) =>
      ({ id, name: id, sessionId, savedAt, isBaseline, appIdentifier: app, session: session(sessionId, savedAt) }) as unknown as SavedRunWithSession;
    const runs = [run("old", "ses_1", "2026-12-01", false), run("base", "ses_2", "2026-11-01", true), run("new", "ses_3", "2026-12-05", false), run("other", "ses_9", "2026-12-06", true, "com.other")];
    const sessions = [session("ses_1", "2026-12-01"), session("ses_4", "2026-12-02"), session("ses_5", "2026-12-08", "running"), session("ses_8", "2026-12-09", "stopped", "com.other")];
    const o = captureOptions(PKG, runs, sessions);
    expect(o.map((x) => [x.sessionId, x.kind])).toEqual([
      ["ses_2", "run"],
      ["ses_3", "run"],
      ["ses_1", "run"],
      ["ses_5", "session"],
      ["ses_4", "session"],
    ]);
    expect(o[0].baseline).toBe(true);
    expect(o.find((x) => x.sessionId === "ses_5")?.capturing).toBe(true);
    expect(o.find((x) => x.sessionId === "ses_4")?.label).toBe(`SM-G991U1 · ${formatLocal("2026-12-02")}`);
  });

  test("captures with the same label get the start of their session ID", () => {
    const session = (id: string) =>
      ({ id, app_identifier: PKG, started_at: "2026-12-09T19:07:46.000Z", status: "imported", device_id: "R5CR206FTHB", device_model: "SM-G991U1" }) as unknown as SessionSummary;
    const o = captureOptions(PKG, [], [session("ses_3517cf11-8ab1"), session("ses_133416bb-172a"), session("ses_aaaa")]).map((x) => x.label);
    expect(new Set(o).size).toBe(3);
    expect(o[0]).toMatch(/ · 3517cf11$/);
  });
});

describe("results", () => {
  const result = (attempts: Array<{ status: "passed" | "failed" | "in_progress"; steps: string[]; findings: number }>): SequenceTestResult => ({
    windowEventCount: 10,
    beforeFirstAttempt: 0,
    attempts: attempts.map((a, i) => ({
      index: i + 1,
      status: a.status,
      startEventId: "e",
      endEventId: "e",
      steps: a.steps.map((st, k) => ({ step: k, status: st as "matched", eventId: null })),
      events: [],
      findings: a.findings,
    })),
    summary: {
      attempts: attempts.length,
      passed: attempts.filter((a) => a.status === "passed").length,
      failed: attempts.filter((a) => a.status === "failed").length,
      inProgress: attempts.filter((a) => a.status === "in_progress").length,
    },
    stepCounts: attempts.length === 0 ? [0, 2, 1] : null,
  });

  test("the Live tab's label: the latest attempt's progress and tone", () => {
    expect(liveTabLabel(null, 3)).toEqual({ text: "", tone: null });
    expect(liveTabLabel(result([]), 3)).toEqual({ text: "0/3", tone: null });
    expect(liveTabLabel(result([{ status: "in_progress", steps: ["matched", "matched", "waiting"], findings: 0 }]), 3)).toEqual({ text: "2/3", tone: null });
    expect(liveTabLabel(result([{ status: "failed", steps: ["matched", "out_of_order", "missing"], findings: 2 }]), 3)).toEqual({ text: "2/3", tone: "error" });
    expect(liveTabLabel(result([{ status: "failed", steps: ["matched", "missing", "missing"], findings: 2 }, { status: "passed", steps: ["matched", "matched", "matched"], findings: 0 }]), 3)).toEqual({
      text: "3/3",
      tone: "ok",
    });
  });

  test("summary and no-attempt text", () => {
    expect(summaryText(result([]))).toBe("No attempt");
    expect(summaryText(result([{ status: "passed", steps: [], findings: 0 }, { status: "failed", steps: [], findings: 1 }, { status: "in_progress", steps: [], findings: 0 }]))).toBe(
      "3 attempts · 1 passed · 1 failed · 1 in progress",
    );
    expect(noAttemptText([{ eventName: "screen_view", label: "Home" }, { eventName: "add_to_cart" }, { eventName: "purchase" }], [0, 3, 1])).toBe(
      "Step 1 (Home) never appeared; step 2 (add_to_cart) appeared 3 times; step 3 (purchase) appeared once.",
    );
  });

  test("the Live re-evaluation runs at once, then at most every 250 ms", () => {
    expect(nextEvalDelay(null, 1000)).toBe(0);
    expect(nextEvalDelay(1000, 1100)).toBe(150);
    expect(nextEvalDelay(1000, 1250)).toBe(0);
    expect(nextEvalDelay(1000, 5000)).toBe(0);
  });
});

describe("the Live sequence preference", () => {
  const stub = () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
    return m;
  };

  test("remembered per app, at most 20 apps (newest kept), invalid values dropped", () => {
    stub();
    saveSequenceChoice(PKG, "seq_1");
    expect(loadSequenceChoice(PKG)).toBe("seq_1");
    saveSequenceChoice(PKG, null);
    expect(loadSequenceChoice(PKG)).toBeNull();
    for (let i = 0; i < MAX_SEQUENCE_APPS + 5; i++) saveSequenceChoice(`com.app${i}`, `seq_${i}`);
    expect(loadSequenceChoice("com.app0")).toBeNull();
    expect(loadSequenceChoice(`com.app${MAX_SEQUENCE_APPS + 4}`)).toBe(`seq_${MAX_SEQUENCE_APPS + 4}`);
    expect(parseSequenceByApp({ a: "seq", b: 3, c: null })).toEqual({ a: "seq" });
    expect(parseSequenceByApp("nope")).toEqual({});
    expect(parseSequenceByApp([1])).toEqual({});
  });

  test("survives an invalid stored value and is kept when the other preferences are saved", () => {
    const m = stub();
    m.set(PREFS_KEY, JSON.stringify({ sequenceByApp: "broken", theme: "dark" }));
    expect(loadSequenceChoice(PKG)).toBeNull();
    saveSequenceChoice(PKG, "seq_9");
    savePrefs({ ...loadPrefs(), packageName: PKG });
    expect(loadSequenceChoice(PKG)).toBe("seq_9");
    expect(JSON.parse(m.get(PREFS_KEY)!)).toMatchObject({ packageName: PKG, sequenceByApp: { [PKG]: "seq_9" } });
  });
});

describe("sequences.changed", () => {
  test("marks the app so its sequence lists re-read", () => {
    const s = initialState();
    expect(s.sequencesChangedAt).toEqual({});
    const next = applyMessage(s, msg({ type: "sequences.changed", payload: { appIdentifier: PKG } }));
    expect(Object.keys(next.sequencesChangedAt)).toEqual([PKG]);
    const again = applyMessage(next, msg({ type: "sequences.changed", payload: { appIdentifier: PKG } }));
    expect(again.sequencesChangedAt[PKG]).not.toBe(next.sequencesChangedAt[PKG]);
  });
});
