import { describe, expect, test } from "vitest";
import {
  applySnapshot,
  clearVisible,
  compareNewestFirst,
  displayedIds,
  emptyStream,
  eventsCreated,
  eventsUpdated,
  pause,
  pendingWhilePaused,
  restoreCleared,
  resume,
  selectSession,
} from "../src/features/live-events/stream.ts";
import { realEvents, typedVersion } from "./helpers.ts";

const events = realEvents("ses_a");
const start = selectSession(emptyStream, "ses_a");
const ids = (xs: { id: string }[]) => xs.map((e) => e.id);
const newestFirst = ids([...events].reverse());

describe("ordering and de-duplication", () => {
  test("newest first by device time, whatever the arrival order", () => {
    const shuffled = [events[5], events[0], events[25], events[12], ...events];
    const s = eventsCreated(start, shuffled);
    expect(s.order).toEqual(newestFirst);
    expect(s.byId.size).toBe(26);
  });

  test("ties on device time fall back to arrival, then raw record order", () => {
    const a = { ...events[0], id: "x1", timestamps: { ...events[0].timestamps, received: "2026-12-03T17:00:00.000Z" } };
    const b = { ...events[0], id: "x2", timestamps: { ...events[0].timestamps, received: "2026-12-03T17:00:01.000Z" } };
    expect(compareNewestFirst(a, b)).toBeGreaterThan(0);
    const c = { ...a, id: "x3", capture: { ...a.capture, rawRecordIds: [1000] } };
    expect(compareNewestFirst(a, c)).toBeGreaterThan(0);
  });

  test("event.created never overwrites; event.updated replaces in place", () => {
    const typed = typedVersion(events[3]);
    let s = eventsCreated(start, events);
    s = eventsUpdated(s, [typed]);
    expect(s.byId.get(typed.id)).toBe(typed);
    // A replayed created (e.g. buffered during a resync) must not downgrade the typed version.
    s = eventsCreated(s, [events[3]]);
    expect(s.byId.get(typed.id)).toBe(typed);
    expect(s.order).toEqual(newestFirst);
  });

  test("events of another session are ignored", () => {
    const other = realEvents("ses_b", "evt_b");
    expect(eventsCreated(start, other)).toBe(start);
  });

  test("no change returns the same state object (no re-render)", () => {
    const s = eventsCreated(start, events);
    expect(eventsCreated(s, events)).toBe(s);
  });
});

describe("reconnect merge", () => {
  test("a REST snapshot after reconnect fills the gap without duplicates", () => {
    // Before the drop the page had the first 10; while disconnected 16 more were stored.
    const before = eventsCreated(start, events.slice(0, 10));
    const after = applySnapshot(before, "ses_a", [...events].reverse(), 26);
    expect(after.order).toEqual(newestFirst);
    expect(after.byId.size).toBe(26);
    expect(after.notLoaded).toBe(0);
  });

  test("snapshot, then messages buffered during it, replayed in order: nothing lost, nothing doubled", () => {
    const typed = typedVersion(events[20]);
    let s = applySnapshot(start, "ses_a", events.slice(0, 22).reverse(), 22);
    // Buffered: a created that the snapshot already had, the upgrade of #20, and genuinely new events.
    s = eventsCreated(s, [events[21]]);
    s = eventsUpdated(s, [typed]);
    s = eventsCreated(s, events.slice(22));
    expect(s.order).toEqual(newestFirst);
    expect(s.byId.get(typed.id)).toBe(typed);
  });

  test("a snapshot keeps events the page already had beyond its window, and reports what was not loaded", () => {
    const page = [...events].reverse().slice(0, 5); // newest 5 of 26 stored
    const s = applySnapshot(start, "ses_a", page, 26);
    expect(s.byId.size).toBe(5);
    expect(s.notLoaded).toBe(21);
    const withOlder = applySnapshot(eventsCreated(start, events.slice(0, 3)), "ses_a", page, 26);
    expect(withOlder.byId.size).toBe(8);
    expect(withOlder.notLoaded).toBe(18);
  });

  test("a snapshot for another session switches the stream and drops the old session", () => {
    const b = realEvents("ses_b", "evt_b");
    const s = applySnapshot(eventsCreated(start, events), "ses_b", b, b.length);
    expect(s.sessionId).toBe("ses_b");
    expect([...s.byId.keys()].every((id) => id.startsWith("evt_b"))).toBe(true);
  });
});

describe("pause and clear", () => {
  test("pause freezes the display while events keep arriving; resume shows them", () => {
    let s = eventsCreated(start, events.slice(0, 10));
    s = pause(s);
    s = eventsCreated(s, events.slice(10));
    expect(displayedIds(s)).toEqual(ids(events.slice(0, 10).reverse()));
    expect(pendingWhilePaused(s)).toBe(16);
    expect(s.byId.size).toBe(26); // received, just not shown
    s = resume(s);
    expect(displayedIds(s)).toEqual(newestFirst);
    expect(pendingWhilePaused(s)).toBe(0);
  });

  test("updates to a displayed event show while paused, without reordering the frozen list", () => {
    let s = pause(eventsCreated(start, events));
    const typed = typedVersion(events[0]);
    s = eventsUpdated(s, [typed]);
    expect(displayedIds(s)).toEqual(newestFirst);
    expect(s.byId.get(events[0].id)).toBe(typed);
  });

  test("clear visible hides what is shown, deletes nothing, and new events still appear", () => {
    let s = eventsCreated(start, events.slice(0, 10));
    s = clearVisible(s);
    expect(displayedIds(s)).toEqual([]);
    expect(s.byId.size).toBe(10);
    s = eventsCreated(s, events.slice(10, 12));
    expect(displayedIds(s)).toEqual(ids([events[11], events[10]]));
    s = restoreCleared(s);
    expect(displayedIds(s)).toHaveLength(12);
  });

  test("clear while paused clears the frozen view; events that arrived meanwhile appear on resume", () => {
    let s = pause(eventsCreated(start, events.slice(0, 5)));
    s = eventsCreated(s, events.slice(5, 8));
    s = clearVisible(s);
    expect(displayedIds(s)).toEqual([]);
    expect(pendingWhilePaused(s)).toBe(3);
    s = resume(s);
    expect(displayedIds(s)).toEqual(ids(events.slice(5, 8).reverse()));
  });

  test("cleared ids stay hidden after a reconnect snapshot", () => {
    let s = clearVisible(eventsCreated(start, events.slice(0, 10)));
    s = applySnapshot(s, "ses_a", [...events].reverse(), 26);
    expect(displayedIds(s)).toEqual(ids(events.slice(10).reverse()));
  });
});
