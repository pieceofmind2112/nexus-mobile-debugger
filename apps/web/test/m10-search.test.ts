/**
 * Milestone 10: one search for events on the Live page and the Session
 * Timeline (`live-events/search.ts`), the Live filters around it, and the
 * parameters the Inspector marks.
 *
 * Real events come from the redacted Galaxy S21 capture. `typedVersion()` is
 * the same event with types from an upload dump (as in the other suites).
 */
import { describe, expect, test } from "vitest";
import { defaultRuleSet, type NormalizedEvent, type QaResult, type RuleSet } from "@nexus-mobile/event-engine/protocol";
import { annotateEventJson } from "../src/features/inspector/codeview.ts";
import { eventJson, searchMarks } from "../src/features/inspector/model.ts";
import { filterIds, matchesFilters, noFilters, type StreamFilters } from "../src/features/live-events/filters.ts";
import { eventMatches, matchingParams } from "../src/features/live-events/search.ts";
import { findingsFor } from "../src/features/qa/model.ts";
import { itemMatches, matchingParams as timelineMatchingParams } from "../src/features/sessions/timeline.ts";
import { PKG, realEvents, typedVersion } from "./helpers.ts";

const events = realEvents();
const byId = new Map(events.map((e) => [e.id, e]));
const allIds = events.map((e) => e.id);
const RULES: RuleSet = {
  ...defaultRuleSet(PKG),
  events: [{ eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] }],
};
const qa = findingsFor(events, RULES);
const stateOf = (e: NormalizedEvent) => e.parameters.find((p) => p.name === "state")?.rawValue;
const focusLost = events.find((e) => e.eventName === "appstate" && stateOf(e) === "focus lost")!;
const live = (e: NormalizedEvent, search: string, results = qa.get(e.id)) => matchesFilters(e, { ...noFilters, search }, results);
const timeline = (e: NormalizedEvent, query: string, results = qa.get(e.id)) => itemMatches({ kind: "event", key: e.id, event: e }, query, results);

/** Queries drawn from every searchable field of an event, plus a few that match nothing. */
function queriesFor(e: NormalizedEvent, results: readonly QaResult[] = []): string[] {
  const out = [e.eventName, e.eventShortName ?? "", "  " + e.eventName.toUpperCase() + " ", "no_such_text_anywhere"];
  for (const p of e.parameters) {
    out.push(p.name, p.shortName ?? "", p.rawValue, p.rawValue.slice(1, 5));
    if (p.value !== undefined) out.push(JSON.stringify(p.value));
  }
  out.push(...e.warnings);
  for (const r of results) out.push(r.message, r.ruleLabel, r.rulePath);
  return out.filter((q) => q.trim() !== "");
}

describe("one matcher for Live and the Timeline", () => {
  test("Live and the Timeline give the same answer for every real event and every query drawn from it", () => {
    let compared = 0;
    for (const e of events) {
      for (const other of [e, focusLost, events[0]]) {
        for (const q of queriesFor(other, qa.get(other.id))) {
          expect(live(e, q), `${e.id} / ${q}`).toBe(timeline(e, q));
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(1000);
  });

  test("the Timeline re-exports the shared parameter matcher (one implementation)", () => {
    expect(timelineMatchingParams).toBe(matchingParams);
  });

  test("names and short names", () => {
    const sv = events.find((e) => e.eventName === "screen_view")!;
    expect(live(sv, "SCREEN_view")).toBe(true);
    expect(live(sv, "_vs")).toBe(true);
    expect(timeline(sv, "_vs")).toBe(true);
  });

  test("parameter names, parameter short names and raw values (not only event names, as before M10)", () => {
    const click = events.find((e) => e.eventName === "element_click")!;
    expect(live(click, "category")).toBe(true); // parameter name
    expect(live(click, "_sn")).toBe(true); // parameter short name
    expect(live(click, "utility_nav")).toBe(true); // raw value
    expect(live(click, "cowz_world")).toBe(true); // raw value of `name`
    expect(names(filterIds(allIds, byId, { ...noFilters, search: "focus lost" }))).toEqual(["appstate"]);
  });

  test("typed values (as JSON) once an upload dump typed the event", () => {
    const base = events.find((e) => e.eventName === "user_engagement")!;
    const typed: NormalizedEvent = {
      ...base,
      parameters: base.parameters.map((p) => (p.name === "engagement_time_msec" ? { ...p, typeSource: "upload_batch" as const, type: "integer" as const, value: 4027 } : p)),
    };
    // The raw text "4027" also matches; a JSON-only form shows the typed value is searched too.
    const quoted = typedVersion(base);
    expect(live(quoted, '"4027"')).toBe(true);
    expect(timeline(quoted, '"4027"')).toBe(true);
    expect(live(base, '"4027"')).toBe(false);
    expect(live(typed, "4027")).toBe(true);
  });

  test("parse warnings", () => {
    const warned = { ...events[0], id: "w", warnings: ['value of "items" is nested; kept raw'] };
    expect(live(warned, "kept raw")).toBe(true);
    expect(timeline(warned, "kept raw")).toBe(true);
    expect(live(events[0], "kept raw")).toBe(false);
  });

  test("failing findings are searched; passes are not", () => {
    const fail = qa.get(focusLost.id)!.find((r) => r.status === "fail")!;
    expect(fail).toBeDefined();
    expect(live(focusLost, "allowed values")).toBe(true);
    expect(timeline(focusLost, "allowed values")).toBe(true);
    const resumed = events.find((e) => e.eventName === "appstate" && stateOf(e) === "resumed")!;
    const passes = qa.get(resumed.id)!;
    expect(passes.every((r) => r.status === "pass")).toBe(true);
    expect(live(resumed, "allowed values")).toBe(false);
    expect(timeline(resumed, "allowed values")).toBe(false);
    // The same result as a warning is searched.
    const warning: QaResult = { ...passes[0], status: "warning", message: "zz unique finding text" };
    expect(live(resumed, "zz unique finding", [warning])).toBe(true);
    expect(live(resumed, "zz unique finding", [{ ...warning, status: "pass" }])).toBe(false);
  });

  test("an empty or blank query matches everything", () => {
    for (const e of events) expect(eventMatches(e, "   ")).toBe(true);
  });
});

const names = (ids: string[]) => ids.map((id) => byId.get(id)!.eventName);

describe("Live filters combine search with name, status and QA filters as before", () => {
  test("search by a parameter value plus the event-name filter", () => {
    const f: StreamFilters = { ...noFilters, search: "menu_featured", eventName: "appstate" };
    const r = filterIds(allIds, byId, f, qa);
    expect(r.length).toBe(4);
    expect(names(r).every((n) => n === "appstate")).toBe(true);
    expect(filterIds(allIds, byId, { ...noFilters, search: "menu_featured" }, qa).length).toBeGreaterThan(4);
  });

  test("search plus the QA filter", () => {
    expect(names(filterIds(allIds, byId, { ...noFilters, search: "menu_featured", qa: "fail" }, qa))).toEqual(["appstate"]);
    expect(filterIds(allIds, byId, { ...noFilters, search: "cowz_world", qa: "fail" }, qa)).toEqual([]);
  });

  test("search plus the status filter", () => {
    expect(filterIds(allIds, byId, { ...noFilters, search: "menu_featured", status: "warnings" }, qa)).toEqual([]);
    const typed = typedVersion(events[1]);
    const m = new Map(byId).set(typed.id, typed);
    expect(filterIds(allIds, m, { ...noFilters, search: "ga_session_id", status: "typed" }, qa)).toEqual([typed.id]);
    expect(filterIds(allIds, m, { ...noFilters, search: "ga_session_id", status: "untyped" }, qa)).toEqual([]);
  });

  test("order is kept", () => {
    const r = filterIds(allIds, byId, { ...noFilters, search: "build_only_holiday" }, qa);
    expect(r).toEqual(allIds.filter((id) => r.includes(id)));
    expect(r.length).toBeGreaterThan(3);
  });
});

describe("Inspector marks the parameters the search matched", () => {
  const click = events.find((e) => e.eventName === "element_click")!;

  test("marks the matching parameters by index, with their names", () => {
    const m = searchMarks(click, "utility");
    expect(m.names).toEqual(["category"]);
    expect([...m.params]).toEqual([click.parameters.findIndex((p) => p.name === "category")]);
    // A query matching several parameters marks each one, in event order.
    const all = searchMarks(click, "ga_screen");
    expect(all.names).toEqual(["ga_screen_class", "ga_screen_id", "ga_screen"]);
  });

  test("the same parameters the Timeline opens and marks", () => {
    for (const e of events) for (const q of ["ga_", "menu", "_s", "focus", "Unity"]) expect([...searchMarks(e, q).params]).toEqual(matchingParams(e, q));
  });

  test("nothing marked for an empty query, or when the event matched by name or finding only", () => {
    expect(searchMarks(click, "").names).toEqual([]);
    expect(searchMarks(click, "element_click").names).toEqual([]);
    expect(live(focusLost, "allowed values")).toBe(true);
    expect(searchMarks(focusLost, "allowed values").names).toEqual([]);
  });

  test("every marked parameter has lines in the JSON view to mark", () => {
    const m = searchMarks(click, "ga_screen");
    const lines = annotateEventJson(eventJson(click), []).lines;
    for (const i of m.params) expect(lines.some((l) => l.paramIndex === i)).toBe(true);
  });
});
