/**
 * Session Timeline model. Events are real (redacted Galaxy S21 fixture); the
 * rejected events and diagnostics are built here to test placement.
 */
import { describe, expect, test } from "vitest";
import type { EventPage, NormalizedEvent, RejectedEvent, SessionDiagnostic } from "@nexus-mobile/event-engine/protocol";
import { buildTimeline, defaultTimelineFilter, durationText, eventsOf, filterTimeline, itemMatches, loadAllEvents, matchingParams } from "../src/features/sessions/timeline.ts";
import { realEvents, syntheticPurchase } from "./helpers.ts";

const events = realEvents(); // already oldest first, as the agent returns order=asc

function rejected(id: string, epoch: number | null): RejectedEvent {
  return {
    id, capture_session_id: "ses_a", event_name: "age-requested", reason: "Invalid public event name. Event will not be logged (FE)", app_identifier: "com.chickfila.play",
    device_timestamp: null, device_epoch_ms: epoch, received_timestamp: "2026-12-03T17:16:00.000Z", parser_version: "1.0.0",
    evidence: [{ rawRecordId: 162, rawText: "E FA      : Invalid public event name. Event will not be logged (FE): age-requested" }],
  };
}
function diag(id: string, rawRecordIds: number[]): SessionDiagnostic {
  return { id, capture_session_id: "ses_a", source: "parser", code: "x_code", severity: "warning", message: `message ${id}`, created_at: "2026-12-03T17:16:00.000Z", rawRecordIds };
}

describe("buildTimeline", () => {
  test("events keep the agent's order", () => {
    const t = buildTimeline(events, [], []);
    expect(eventsOf(t.items).map((e) => e.id)).toEqual(events.map((e) => e.id));
  });

  test("rejected events go in by device time; untimed ones last", () => {
    const mid = events[5].timestamps.deviceEpochMs!;
    const t = buildTimeline(events, [rejected("rej_late", events.at(-1)!.timestamps.deviceEpochMs! + 1), rejected("rej_mid", mid), rejected("rej_none", null), rejected("rej_first", 0)], []);
    const keys = t.items.map((i) => i.key);
    expect(keys[0]).toBe("rej:rej_first");
    // Same millisecond as events[5]: after it.
    expect(keys.indexOf("rej:rej_mid")).toBe(keys.indexOf(`evt:${events[5].id}`) + 1 + events.slice(6).filter((e) => e.timestamps.deviceEpochMs === mid).length);
    expect(keys.slice(-2)).toEqual(["rej:rej_late", "rej:rej_none"]);
  });

  test("diagnostics follow the event whose raw lines precede theirs; those without lines are session-level", () => {
    const e3 = events[3];
    const after3 = Math.max(...e3.capture.rawRecordIds) + 1;
    const before = Math.min(...events[0].capture.rawRecordIds) - 1;
    const t = buildTimeline(events, [], [diag("diag_a", [after3, after3 + 1]), diag("diag_b", [Math.max(1, before)]), diag("diag_c", [])]);
    const keys = t.items.map((i) => i.key);
    expect(keys.indexOf("diag:diag_a")).toBe(keys.indexOf(`evt:${e3.id}`) + 1);
    expect(t.items.find((i) => i.key === "diag:diag_a")).toMatchObject({ afterEventId: e3.id });
    expect(keys[0]).toBe("diag:diag_b");
    expect(t.sessionDiagnostics.map((d) => d.id)).toEqual(["diag_c"]);
  });

  test("does not invent a GA4 session: items only carry what was captured", () => {
    const t = buildTimeline(events, [], []);
    expect(JSON.stringify(t)).not.toContain("gaSession");
  });
});

describe("search within a session", () => {
  const t = buildTimeline([...events, syntheticPurchase(events[0])], [rejected("rej_1", null)], [diag("diag_1", [])]);

  test("matches event names, parameter names, exact raw values and typed values, case-insensitively", () => {
    const ev = (q: string) => eventsOf(filterTimeline(t.items, { ...defaultTimelineFilter, query: q })).map((e) => e.eventName);
    expect(ev("SCREEN_VIEW")).toContain("screen_view");
    expect(ev("engagement_time_msec")).toEqual(events.filter((e) => e.parameters.some((p) => p.name === "engagement_time_msec")).map((e) => e.eventName));
    expect(ev("UnityPlayerActivity").length).toBeGreaterThan(0);
    expect(ev("SKU-200")).toEqual(["purchase"]); // inside the SYNTHETIC nested items value
    expect(ev("no-such-text-anywhere")).toEqual([]);
  });

  test("rejected events and diagnostics are searchable and can be hidden", () => {
    expect(filterTimeline(t.items, { ...defaultTimelineFilter, query: "will not be logged" }).map((i) => i.kind)).toEqual(["rejected"]);
    expect(itemMatches(t.items.find((i) => i.kind === "rejected")!, "will not be logged")).toBe(true);
    expect(filterTimeline(t.items, { query: "", showRejected: false, showDiagnostics: false, qa: "any" }).every((i) => i.kind === "event")).toBe(true);
  });

  test("matchingParams marks which parameters matched", () => {
    const e = events.find((x) => x.parameters.some((p) => p.name === "ga_screen_class"))!;
    const idx = matchingParams(e, "screen_class");
    expect(idx.map((i) => e.parameters[i].name)).toEqual(["ga_screen_class"]);
    expect(matchingParams(e, "  ")).toEqual([]);
  });
});

describe("loading a whole session", () => {
  test("reads every page until the stored total", async () => {
    const all: NormalizedEvent[] = Array.from({ length: 2503 }, (_, i) => ({ ...events[i % events.length], id: `evt_${i}` }));
    const offsets: number[] = [];
    const progress: number[] = [];
    const got = await loadAllEvents(
      async (offset): Promise<EventPage> => {
        offsets.push(offset);
        return { events: all.slice(offset, offset + 1000), limit: 1000, offset, order: "asc", total: all.length };
      },
      (n) => progress.push(n),
    );
    expect(got.map((e) => e.id)).toEqual(all.map((e) => e.id));
    expect(offsets).toEqual([0, 1000, 2000]);
    expect(progress).toEqual([1000, 2000, 2503]);
  });

  test("stops on an empty page even if the total says more (events deleted meanwhile)", async () => {
    let calls = 0;
    const got = await loadAllEvents(async (offset) => (calls++, { events: offset === 0 ? events : [], limit: 1000, offset, order: "asc", total: 9999 }));
    expect(got).toHaveLength(events.length);
    expect(calls).toBe(1);
  });
});

test("durationText", () => {
  expect(durationText("2026-12-03T17:00:00.000Z", null)).toBeNull();
  expect(durationText("2026-12-03T17:00:00.000Z", "2026-12-03T17:00:42.400Z")).toBe("42 s");
  expect(durationText("2026-12-03T17:00:00.000Z", "2026-12-03T17:12:03.000Z")).toBe("12 min 3 s");
  expect(durationText("2026-12-03T17:00:00.000Z", "2026-12-03T19:05:00.000Z")).toBe("2 h 5 min");
  expect(durationText("2026-12-03T17:00:00.000Z", "2026-12-03T16:00:00.000Z")).toBeNull();
});
