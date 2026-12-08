/**
 * Milestone 11: the Live page keeps at most MAX_LIVE_EVENTS events in memory.
 *
 * SYNTHETIC data: the 26 real events of the redacted Galaxy S21 capture,
 * repeated with new ids and device times shifted 6 minutes per copy, so a
 * stream can pass 5,000 events. Never presented as device output.
 */
import { describe, expect, test } from "vitest";
import type { NormalizedEvent } from "@nexus-mobile/event-engine/protocol";
import { applyMessage, applyMessages, applySync, capped, initialState, type AppState } from "../src/app/state.ts";
import {
  applySnapshot,
  capStream,
  clearVisible,
  displayedIds,
  emptyStream,
  eventsCreated,
  eventsUpdated,
  MAX_LIVE_EVENTS,
  pause,
  pendingWhilePaused,
  resume,
  selectSession,
  type StreamState,
} from "../src/features/live-events/stream.ts";
import { captureInfo, listing, status } from "./fixtures-state.ts";
import { msg, PKG, realEvents, typedVersion } from "./helpers.ts";

const base = realEvents("ses_a", "evt_a");
const SHIFT_MS = 6 * 60 * 1000;

/** SYNTHETIC: `n` events, oldest first, built from the real ones with new ids and shifted times. */
function synthetic(n: number, sessionId = "ses_a"): NormalizedEvent[] {
  const out: NormalizedEvent[] = [];
  for (let i = 0; i < n; i++) {
    const copy = Math.floor(i / base.length);
    const e = base[i % base.length];
    const shift = copy * SHIFT_MS;
    out.push({
      ...e,
      id: `evt_syn_${String(i).padStart(6, "0")}`,
      sessionId,
      timestamps: {
        ...e.timestamps,
        deviceEpochMs: e.timestamps.deviceEpochMs === null ? null : e.timestamps.deviceEpochMs + shift,
        received: new Date(Date.parse(e.timestamps.received) + shift).toISOString(),
      },
      capture: { ...e.capture, rawRecordIds: e.capture.rawRecordIds.map((r) => r + copy * 1000) },
    });
  }
  return out;
}

const start = selectSession(emptyStream, "ses_a");
const total = (s: StreamState) => s.byId.size + s.notLoaded;
const newestFirstIds = (xs: NormalizedEvent[]) => xs.map((e) => e.id).reverse();

describe("capStream (pure)", () => {
  const ev = synthetic(30);
  const full = eventsCreated(start, ev);

  test("under or at the cap: the same state object", () => {
    expect(capStream(full, null, 30)).toBe(full);
    expect(capStream(full, null, 100)).toBe(full);
  });

  test("drops the oldest first, keeps newest-first order, counts the dropped in notLoaded", () => {
    const s = capStream(full, null, 10);
    expect(s.byId.size).toBe(10);
    expect(s.order).toEqual(newestFirstIds(ev).slice(0, 10));
    expect([...s.byId.keys()].sort()).toEqual([...s.order].sort());
    expect(s.notLoaded).toBe(20);
    expect(total(s)).toBe(30);
  });

  test("adds to an existing notLoaded (REST window) rather than replacing it", () => {
    const s = capStream({ ...full, notLoaded: 7 }, null, 10);
    expect(s.notLoaded).toBe(27);
  });

  test("never drops the selected event, even the oldest: the next oldest goes instead", () => {
    const oldest = ev[0].id;
    const s = capStream(full, oldest, 10);
    expect(s.byId.has(oldest)).toBe(true);
    expect(s.byId.size).toBe(10);
    expect(s.order.slice(0, 9)).toEqual(newestFirstIds(ev).slice(0, 9));
    expect(s.order.at(-1)).toBe(oldest);
    expect(total(s)).toBe(30);
    // A selected event inside the kept window changes nothing.
    expect(capStream(full, ev[29].id, 10).byId.size).toBe(10);
  });

  test("while the view is frozen nothing is dropped; once live it is trimmed", () => {
    const frozen = pause(eventsCreated(start, ev.slice(0, 20)));
    const grown = eventsCreated(frozen, ev.slice(20));
    expect(capStream(grown, null, 10)).toBe(grown);
    // The frozen list on screen is untouched; the 10 new arrivals wait.
    expect(displayedIds(grown)).toEqual(newestFirstIds(ev.slice(0, 20)));
    expect(pendingWhilePaused(grown)).toBe(10);
    const unfrozen = capStream(resume(grown), null, 10);
    expect(unfrozen.byId.size).toBe(10);
    expect(unfrozen.order).toEqual(newestFirstIds(ev).slice(0, 10));
    expect(unfrozen.notLoaded).toBe(20);
  });

  test("dropped ids leave the hidden set; kept hidden ids stay hidden", () => {
    const cleared = clearVisible(eventsCreated(start, ev.slice(0, 20)));
    expect(cleared.hidden.size).toBe(20);
    const s = capStream(eventsCreated(cleared, ev.slice(20)), null, 15);
    expect(s.hidden.size).toBe(5);
    for (const id of s.hidden) expect(s.byId.has(id)).toBe(true);
    expect(displayedIds(s)).toEqual(newestFirstIds(ev.slice(20)));
  });

  test("an untouched hidden set keeps its identity", () => {
    const s = capStream(full, null, 10);
    expect(s.hidden).toBe(full.hidden);
  });
});

describe("event.updated after the cap", () => {
  const ev = synthetic(30);
  const s = capStream(eventsCreated(start, ev), null, 10);

  test("an update for a dropped event is ignored (not added back, not counted twice)", () => {
    const late = typedVersion(ev[3]);
    expect(eventsUpdated(s, [late])).toBe(s);
    expect(total(eventsUpdated(s, [late]))).toBe(30);
  });

  test("an update for a loaded event still replaces it", () => {
    const typed = typedVersion(ev[25]);
    const u = eventsUpdated(s, [typed]);
    expect(u.byId.get(typed.id)).toBe(typed);
    expect(u.order).toEqual(s.order);
  });

  test("an update for an unknown event newer than the oldest loaded one is still added (it beat its event.created)", () => {
    const newer = synthetic(31)[30];
    const u = eventsUpdated(s, [typedVersion(newer)]);
    expect(u.byId.has(newer.id)).toBe(true);
    expect(u.order[0]).toBe(newer.id);
  });

  test("with nothing older stored (notLoaded 0), an unknown older update is added as before M11", () => {
    const small = eventsCreated(start, ev.slice(10));
    expect(small.notLoaded).toBe(0);
    const u = eventsUpdated(small, [typedVersion(ev[0])]);
    expect(u.byId.has(ev[0].id)).toBe(true);
  });

  test("event.created for an unknown older event is kept and counted once (it is new to the store)", () => {
    const older = { ...ev[0], id: "evt_syn_new_old", timestamps: { ...ev[0].timestamps, deviceEpochMs: (ev[0].timestamps.deviceEpochMs ?? 0) - 1000 } };
    const c = capStream(eventsCreated(s, [older]), null, 10);
    expect(c.byId.has(older.id)).toBe(false);
    expect(total(c)).toBe(31);
  });
});

describe("in the app reducer (MAX_LIVE_EVENTS)", () => {
  const N = MAX_LIVE_EVENTS + 1200;
  const ev = synthetic(N);
  const created = ev.map((e) => msg({ type: "event.created", payload: e }));

  function live(): AppState {
    return applySync(initialState({ packageName: PKG }), {
      devices: listing(),
      capture: status([captureInfo()]),
      sessionId: "ses_a",
      page: { events: [], limit: 1000, offset: 0, order: "desc", total: 0 },
    });
  }

  test("the cap is 5,000", () => {
    expect(MAX_LIVE_EVENTS).toBe(5000);
  });

  test("a batch past the cap keeps the newest 5,000; the hero total still counts every event", () => {
    const s = applyMessages(live(), created);
    expect(s.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(s.stream.notLoaded).toBe(1200);
    expect(total(s.stream)).toBe(N);
    expect(s.stream.order[0]).toBe(ev[N - 1].id);
    expect(s.stream.order.at(-1)).toBe(ev[1200].id);
  });

  test("batched and one by one give the same stream", () => {
    const batched = applyMessages(live(), created);
    let single = live();
    for (const m of created.slice(0, 5400)) single = applyMessage(single, m);
    single = applyMessages(single, created.slice(5400));
    expect(single.stream.order).toEqual(batched.stream.order);
    expect(single.stream.notLoaded).toBe(batched.stream.notLoaded);
  });

  test("the selected event survives the cap, then goes once deselected and the next event arrives", () => {
    let s = applyMessages(live(), created.slice(0, MAX_LIVE_EVENTS));
    s = { ...s, selectedEventId: ev[0].id };
    s = applyMessages(s, created.slice(MAX_LIVE_EVENTS));
    expect(s.stream.byId.has(ev[0].id)).toBe(true);
    expect(s.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(total(s.stream)).toBe(N);
    s = { ...s, selectedEventId: null };
    s = applyMessage(s, msg({ type: "event.created", payload: synthetic(N + 1)[N] }));
    expect(s.stream.byId.has(ev[0].id)).toBe(false);
    expect(s.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(total(s.stream)).toBe(N + 1);
  });

  test("paused: grows past the cap with the frozen list intact; Resume trims it (as resumeDisplay does)", () => {
    let s = applyMessages(live(), created.slice(0, 4000));
    s = { ...s, stream: pause(s.stream) };
    const frozenIds = displayedIds(s.stream);
    s = applyMessages(s, created.slice(4000));
    expect(s.stream.byId.size).toBe(N);
    expect(displayedIds(s.stream)).toEqual(frozenIds);
    expect(pendingWhilePaused(s.stream)).toBe(N - 4000);
    s = capped({ ...s, stream: resume(s.stream) });
    expect(s.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(displayedIds(s.stream)[0]).toBe(ev[N - 1].id);
    expect(total(s.stream)).toBe(N);
  });

  test("a late event.updated for a dropped event changes nothing", () => {
    const s = applyMessages(live(), created);
    const after = applyMessage(s, msg({ type: "event.updated", payload: typedVersion(ev[5]) }));
    expect(after.stream).toBe(s.stream);
  });

  test("a resync snapshot after reconnecting: newest page applied, stream capped, total = stored", () => {
    const s = applyMessages(live(), created);
    const page = { events: [...ev].reverse().slice(0, 1000), limit: 1000, offset: 0, order: "desc" as const, total: N + 50 };
    const r = applySync(s, { devices: listing(), capture: status([captureInfo()]), sessionId: "ses_a", page });
    expect(r.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(total(r.stream)).toBe(N + 50);
  });

  test("a resync during a burst: buffered events the snapshot already counted are not counted twice", () => {
    // Stored when the snapshot is read: 3,000. The snapshot loads the newest 1,000 (2,000 not loaded).
    // Buffered while it was read: 2,000 created messages for events already stored (500 of them in the
    // page, 1,500 older than it) and 500 for new events.
    const page = { events: ev.slice(0, 3000).reverse().slice(0, 1000), limit: 1000, offset: 0, order: "desc" as const, total: 3000 };
    const buffered = [...ev.slice(500, 2500), ...ev.slice(3000, 3500)].map((e) => msg({ type: "event.created", payload: e }));
    const sync = { devices: listing(), capture: status([captureInfo()]), sessionId: "ses_a", page };
    const s = applyMessages(applySync(live(), sync), buffered, { afterSnapshot: true });
    expect(s.stream.byId.size).toBe(3000);
    expect(s.stream.notLoaded).toBe(500);
    expect(total(s.stream)).toBe(3500);
    // As live messages (M10 behaviour), the 1,500 would be counted twice.
    expect(total(applyMessages(applySync(live(), sync), buffered).stream)).toBe(5000);
  });

  test("a resync during a burst past the cap: the total is still what is stored", () => {
    const page = { events: ev.slice(0, 6000).reverse().slice(0, 1000), limit: 1000, offset: 0, order: "desc" as const, total: 6000 };
    const buffered = ev.slice(0, 6200).map((e) => msg({ type: "event.created", payload: e }));
    const s = applyMessages(applySync(live(), { devices: listing(), capture: status([captureInfo()]), sessionId: "ses_a", page }), buffered, { afterSnapshot: true });
    expect(s.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(total(s.stream)).toBe(6200);
    expect(s.stream.order[0]).toBe(ev[6199].id);
  });

  test("applySnapshot alone may leave more than the cap; the reducer's capped() trims it", () => {
    const big = eventsCreated(start, ev);
    const snap = applySnapshot(big, "ses_a", [], N);
    expect(snap.byId.size).toBe(N);
    const s = capped({ ...live(), stream: snap });
    expect(s.stream.byId.size).toBe(MAX_LIVE_EVENTS);
    expect(total(s.stream)).toBe(N);
  });
});
