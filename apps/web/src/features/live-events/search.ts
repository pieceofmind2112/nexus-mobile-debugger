/**
 * Milestone 10: the one text search for events, shared by the Live stream and
 * the Session Timeline so the two can never drift apart. Pure functions only.
 *
 * Case-insensitive substring of: the event name and short name, parameter
 * names and short names, exact raw values, typed values (as JSON), parse
 * warnings, and the event's QA findings (rule, check, target, message; passes
 * are not searched). Findings are the results the page already computed with
 * the app's current rules; nothing is recomputed here.
 */
import type { NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { resultMatches } from "../qa/model.ts";

/** The query as matched: trimmed and lower-cased. Empty means "no search". */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** Whether the event matches the query. An empty query matches everything. */
export function eventMatches(e: NormalizedEvent, query: string, qa?: readonly QaResult[]): boolean {
  const q = normalizeQuery(query);
  if (q === "") return true;
  const has = (s: string | undefined | null) => !!s && s.toLowerCase().includes(q);
  return (
    has(e.eventName) ||
    has(e.eventShortName) ||
    e.parameters.some((p) => has(p.name) || has(p.shortName) || has(p.rawValue) || (p.value !== undefined && has(JSON.stringify(p.value)))) ||
    e.warnings.some(has) ||
    (qa ?? []).some((r) => r.status !== "pass" && resultMatches(r, q))
  );
}

/** Indexes of the parameters of `e` that match the query (to open and mark them). */
export function matchingParams(e: NormalizedEvent, query: string): number[] {
  const q = normalizeQuery(query);
  if (q === "") return [];
  const out: number[] = [];
  e.parameters.forEach((p, i) => {
    if ([p.name, p.shortName ?? "", p.rawValue, p.value === undefined ? "" : JSON.stringify(p.value)].some((s) => s.toLowerCase().includes(q))) out.push(i);
  });
  return out;
}
