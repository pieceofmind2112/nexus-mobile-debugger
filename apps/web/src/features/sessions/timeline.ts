/**
 * Session Timeline model (spec §6D). Pure functions only.
 *
 *  - Events keep the agent's order: device time, oldest first; events without
 *    a device time last (`GET /api/sessions/:id/events?order=asc`).
 *  - Rejected events go in by device time: the same clock as events.
 *  - Diagnostics have no device time, only the raw lines they are about. One
 *    is placed right after the event whose raw lines come last before its
 *    first raw line (raw record ids grow in arrival order). Diagnostics with
 *    no raw lines are listed for the session as a whole.
 *  - Nothing here infers a GA4 session: a session is one local capture.
 */
import type { EventPage, NormalizedEvent, PauseInterval, QaResult, RejectedEvent, SessionDiagnostic } from "@nexus-mobile/event-engine/protocol";
import { matchesQaFilter, resultMatches, type QaFilter } from "../qa/model.ts";

export type TimelineItem =
  | { kind: "event"; key: string; event: NormalizedEvent }
  | { kind: "rejected"; key: string; rejected: RejectedEvent }
  | { kind: "diagnostic"; key: string; diagnostic: SessionDiagnostic; afterEventId: string | null }
  /** Milestone 7: a pause of the capture. Nothing logged inside it is stored. */
  | { kind: "pause"; key: string; pause: PauseInterval };

export interface Timeline {
  items: TimelineItem[];
  /** Diagnostics not tied to any raw line. */
  sessionDiagnostics: SessionDiagnostic[];
}

const lastRaw = (e: NormalizedEvent) => Math.max(0, ...e.capture.rawRecordIds);

export function buildTimeline(events: readonly NormalizedEvent[], rejected: readonly RejectedEvent[], diagnostics: readonly SessionDiagnostic[]): Timeline {
  // 1. Events with rejected events merged in by device time (stable: a rejected event follows events of the same millisecond).
  const timed = [...rejected].filter((r) => r.device_epoch_ms !== null).sort((a, b) => (a.device_epoch_ms as number) - (b.device_epoch_ms as number));
  const untimed = rejected.filter((r) => r.device_epoch_ms === null);
  const base: TimelineItem[] = [];
  let ri = 0;
  for (const e of events) {
    const t = e.timestamps.deviceEpochMs;
    while (ri < timed.length && (t === null || (timed[ri].device_epoch_ms as number) < t)) {
      base.push({ kind: "rejected", key: `rej:${timed[ri].id}`, rejected: timed[ri] });
      ri++;
    }
    base.push({ kind: "event", key: `evt:${e.id}`, event: e });
  }
  for (; ri < timed.length; ri++) base.push({ kind: "rejected", key: `rej:${timed[ri].id}`, rejected: timed[ri] });
  for (const r of untimed) base.push({ kind: "rejected", key: `rej:${r.id}`, rejected: r });

  // 2. Diagnostics after the event whose raw lines precede theirs most closely.
  const byRaw = [...events].map((e) => ({ id: e.id, raw: lastRaw(e) })).sort((a, b) => a.raw - b.raw);
  const after = new Map<string | null, SessionDiagnostic[]>();
  const sessionDiagnostics: SessionDiagnostic[] = [];
  for (const d of diagnostics) {
    if (d.rawRecordIds.length === 0) {
      sessionDiagnostics.push(d);
      continue;
    }
    const first = Math.min(...d.rawRecordIds);
    let anchor: string | null = null;
    // Binary search: last event with raw <= first.
    let lo = 0;
    let hi = byRaw.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (byRaw[mid].raw <= first) {
        anchor = byRaw[mid].id;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    after.set(anchor, [...(after.get(anchor) ?? []), d]);
  }
  const diagItem = (d: SessionDiagnostic, afterEventId: string | null): TimelineItem => ({ kind: "diagnostic", key: `diag:${d.id}`, diagnostic: d, afterEventId });
  const items: TimelineItem[] = (after.get(null) ?? []).map((d) => diagItem(d, null));
  for (const it of base) {
    items.push(it);
    if (it.kind === "event") for (const d of after.get(it.event.id) ?? []) items.push(diagItem(d, it.event.id));
  }
  return { items, sessionDiagnostics };
}

/**
 * Milestone 7: puts each pause of the capture into the timeline as a gap band.
 * Pauses are host-clock intervals and nothing received inside one is stored, so
 * a band goes before the first event the agent received after the pause began
 * (or at the end). Rejected events and diagnostics stay where they were.
 */
export function withPauses(items: readonly TimelineItem[], pauses: readonly PauseInterval[] | undefined): TimelineItem[] {
  const list = [...(pauses ?? [])].filter((p) => Number.isFinite(Date.parse(p.startedAt))).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  if (list.length === 0) return [...items];
  const out: TimelineItem[] = [];
  let pi = 0;
  for (const it of items) {
    if (it.kind === "event") {
      const recv = Date.parse(it.event.timestamps.received);
      while (pi < list.length && Number.isFinite(recv) && recv > Date.parse(list[pi].startedAt)) {
        out.push({ kind: "pause", key: `pause:${list[pi].startedAt}`, pause: list[pi] });
        pi++;
      }
    }
    out.push(it);
  }
  for (; pi < list.length; pi++) out.push({ kind: "pause", key: `pause:${list[pi].startedAt}`, pause: list[pi] });
  return out;
}

/**
 * Case-insensitive text search inside one item: names, parameter names, exact
 * raw values, typed values, reasons, raw lines, and the event's QA findings
 * (rule, check, target, message; passes are not searched).
 */
export function itemMatches(it: TimelineItem, query: string, qa?: readonly QaResult[]): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const has = (s: string | undefined | null) => !!s && s.toLowerCase().includes(q);
  switch (it.kind) {
    case "event": {
      const e = it.event;
      return (
        has(e.eventName) ||
        has(e.eventShortName) ||
        e.parameters.some((p) => has(p.name) || has(p.shortName) || has(p.rawValue) || (p.value !== undefined && has(JSON.stringify(p.value)))) ||
        e.warnings.some(has) ||
        (qa ?? []).some((r) => r.status !== "pass" && resultMatches(r, q))
      );
    }
    case "rejected":
      return has(it.rejected.event_name) || has(it.rejected.reason) || it.rejected.evidence.some((l) => has(l.rawText));
    case "diagnostic":
      return has(it.diagnostic.code) || has(it.diagnostic.message);
    case "pause":
      return true;
  }
}

/** Indexes of the parameters of `e` that match the query (to open and mark them in the timeline). */
export function matchingParams(e: NormalizedEvent, query: string): number[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const out: number[] = [];
  e.parameters.forEach((p, i) => {
    if ([p.name, p.shortName ?? "", p.rawValue, p.value === undefined ? "" : JSON.stringify(p.value)].some((s) => s.toLowerCase().includes(q))) out.push(i);
  });
  return out;
}

export interface TimelineFilter {
  query: string;
  showRejected: boolean;
  showDiagnostics: boolean;
  /** QA results of events; rejected events and diagnostics are hidden by any value but `any`. */
  qa: QaFilter;
}

export const defaultTimelineFilter: TimelineFilter = { query: "", showRejected: true, showDiagnostics: true, qa: "any" };

export function filterTimeline(items: readonly TimelineItem[], f: TimelineFilter, qa: ReadonlyMap<string, QaResult[]> = new Map()): TimelineItem[] {
  return items.filter((it) => {
    // Pause bands are context for whatever is shown around them.
    if (it.kind === "pause") return true;
    if (it.kind === "rejected" && !f.showRejected) return false;
    if (it.kind === "diagnostic" && !f.showDiagnostics) return false;
    if (f.qa !== "any" && (it.kind !== "event" || !matchesQaFilter(qa.get(it.event.id), f.qa))) return false;
    return itemMatches(it, f.query, it.kind === "event" ? qa.get(it.event.id) : undefined);
  });
}

/** Events among the items (what a CSV export of the current view contains). */
export const eventsOf = (items: readonly TimelineItem[]) => items.flatMap((it) => (it.kind === "event" ? [it.event] : []));

/**
 * Reads every stored event of a session, oldest first, a page at a time.
 * Stops when a page comes back short or the stored total is reached.
 */
export async function loadAllEvents(fetchPage: (offset: number) => Promise<EventPage>, onProgress?: (loaded: number, total: number) => void): Promise<NormalizedEvent[]> {
  const out: NormalizedEvent[] = [];
  for (;;) {
    const page = await fetchPage(out.length);
    out.push(...page.events);
    onProgress?.(out.length, page.total);
    if (page.events.length === 0 || page.events.length < page.limit || out.length >= page.total) return out;
  }
}

/** "12 min 3 s" between two ISO times; null when the session has not ended. */
export function durationText(startIso: string, endIso: string | null): string | null {
  if (!endIso) return null;
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
