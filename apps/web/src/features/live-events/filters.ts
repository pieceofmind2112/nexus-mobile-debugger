/**
 * Search and filters for the Live Event Stream. Applied to what is displayed;
 * they never change the stream state itself.
 */
import type { NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { matchesQaFilter, type QaFilter } from "../qa/model.ts";
import { eventMatches } from "./search.ts";

/**
 * Capture status of an event:
 *  - warnings: the parser attached warnings (e.g. a nested `items` value kept raw);
 *  - clean: no parser warnings;
 *  - typed: parameter types came from an upload batch dump (debug mode or a normal upload);
 *  - untyped: types are still `unknown` (log text only).
 */
export const STATUS_FILTERS = ["all", "warnings", "clean", "typed", "untyped"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export const STATUS_LABELS: Record<StatusFilter, string> = {
  all: "Any status",
  warnings: "With parse warnings",
  clean: "Without warnings",
  typed: "Types from upload",
  untyped: "Types unknown",
};

export interface StreamFilters {
  /**
   * Case-insensitive text search (Milestone 10: the same matcher as the Session
   * Timeline: names, parameters, values, warnings and QA findings).
   */
  search: string;
  /** Exact event name, or null for all. */
  eventName: string | null;
  status: StatusFilter;
  /** QA results (computed with the app's rules). */
  qa: QaFilter;
}

export const noFilters: StreamFilters = { search: "", eventName: null, status: "all", qa: "any" };

export function isTyped(e: NormalizedEvent): boolean {
  return (e.capture.typedFromRawRecordIds?.length ?? 0) > 0 || e.parameters.some((p) => p.typeSource === "upload_batch");
}

export function matchesFilters(e: NormalizedEvent, f: StreamFilters, qa?: readonly QaResult[]): boolean {
  if (!matchesQaFilter(qa, f.qa)) return false;
  if (f.eventName !== null && e.eventName !== f.eventName) return false;
  switch (f.status) {
    case "all":
      break;
    case "warnings":
      if (e.warnings.length === 0) return false;
      break;
    case "clean":
      if (e.warnings.length > 0) return false;
      break;
    case "typed":
      if (!isTyped(e)) return false;
      break;
    case "untyped":
      if (isTyped(e)) return false;
      break;
  }
  // Last: the text search is the most expensive check.
  return eventMatches(e, f.search, qa);
}

export function isFiltering(f: StreamFilters): boolean {
  return f.search.trim() !== "" || f.eventName !== null || f.status !== "all" || f.qa !== "any";
}

/** Ids passing the filters, keeping order. */
export function filterIds(ids: readonly string[], byId: ReadonlyMap<string, NormalizedEvent>, f: StreamFilters, qa: ReadonlyMap<string, QaResult[]> = new Map()): string[] {
  if (!isFiltering(f)) return [...ids];
  return ids.filter((id) => {
    const e = byId.get(id);
    return e !== undefined && matchesFilters(e, f, qa.get(id));
  });
}

/** Distinct event names with counts, most frequent first, for the name filter. */
export function eventNameCounts(byId: ReadonlyMap<string, NormalizedEvent>): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const e of byId.values()) counts.set(e.eventName, (counts.get(e.eventName) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
