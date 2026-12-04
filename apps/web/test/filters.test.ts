import { describe, expect, test } from "vitest";
import { eventNameCounts, filterIds, isFiltering, matchesFilters, noFilters } from "../src/features/live-events/filters.ts";
import { realEvents, typedVersion } from "./helpers.ts";

const events = realEvents();
const byId = new Map(events.map((e) => [e.id, e]));
const allIds = events.map((e) => e.id);
const names = (ids: string[]) => ids.map((id) => byId.get(id)!.eventName);

describe("filters", () => {
  test("search is case-insensitive and trimmed (M10: it also searches parameters, values and findings; see m10-search)", () => {
    const r = names(filterIds(allIds, byId, { ...noFilters, search: "  COWZ_world_FAST " }));
    expect(r).toEqual(["cowz_world_fast_travel", "cowz_world_fast_travel"]);
  });

  test("event name filter is exact", () => {
    expect(names(filterIds(allIds, byId, { ...noFilters, eventName: "screen_view" }))).toHaveLength(6);
    expect(filterIds(allIds, byId, { ...noFilters, eventName: "screen" })).toEqual([]);
  });

  test("status: parse warnings vs clean", () => {
    const warned = { ...events[0], id: "w", warnings: ['value of "items" is nested; nested values (e.g. ecommerce items) are kept raw until a real fixture is captured'] };
    expect(matchesFilters(warned, { ...noFilters, status: "warnings" })).toBe(true);
    expect(matchesFilters(warned, { ...noFilters, status: "clean" })).toBe(false);
    expect(filterIds(allIds, byId, { ...noFilters, status: "warnings" })).toEqual([]);
  });

  test("status: typed from an upload dump vs types unknown", () => {
    const typed = typedVersion(events[1]);
    expect(matchesFilters(typed, { ...noFilters, status: "typed" })).toBe(true);
    expect(matchesFilters(events[1], { ...noFilters, status: "typed" })).toBe(false);
    expect(matchesFilters(events[1], { ...noFilters, status: "untyped" })).toBe(true);
    expect(events.every((e) => e.parameters.every((p) => p.type === "unknown"))).toBe(true);
  });

  test("filters combine, keep order, and do not copy when inactive", () => {
    const r = filterIds(allIds, byId, { search: "view", eventName: "screen_view", status: "clean", qa: "any" });
    expect(r).toEqual(allIds.filter((id) => byId.get(id)!.eventName === "screen_view"));
    expect(isFiltering(noFilters)).toBe(false);
  });

  test("name counts, most frequent first", () => {
    const c = eventNameCounts(byId);
    expect(c[0]).toEqual({ name: "screen_view", count: 6 });
    expect(c.reduce((n, x) => n + x.count, 0)).toBe(26);
  });
});
