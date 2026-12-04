/** Milestone 7: the Session Timeline shows each pause as a labelled gap, placed by host receive time. */
import { describe, expect, test } from "vitest";
import type { NormalizedEvent, PauseInterval } from "@nexus-mobile/event-engine/protocol";
import { buildTimeline, defaultTimelineFilter, eventsOf, filterTimeline, withPauses } from "../src/features/sessions/timeline.ts";
import { realEvents } from "./helpers.ts";

const recvAt = (e: NormalizedEvent, iso: string): NormalizedEvent => ({ ...e, timestamps: { ...e.timestamps, received: iso } });

describe("timeline pause bands", () => {
  const [a, b, c] = realEvents().slice(0, 3);
  const evs = [recvAt(a, "2026-12-03T17:00:01.000Z"), recvAt(b, "2026-12-03T17:00:02.000Z"), recvAt(c, "2026-12-03T17:01:00.000Z")];
  const items = buildTimeline(evs, [], []).items;
  const p1: PauseInterval = { startedAt: "2026-12-03T17:00:10.000Z", endedAt: "2026-12-03T17:00:50.000Z", endReason: "resumed" };
  const p2: PauseInterval = { startedAt: "2026-12-03T17:02:00.000Z", endedAt: "2026-12-03T17:02:05.000Z", endReason: "stopped" };

  test("a band goes before the first event received after the pause began; a trailing one at the end", () => {
    const kinds = withPauses(items, [p2, p1]).map((it) => (it.kind === "event" ? it.event.id : `pause@${it.kind === "pause" ? it.pause.startedAt.slice(11, 19) : ""}`));
    expect(kinds).toEqual([evs[0].id, evs[1].id, "pause@17:00:10", evs[2].id, "pause@17:02:00"]);
  });

  test("no pauses (or an older agent without the field) leaves the timeline as it was", () => {
    expect(withPauses(items, undefined)).toEqual(items);
    expect(withPauses(items, [])).toEqual(items);
  });

  test("bands stay through search and filters, and are never exported as events", () => {
    const all = withPauses(items, [p1]);
    const filtered = filterTimeline(all, { ...defaultTimelineFilter, query: "no-such-text" });
    expect(filtered.map((it) => it.kind)).toEqual(["pause"]);
    expect(eventsOf(all)).toHaveLength(3);
  });
});
