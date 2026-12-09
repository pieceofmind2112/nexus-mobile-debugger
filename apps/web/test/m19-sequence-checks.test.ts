/**
 * Milestone 19 in the web app: the builder's condition edits, step moves and
 * removals with *same as step* references, condition issues, near-miss lines,
 * the report's redacted near misses, and near misses rendered as text.
 *
 * Real events come from the redacted Galaxy S21 capture. Events changed by a
 * test are labelled DERIVED.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  ALL_REDACTION_RULES,
  defaultRuleSet,
  evaluateEvents,
  evaluateSequence,
  newSequence,
  summarize,
  type NormalizedEvent,
  type Sequence,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import {
  addCondition,
  checkDraft,
  conditionIssues,
  moveStep,
  nearMissLines,
  nearMissText,
  noAttemptText,
  referencedBy,
  removeStep,
  updateCondition,
  valuesFromLines,
} from "../src/features/sequences/model.ts";
import { NearMissList } from "../src/features/sequences/SequenceResult.tsx";
import { buildReport, currentQa, type ReportInput } from "../src/features/report/model.ts";
import { PKG, realEvents } from "./helpers.ts";

const EVENTS = realEvents();

const base = (steps: Sequence["steps"]): Sequence => ({ ...newSequence(PKG, "t"), steps });

describe("builder: condition edits", () => {
  test("a new condition is present; switching checks carries the text over", () => {
    let s = addCondition(base([{ eventName: "screen_view" }]), 0);
    expect(s.steps[0].conditions).toEqual([{ parameter: "", check: "present" }]);
    s = updateCondition(s, 0, 0, { parameter: "ga_screen", check: "equals", value: "menu_featured" });
    s = updateCondition(s, 0, 0, { ignoreCase: true });
    const at = () => s.steps[0].conditions![0];
    s = updateCondition(s, 0, 0, { check: "contains" });
    expect(at()).toEqual({ parameter: "ga_screen", check: "contains", value: "menu_featured", ignoreCase: true });
    s = updateCondition(s, 0, 0, { check: "pattern" });
    expect(at()).toEqual({ parameter: "ga_screen", check: "pattern", pattern: "menu_featured", ignoreCase: true });
    s = updateCondition(s, 0, 0, { check: "one_of" });
    expect(at()).toEqual({ parameter: "ga_screen", check: "one_of", values: ["menu_featured"], ignoreCase: true });
    s = updateCondition(s, 0, 0, { values: ["menu_featured", "menu_home"] });
    s = updateCondition(s, 0, 0, { check: "not_equals" });
    expect(at()).toEqual({ parameter: "ga_screen", check: "not_equals", value: "menu_featured", ignoreCase: true });
    s = updateCondition(s, 0, 0, { check: "absent" });
    expect(at()).toEqual({ parameter: "ga_screen", check: "absent" });
    s = updateCondition(s, 0, 0, { check: "equals" });
    expect(at()).toEqual({ parameter: "ga_screen", check: "equals", value: "" });
    expect(checkDraft(s).ok).toBe(true);
  });

  test("number: an operator change keeps the bound; between keeps min and max", () => {
    let s = updateCondition(addCondition(base([{ eventName: "purchase" }]), 0), 0, 0, { parameter: "value", check: "number" });
    expect(s.steps[0].conditions![0]).toEqual({ parameter: "value", check: "number", op: "gte", value: "" });
    expect(checkDraft(s).ok).toBe(false);
    s = updateCondition(s, 0, 0, { value: "10" });
    s = updateCondition(s, 0, 0, { op: "between" });
    expect(s.steps[0].conditions![0]).toEqual({ parameter: "value", check: "number", op: "between", min: "10", max: "" });
    s = updateCondition(s, 0, 0, { max: "20" });
    expect(checkDraft(s).ok).toBe(true);
    s = updateCondition(s, 0, 0, { op: "lt" });
    expect(s.steps[0].conditions![0]).toEqual({ parameter: "value", check: "number", op: "lt", value: "10" });
  });

  test("same as step: defaults to step 1; an empty step parameter means the same name", () => {
    let s = addCondition(base([{ eventName: "view_item" }, { eventName: "purchase" }]), 1);
    s = updateCondition(s, 1, 0, { parameter: "item_id", check: "same_as_step" });
    expect(s.steps[1].conditions![0]).toEqual({ parameter: "item_id", check: "same_as_step", step: 1 });
    s = updateCondition(s, 1, 0, { stepParameter: "sku" });
    expect(s.steps[1].conditions![0]).toEqual({ parameter: "item_id", check: "same_as_step", step: 1, stepParameter: "sku" });
    s = updateCondition(s, 1, 0, { stepParameter: "" });
    expect(s.steps[1].conditions![0]).toEqual({ parameter: "item_id", check: "same_as_step", step: 1 });
    expect(checkDraft(s).ok).toBe(true);
  });

  test("the one-of box: one value per line, empty lines dropped", () => {
    expect(valuesFromLines("USD\nEUR\r\n\nGBP\n")).toEqual(["USD", "EUR", "GBP"]);
    expect(valuesFromLines("")).toEqual([]);
  });

  test("a condition's own issues, without their place", () => {
    const s = base([{ eventName: "a", conditions: [{ parameter: "x", check: "pattern", pattern: "(" }, { parameter: "y", check: "number", op: "between", min: "5", max: "1" }] }]);
    const c = checkDraft(s);
    expect(c.ok).toBe(false);
    const issues = c.ok ? [] : c.issues;
    expect(conditionIssues(issues, 0, 0)[0]).toMatch(/^pattern: invalid regular expression/);
    expect(conditionIssues(issues, 0, 1)).toEqual(["max: is below min (5)"]);
    expect(conditionIssues(issues, 1, 0)).toEqual([]);
  });
});

describe("builder: references follow their steps", () => {
  const journey = base([
    { eventName: "view_item" },
    { eventName: "add_to_cart" },
    { eventName: "begin_checkout" },
    { eventName: "purchase", conditions: [{ parameter: "item_id", check: "same_as_step", step: 1 }, { parameter: "cart", check: "same_as_step", step: 3 }] },
  ]);

  test("a referenced step cannot be removed; others can, and later references are renumbered", () => {
    expect(referencedBy(journey, 0)).toEqual([4]);
    expect(referencedBy(journey, 1)).toEqual([]);
    expect(removeStep(journey, 0)).toBe(journey);
    expect(removeStep(journey, 2)).toBe(journey);
    const without2 = removeStep(journey, 1);
    expect(without2.steps.map((x) => x.eventName)).toEqual(["view_item", "begin_checkout", "purchase"]);
    expect(without2.steps[2].conditions).toEqual([
      { parameter: "item_id", check: "same_as_step", step: 1 },
      { parameter: "cart", check: "same_as_step", step: 2 },
    ]);
    expect(checkDraft(without2).ok).toBe(true);
  });

  test("moving a step renumbers references to it; one pointing at a later step is then refused", () => {
    const moved = moveStep(journey, 2, -1); // begin_checkout up to 2
    expect(moved.steps.map((x) => x.eventName)).toEqual(["view_item", "begin_checkout", "add_to_cart", "purchase"]);
    expect(moved.steps[3].conditions![1]).toEqual({ parameter: "cart", check: "same_as_step", step: 2 });
    expect(checkDraft(moved).ok).toBe(true);
    const purchaseUp = moveStep(journey, 3, -1); // purchase to 3, begin_checkout to 4
    expect(purchaseUp.steps[2].conditions![1]).toEqual({ parameter: "cart", check: "same_as_step", step: 4 });
    const c = checkDraft(purchaseUp);
    expect(c.ok === false && c.issues).toEqual(["Step 3, condition 2, step: must refer to an earlier step (this is step 3)"]);
  });
});

describe("near-miss lines", () => {
  test("parameter, reason, logged text, and the earlier step's text; empty text is said", () => {
    const step = { eventName: "purchase", conditions: [{ parameter: "value", check: "number" as const, op: "gt" as const, value: "0" }, { parameter: "item_id", check: "same_as_step" as const, step: 1, stepParameter: "sku" }] };
    const lines = nearMissLines(step, [
      { condition: 0, reason: "is not a plain number", loggedValue: "" },
      { condition: 1, reason: "does not equal step 1's sku", loggedValue: "B", comparedValue: "A" },
    ]);
    expect(lines.map(nearMissText)).toEqual(["value: is not a plain number · logged (empty)", "item_id: does not equal step 1's sku · logged B · step 1 logged A"]);
    const redacted = nearMissLines(step, [{ condition: 1, reason: "r", loggedValue: "B", comparedValue: "A" }], (name, v) => `<${name}:${v}>`);
    expect(redacted[0]).toEqual({ parameter: "item_id", reason: "r", logged: "<item_id:B>", compared: { step: 1, value: "<sku:A>" } });
    expect(nearMissText(nearMissLines(step, [{ condition: 0, reason: "not logged", loggedValue: null }])[0])).toBe("value: not logged");
  });

  test("no-attempt text says when comparisons with other steps are not counted", () => {
    const steps = [{ eventName: "view_item" }, { eventName: "purchase", conditions: [{ parameter: "id", check: "same_as_step" as const, step: 1 }] }];
    expect(noAttemptText(steps, [0, 2])).toBe("Step 1 (view_item) never appeared; step 2 (purchase) (not counting comparisons with other steps) appeared 2 times.");
  });

  test("rendered as text: a logged value with markup stays text", () => {
    const e = EVENTS[0];
    const html = renderToStaticMarkup(
      createElement(NearMissList, {
        misses: { total: 5, events: [{ eventId: e.id, eventName: e.eventName, failed: [{ condition: 0, reason: 'does not equal "x"', loggedValue: "<b>bold</b>" }] }] },
        step: { eventName: e.eventName, conditions: [{ parameter: "p", check: "equals", value: "x" }] },
        events: new Map([[e.id, e]]),
        target: { kind: "link", href: (id: string) => `#/e/${id}` },
      }),
    );
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("Near misses (5)");
    expect(html).toContain("and 4 more");
  });
});

describe("QA report: near misses, redacted", () => {
  const USER = "3f2c6c7e-1b2a-4c5d-9e8f-0a1b2c3d4e5f";
  /** DERIVED: the capture's screen_view events carry a user_id. */
  const events: NormalizedEvent[] = EVENTS.map((e) => (e.eventName === "screen_view" ? { ...e, parameters: [...e.parameters, { name: "user_id", rawValue: USER, type: "unknown" as const, typeSource: "log_text" as const }] } : e));
  const seq: Sequence = {
    ...newSequence(PKG, "User check"),
    strict: false,
    steps: [
      { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] },
      { eventName: "screen_view", conditions: [{ parameter: "user_id", check: "equals", value: "someone-else" }] },
    ],
  };
  const stored: StoredSequence = { id: "seq_u", revision: 1, createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T10:00:00.000Z", sequence: seq };
  const result = evaluateSequence(events, seq);
  const session = { id: "ses_a", device_id: "R5CR206FTHB", platform: "android", app_identifier: PKG, started_at: "2026-12-03T17:15:00.000Z", ended_at: "2026-12-03T17:20:00.000Z", status: "stopped", device_model: "SM-G991U1", event_count: events.length } as SessionSummary;
  const results = evaluateEvents(events, defaultRuleSet(PKG));
  const input = (redactionRules: ReportInput["redactionRules"]): ReportInput => ({
    session,
    run: null,
    events,
    qa: currentQa({ results, summary: summarize(results, events.length), ruleSetRevision: 1 }),
    sequences: [{ sequence: stored, result }],
    comparison: null,
    appendix: false,
    redactionRules,
    reviewer: { verdict: null, name: "", notes: "" },
    agentVersion: "0.19.0",
    generatedAt: new Date(2026, 11, 9, 14, 30),
  });

  test("the engine finds the near misses this test relies on", () => {
    const misses = result.attempts.flatMap((a) => a.steps.flatMap((s) => (s.nearMisses ? [s.nearMisses] : [])));
    expect(misses.length).toBeGreaterThan(0);
  });

  test("redacted: the logged user_id is replaced; not redacted: printed as logged", () => {
    const on = buildReport(input([...ALL_REDACTION_RULES]));
    const lines = on.sequences[0].attempts.flatMap((a) => a.steps.flatMap((s) => s.nearMisses?.events.flatMap((e) => e.lines) ?? []));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.startsWith('user_id: does not equal "someone-else" · logged '))).toBe(true);
    expect(lines.join("\n")).not.toContain(USER);
    const off = buildReport(input([]));
    const raw = off.sequences[0].attempts.flatMap((a) => a.steps.flatMap((s) => s.nearMisses?.events.flatMap((e) => e.lines) ?? []));
    expect(raw[0]).toBe(`user_id: does not equal "someone-else" · logged ${USER}`);
    const step = off.sequences[0].attempts.find((a) => a.steps[1].nearMisses)!.steps[1];
    expect(step.nearMisses!.events.length).toBeLessThanOrEqual(3);
    expect(step.nearMisses!.events[0].time).toMatch(/^2026-12-03 /);
  });
});
