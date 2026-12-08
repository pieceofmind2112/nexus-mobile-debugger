/**
 * Live Event Stream state. Pure functions only: the store, the WebSocket
 * client and the components call these, and the tests drive them directly.
 *
 * Rules:
 *  - One session at a time. Events of other sessions are ignored here.
 *  - Unique by event id. `event.created` never overwrites an event we already
 *    have (a created payload is never newer than what we hold); `event.updated`
 *    and a REST snapshot always replace (they are the latest stored version).
 *  - Newest first: device time, then arrival, then raw record order — the
 *    same order as `GET /api/sessions/:id/events?order=desc`.
 *  - Pause freezes what is displayed; events keep arriving into the state.
 *  - "Clear visible" hides ids. Nothing is deleted, here or in the agent.
 *  - Milestone 11: the page keeps at most MAX_LIVE_EVENTS events (`capStream`).
 *    The oldest are dropped from memory only and counted in `notLoaded`; they
 *    stay stored, in the Session Timeline and in exports.
 */
import type { NormalizedEvent } from "@nexus-mobile/event-engine/protocol";

export interface StreamState {
  sessionId: string | null;
  byId: ReadonlyMap<string, NormalizedEvent>;
  /** Event ids, newest first. */
  order: readonly string[];
  /** Ids hidden by "clear visible". */
  hidden: ReadonlySet<string>;
  paused: boolean;
  /** `order` at the moment of pausing (null while live). */
  frozen: readonly string[] | null;
  /** Stored events of the session older than the last REST read's window (not loaded into the page). */
  notLoaded: number;
}

/**
 * Milestone 11: most events the Live page keeps in memory. Search over 5,000
 * loaded events measured under 4 ms per keystroke (M10), and the list is
 * virtualized. Older events stay stored; the timeline reads them all.
 */
export const MAX_LIVE_EVENTS = 5000;

export const emptyStream: StreamState = {
  sessionId: null,
  byId: new Map(),
  order: [],
  hidden: new Set(),
  paused: false,
  frozen: null,
  notLoaded: 0,
};

/** Newest first. Matches the agent's `order=desc`: events without a device time come first there, so here too. */
export function compareNewestFirst(a: NormalizedEvent, b: NormalizedEvent): number {
  const ta = a.timestamps.deviceEpochMs;
  const tb = b.timestamps.deviceEpochMs;
  if (ta === null && tb !== null) return -1;
  if (ta !== null && tb === null) return 1;
  if (ta !== null && tb !== null && ta !== tb) return tb - ta;
  if (a.timestamps.received !== b.timestamps.received) return a.timestamps.received < b.timestamps.received ? 1 : -1;
  // Raw record ids grow with arrival order inside a session.
  const ra = a.capture.rawRecordIds.at(-1) ?? 0;
  const rb = b.capture.rawRecordIds.at(-1) ?? 0;
  if (ra !== rb) return rb - ra;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Switches the stream to `sessionId`, dropping what belonged to another session. Pause state is kept. */
export function selectSession(s: StreamState, sessionId: string | null): StreamState {
  if (s.sessionId === sessionId) return s;
  return { ...emptyStream, sessionId, paused: s.paused, frozen: s.paused ? [] : null };
}

/**
 * insert_only: `event.created`; replace: a REST snapshot; update: `event.updated`,
 * which replaces like a snapshot but never brings back an event the page no
 * longer holds; replay: `event.created` buffered during a resync and applied
 * after the snapshot (see `upsert`).
 */
type Mode = "insert_only" | "replace" | "update" | "replay";

function upsert(s: StreamState, events: readonly NormalizedEvent[], mode: Mode): StreamState {
  const relevant = events.filter((e) => e.sessionId === s.sessionId);
  if (relevant.length === 0) return s;
  const byId = new Map(s.byId);
  let changedOrder = false;
  let changed = false;
  // Milestone 11: when older stored events are not loaded (the REST window, or
  // dropped by the cap), an unknown event older than everything loaded is one of
  // those: the agent's page is the newest of the session in this same order.
  //  - update: ignored. Adding it would push a newer event out and count it
  //    twice; the timeline shows its latest version.
  //  - replay: a message buffered while the snapshot was read, for an event the
  //    snapshot counted in `notLoaded` without loading it. It is added and moves
  //    from `notLoaded` to the loaded events, instead of being counted twice.
  const oldest =
    (mode === "update" || mode === "replay") && s.notLoaded > 0 && s.order.length > 0 ? s.byId.get(s.order[s.order.length - 1]) : undefined;
  let recounted = 0;
  for (const e of relevant) {
    const prev = byId.get(e.id);
    if (prev && (mode === "insert_only" || mode === "replay")) continue;
    if (!prev && oldest && compareNewestFirst(e, oldest) > 0) {
      if (mode === "update") continue;
      recounted++;
    }
    byId.set(e.id, e);
    changed = true;
    if (!prev || compareNewestFirst(prev, e) !== 0) changedOrder = true;
  }
  if (!changed) return s;
  const order = changedOrder ? sortIds(byId) : s.order;
  return recounted > 0 ? { ...s, byId, order, notLoaded: Math.max(0, s.notLoaded - recounted) } : { ...s, byId, order };
}

function sortIds(byId: ReadonlyMap<string, NormalizedEvent>): string[] {
  return [...byId.values()].sort(compareNewestFirst).map((e) => e.id);
}

/** `event.created`: adds unknown events; a duplicate (e.g. replayed after a resync) is ignored. */
export function eventsCreated(s: StreamState, events: readonly NormalizedEvent[]): StreamState {
  return upsert(s, events, "insert_only");
}

/**
 * `event.created` messages buffered while a REST snapshot was read, applied
 * right after it (Milestone 11). Like `eventsCreated`, but an event the
 * snapshot counted as stored-but-not-loaded is not counted twice.
 */
export function eventsReplayed(s: StreamState, events: readonly NormalizedEvent[]): StreamState {
  return upsert(s, events, "replay");
}

/**
 * `event.updated`: the stored event changed (typed upgrade); replace it, or add
 * it if we never saw it, unless it is older than every loaded event while older
 * ones are not loaded (Milestone 11: it was dropped by the cap or never loaded).
 */
export function eventsUpdated(s: StreamState, events: readonly NormalizedEvent[]): StreamState {
  return upsert(s, events, "update");
}

/**
 * A REST read after (re)connecting. Replaces events by id and keeps events
 * the page already had that the read did not cover (older than its window).
 */
export function applySnapshot(s: StreamState, sessionId: string, events: readonly NormalizedEvent[], storedTotal: number): StreamState {
  const next = upsert(selectSession(s, sessionId), events, "replace");
  const notLoaded = Math.max(0, storedTotal - next.byId.size);
  return next.notLoaded === notLoaded ? next : { ...next, notLoaded };
}

export function pause(s: StreamState): StreamState {
  if (s.paused) return s;
  return { ...s, paused: true, frozen: s.order };
}

export function resume(s: StreamState): StreamState {
  if (!s.paused) return s;
  return { ...s, paused: false, frozen: null };
}

/** Hides everything currently displayed. Stored history is untouched; `restoreCleared` brings it back. */
export function clearVisible(s: StreamState): StreamState {
  const shown = s.frozen ?? s.order;
  if (shown.length === 0) return s;
  const hidden = new Set(s.hidden);
  for (const id of shown) hidden.add(id);
  return { ...s, hidden };
}

export function restoreCleared(s: StreamState): StreamState {
  if (s.hidden.size === 0) return s;
  return { ...s, hidden: new Set() };
}

/**
 * Milestone 11: keeps at most `max` events in memory, dropping the oldest (the
 * end of `order`) and counting them in `notLoaded`. Never drops `keep` (the
 * selected event): the next oldest goes instead. While the view is frozen
 * nothing is dropped: the frozen list is on screen and newer arrivals wait to
 * be shown; the stream is trimmed once the view is live again. Dropped ids also
 * leave `hidden`. Nothing is deleted in the agent.
 */
export function capStream(s: StreamState, keep: string | null, max = MAX_LIVE_EVENTS): StreamState {
  if (s.byId.size <= max || s.frozen) return s;
  let excess = s.byId.size - max;
  const drop = new Set<string>();
  for (let i = s.order.length - 1; i >= 0 && excess > 0; i--) {
    const id = s.order[i];
    if (id === keep) continue;
    drop.add(id);
    excess--;
  }
  if (drop.size === 0) return s;
  const byId = new Map(s.byId);
  for (const id of drop) byId.delete(id);
  let hidden = s.hidden;
  if (hidden.size > 0) {
    const next = new Set<string>();
    for (const id of hidden) if (!drop.has(id)) next.add(id);
    if (next.size !== hidden.size) hidden = next;
  }
  return { ...s, byId, order: s.order.filter((id) => !drop.has(id)), hidden, notLoaded: s.notLoaded + drop.size };
}

/** Ids on screen (before search/filters), newest first. */
export function displayedIds(s: StreamState): string[] {
  const base = s.frozen ?? s.order;
  return s.hidden.size === 0 ? [...base] : base.filter((id) => !s.hidden.has(id));
}

/** Events that arrived while paused and will appear on resume. */
export function pendingWhilePaused(s: StreamState): number {
  if (!s.frozen) return 0;
  const frozen = new Set(s.frozen);
  let n = 0;
  for (const id of s.order) if (!frozen.has(id) && !s.hidden.has(id)) n++;
  return n;
}
