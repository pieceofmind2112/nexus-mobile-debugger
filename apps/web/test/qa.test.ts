/**
 * QA view model (Milestone 4): findings per event for the Live stream, the
 * Inspector and the Timeline; filters; the rules editor's checks, files and
 * starters; the `rules.updated` message; the rules route and API calls.
 *
 * Real events come from the redacted Galaxy S21 capture. The `items` event is
 * syntheticPurchase(): SYNTHETIC — NOT DEVICE OUTPUT.
 */
import { describe, expect, test } from "vitest";
import { defaultRuleSet, type NormalizedEvent, type RuleSet } from "@nexus-mobile/event-engine/protocol";
import { applyMessage, initialState } from "../src/app/state.ts";
import { href, navSection, parseRoute } from "../src/app/route.ts";
import { createApi } from "../src/lib/api.ts";
import { filterIds, noFilters } from "../src/features/live-events/filters.ts";
import {
  checkRulesText,
  countResults,
  expectedText,
  failingItemRows,
  findingsFor,
  formatRules,
  matchesQaFilter,
  resultMatches,
  resultsForParam,
  rulesFromFile,
  ruleSummary,
  sortForDisplay,
  starterRuleFor,
  targetText,
  totals,
  withEventRule,
} from "../src/features/qa/model.ts";
import { buildTimeline, defaultTimelineFilter, filterTimeline } from "../src/features/sessions/timeline.ts";
import { msg, PKG, realEvents, syntheticPurchase } from "./helpers.ts";

const events = realEvents();
const RULES: RuleSet = {
  ...defaultRuleSet(PKG),
  events: [
    { eventName: "screen_view", parameters: [{ name: "ga_screen", required: true }, { name: "engagement_time_msec", type: "integer" }] },
    { eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] },
    { eventName: "purchase", items: { requireOneOf: [["item_id", "item_name"]], requiredKeys: ["item_name"], keyTypes: { price: "number" } } },
  ],
};
const byName = (name: string) => events.filter((e) => e.eventName === name);
const stateOf = (e: NormalizedEvent) => e.parameters.find((p) => p.name === "state")?.rawValue;

describe("findings per event (same engine as the agent)", () => {
  const qa = findingsFor(events, RULES);

  test("no rules yet (loading or failed): no results, never invented ones", () => {
    expect(findingsFor(events, null).size).toBe(0);
  });

  test("real capture: focus lost fails allowed values; the two focus gained warn (heuristic); the SDK screen_view lacks ga_screen", () => {
    const t = totals(qa);
    expect(t).toMatchObject({ fail: 2, warning: 2, events: 4 });
    const lost = byName("appstate").find((e) => stateOf(e) === "focus lost")!;
    expect(countResults(qa.get(lost.id))).toMatchObject({ fail: 1, warning: 0 });
    const gained = byName("appstate").filter((e) => stateOf(e) === "focus gained");
    expect(gained.map((e) => countResults(qa.get(e.id)).warning)).toEqual([1, 1]);
  });

  test("type checks on log-text events are not checkable, and kept apart from failures", () => {
    const sv = byName("screen_view").find((e) => e.parameters.some((p) => p.name === "engagement_time_msec"))!;
    const rs = qa.get(sv.id)!;
    expect(rs.find((r) => r.check === "type")?.status).toBe("not_checkable");
    expect(matchesQaFilter(rs, "not_checkable")).toBe(true);
    expect(matchesQaFilter(rs, "fail")).toBe(false);
    expect(matchesQaFilter(rs, "findings")).toBe(false);
  });

  test("display order: failures, heuristic warnings, not checkable, passes", () => {
    const all = [...qa.values()].flat();
    const order = sortForDisplay(all).map((r) => r.status);
    const rank = { fail: 0, warning: 1, not_checkable: 2, pass: 3 };
    expect(order.every((s, i) => i === 0 || rank[order[i - 1]] <= rank[s])).toBe(true);
  });

  test("results point at a parameter row; a missing parameter has no row", () => {
    const lost = byName("appstate").find((e) => stateOf(e) === "focus lost")!;
    const idx = lost.parameters.findIndex((p) => p.name === "state");
    const rs = qa.get(lost.id)!;
    expect(resultsForParam(rs, idx).map((r) => r.check)).toEqual(["allowed_values"]);
    expect(targetText(resultsForParam(rs, idx)[0])).toBe(`parameter state (#${idx})`);
    const auto = byName("screen_view").find((e) => !e.parameters.some((p) => p.name === "ga_screen"))!;
    const missing = qa.get(auto.id)!.find((r) => r.check === "required")!;
    expect(missing.status).toBe("fail");
    expect(targetText(missing)).toBe("missing parameter ga_screen");
  });

  test("SYNTHETIC purchase: failing item rows are found from the item paths", () => {
    const p = syntheticPurchase(events[0]);
    const rs = findingsFor([p], RULES).get(p.id)!;
    expect(rs.map((r) => [r.status, targetText(r)])).toEqual([
      ["fail", "items[1].item_name (parameter #3)"],
      ["pass", "event"],
    ]);
    expect([...failingItemRows(rs, 3)]).toEqual([1]);
  });

  test("search covers rule, check, target and message", () => {
    const r = [...qa.values()].flat().find((x) => x.check === "allowed_values" && x.status === "fail")!;
    expect(resultMatches(r, "allowed values")).toBe(true);
    expect(resultMatches(r, "appstate › state")).toBe(true);
    expect(resultMatches(r, "items")).toBe(false);
  });

  test("long expected lists are shortened for display", () => {
    const r = { ...[...qa.values()].flat()[0], expected: "x".repeat(500) };
    expect(expectedText(r, 10)).toBe("xxxxxxxxxx… (500 characters; see the rule set)");
  });
});

describe("Live stream filter", () => {
  const qa = findingsFor(events, RULES);
  const ids = events.map((e) => e.id);
  const byId = new Map(events.map((e) => [e.id, e]));

  test("with findings / failures / heuristic warnings", () => {
    expect(filterIds(ids, byId, { ...noFilters, qa: "findings" }, qa)).toHaveLength(4);
    expect(filterIds(ids, byId, { ...noFilters, qa: "fail" }, qa)).toHaveLength(2);
    expect(filterIds(ids, byId, { ...noFilters, qa: "warning" }, qa).map((id) => stateOf(byId.get(id)!))).toEqual(["focus gained", "focus gained"]);
    expect(filterIds(ids, byId, noFilters, qa)).toHaveLength(ids.length);
  });
});

describe("Session Timeline filter and search", () => {
  const qa = findingsFor(events, RULES);
  const t = buildTimeline(events, [], []);

  test("the QA filter keeps only matching events", () => {
    const items = filterTimeline(t.items, { ...defaultTimelineFilter, qa: "fail" }, qa);
    expect(items.map((i) => (i.kind === "event" ? i.event.eventName : i.kind))).toEqual(["screen_view", "appstate"]);
  });

  test("search finds an event by its finding", () => {
    const items = filterTimeline(t.items, { ...defaultTimelineFilter, query: "not one of the 2 allowed" }, qa);
    expect(items.map((i) => (i.kind === "event" ? stateOf(i.event) : null))).toEqual(["focus lost"]);
  });
});

describe("rules editor", () => {
  test("text checks: JSON, schema (with paths), and the app", () => {
    expect(checkRulesText("{", PKG)).toMatchObject({ ok: false, code: "not_json" });
    const bad = checkRulesText(JSON.stringify({ ...RULES, events: [{ eventName: "x", parameters: [{ name: "a" }] }] }), PKG);
    expect(bad).toMatchObject({ ok: false, code: "invalid_rules" });
    expect(checkRulesText(formatRules(RULES), "com.example.other")).toMatchObject({ ok: false, code: "app_mismatch" });
    expect(checkRulesText(formatRules(RULES), PKG)).toEqual({ ok: true, value: RULES });
  });

  test("a starter rule from a real event: its name, each logged parameter required once, no values copied", () => {
    const e = byName("cowz_world_fast_travel")[0];
    const r = starterRuleFor(e);
    expect(r.eventName).toBe("cowz_world_fast_travel");
    expect(r.parameters?.map((p) => p.name)).toEqual(e.parameters.map((p) => p.name));
    expect(r.parameters?.every((p) => p.required === true && p.allowedValues === undefined)).toBe(true);
    expect(JSON.stringify(r)).not.toContain("Race Track");
  });

  test("adding a starter appends, or replaces the rule with the same name", () => {
    const add = withEventRule(RULES, { eventName: "startup", parameters: [{ name: "x", required: true }] });
    expect(add.replaced).toBe(false);
    expect(add.ruleSet.events.map((e) => e.eventName)).toEqual(["screen_view", "appstate", "purchase", "startup"]);
    const rep = withEventRule(RULES, { eventName: "appstate" });
    expect(rep.replaced).toBe(true);
    expect(rep.ruleSet.events[1]).toEqual({ eventName: "appstate" });
  });

  test("files: a rules file, the rules inside a v2 session export, and refusals", () => {
    expect(rulesFromFile(formatRules(RULES))).toMatchObject({ ok: true, ruleSet: RULES, source: "a rules file" });
    const session = { format: "nexus-mobile.session", formatVersion: 2, qa: { computedAt: "2026-12-03T18:00:00.000Z", ruleSet: RULES } };
    expect(rulesFromFile(JSON.stringify(session))).toMatchObject({ ok: true, ruleSet: RULES });
    expect(rulesFromFile(JSON.stringify({ format: "nexus-mobile.session", formatVersion: 1 }))).toMatchObject({ ok: false });
    expect(rulesFromFile(JSON.stringify({ format: "nexus-mobile.event" }))).toMatchObject({ ok: false });
    expect(rulesFromFile("not json")).toMatchObject({ ok: false });
  });

  test("the summary says what each rule checks, including what cannot be checked", () => {
    const lines = ruleSummary({ ...RULES, eventNameConvention: { enabled: true, preset: "snake_case" } });
    expect(lines[0]).toBe("Event names must match snake_case (SDK events with origin auto are skipped).");
    expect(lines[1]).toBe("Possible duplicates (heuristic, warning only): same name and identical parameters within 1000 ms.");
    expect(lines).toContain("screen_view › engagement_time_msec: type integer (checkable only when an upload batch stated the type).");
    expect(lines).toContain("purchase › items structure: every item has item_name; every item has one of item_id, item_name; price is number (checkable only when the items were logged as a typed array).");
  });
});

describe("app state, route and API", () => {
  test("rules.updated marks the app so views re-read its rules", () => {
    const s = applyMessage(initialState(), msg({ type: "rules.updated", payload: { appIdentifier: PKG, revision: 2, updatedAt: "2026-12-03T18:00:00.000Z", deleted: false } }));
    expect(s.rulesChangedAt[PKG]).toMatch(/^2026-12-03T18:00:00.000Z#\d+$/);
    const again = applyMessage(s, msg({ type: "rules.updated", payload: { appIdentifier: PKG, revision: 3, updatedAt: "2026-12-03T18:00:00.000Z", deleted: false } }));
    expect(again.rulesChangedAt[PKG]).not.toBe(s.rulesChangedAt[PKG]);
  });

  test("routes", () => {
    expect(parseRoute("#/rules")).toEqual({ page: "rules", app: null });
    expect(parseRoute(`#/rules/${PKG}`)).toEqual({ page: "rules", app: PKG });
    expect(parseRoute("#/rules/<script>")).toEqual({ page: "live" });
    expect(href.rules(PKG)).toBe(`#/rules/${PKG}`);
    expect(navSection({ page: "rules", app: null })).toBe("rules");
  });

  test("save sends PUT with the rule set and the base revision; findings narrow by event", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (String(url).includes("/findings")) {
        return Response.json({ sessionId: "ses_a", appIdentifier: PKG, engineVersion: "1.0.0", ruleSetStored: true, ruleSetRevision: 2, eventCount: 1, summary: { events: 1, eventsWithFindings: 0, pass: 0, fail: 0, warning: 0, not_checkable: 0 }, results: [] });
      }
      return Response.json({ ruleSet: RULES, stored: true, revision: 2, updatedAt: "2026-12-03T18:00:00.000Z" });
    }) as typeof fetch;
    const api = createApi("t", f);
    expect((await api.saveRules(PKG, RULES, 1)).revision).toBe(2);
    expect(calls[0]).toMatchObject({ url: `/api/rules/${PKG}`, init: { method: "PUT" } });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ ruleSet: RULES, baseRevision: 1 });
    await api.findings("ses_a", "evt_a_001");
    expect(calls[1].url).toBe("/api/sessions/ses_a/findings?eventId=evt_a_001");
  });
});
