/**
 * Milestone 7 Live debugger view model: the hero's activity chart (per-second
 * buckets with paused seconds), Duration excluding pauses, the Needs attention
 * list and its order, the event-type icon and the "Without QA findings" filter.
 */
import { describe, expect, test } from "vitest";
import type { NormalizedEvent, PauseInterval, QaResult } from "@nexus-mobile/event-engine/protocol";
import {
  activityBuckets, captureDuration, countNeedingAttention, eventCategory, formatDuration, needsAttention, worstFinding,
} from "../src/features/live/model.ts";
import { matchesQaFilter, QA_FILTER_LABELS } from "../src/features/qa/model.ts";
import { realEvents } from "./helpers.ts";

const T0 = Date.UTC(2026, 11, 3, 17, 0, 0); // 17:00:00.000Z
const iso = (msOffset: number) => new Date(T0 + msOffset).toISOString();
const pause = (a: number, b: number | null, reason: PauseInterval["endReason"] = b === null ? null : "resumed"): PauseInterval => ({
  startedAt: iso(a), endedAt: b === null ? null : iso(b), endReason: reason,
});

function result(eventId: string, status: QaResult["status"], extra: Partial<QaResult> = {}): QaResult {
  return {
    id: `${eventId}:${status}:${extra.message ?? ""}`, eventId, eventName: "x", check: status === "warning" ? "duplicate" : "required",
    status, heuristic: status === "warning", rulePath: "events.x", ruleLabel: "x rule",
    target: { kind: "parameter", name: "item_id", index: null }, message: `${status} message`, ...extra,
  } as QaResult;
}

describe("activity chart bucketing", () => {
  test("60 one-second buckets ending with the current second, by host receive time", () => {
    const now = T0 + 59_500; // inside second 59
    const b = activityBuckets([iso(0), iso(999), iso(1000), iso(59_000), iso(59_499), iso(-1), iso(60_000), "not a time"], [], now);
    expect(b).toHaveLength(60);
    expect(b[0].startMs).toBe(T0);
    expect(b[59].startMs).toBe(T0 + 59_000);
    expect(b.map((x) => x.count).filter((n) => n > 0)).toEqual([2, 1, 2]);
    expect(b[0].count).toBe(2);
    expect(b[1].count).toBe(1);
    expect(b[59].count).toBe(2);
    expect(b.reduce((n, x) => n + x.count, 0)).toBe(5); // before the window, after now's second and garbage are left out
    expect(b.every((x) => !x.paused)).toBe(true);
  });

  test("seconds touched by a pause are marked paused; an open pause runs to now", () => {
    const now = T0 + 59_000;
    const b = activityBuckets([], [pause(10_500, 12_000), pause(50_000, null)], now);
    const paused = b.flatMap((x, i) => (x.paused ? [i] : []));
    expect(paused).toEqual([10, 11, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
    // A pause that ended before the window does not mark anything.
    expect(activityBuckets([], [pause(-120_000, -61_000)], now).some((x) => x.paused)).toBe(false);
    // The window size is a parameter.
    expect(activityBuckets([], [], now, 10)).toHaveLength(10);
  });
});

describe("duration excluding pauses", () => {
  test("running capture: wall time minus closed and open pauses", () => {
    const d = captureDuration(iso(0), null, [pause(10_000, 20_000), pause(50_000, null)], T0 + 60_000);
    expect(d).toEqual({ totalMs: 60_000, pausedMs: 20_000, activeMs: 40_000 });
    expect(formatDuration(d.activeMs)).toBe("0:40");
  });

  test("ended capture, overlapping and out-of-range pauses counted once and clipped", () => {
    const d = captureDuration(iso(0), iso(100_000), [pause(-5_000, 5_000), pause(40_000, 60_000), pause(50_000, 70_000), pause(95_000, null, null)], T0 + 999_000);
    // 0-5 s, 40-70 s, 95-100 s (open pause clipped at the end) = 40 s paused.
    expect(d).toEqual({ totalMs: 100_000, pausedMs: 40_000, activeMs: 60_000 });
  });

  test("no pauses, missing pauses (older agent), bad times", () => {
    expect(captureDuration(iso(0), null, undefined, T0 + 3_723_000).activeMs).toBe(3_723_000);
    expect(formatDuration(3_723_000)).toBe("1:02:03");
    expect(captureDuration("garbage", null, [], T0)).toEqual({ totalMs: 0, pausedMs: 0, activeMs: 0 });
    expect(captureDuration(iso(10), iso(0), [], T0)).toEqual({ totalMs: 0, pausedMs: 0, activeMs: 0 });
  });
});

describe("Needs attention", () => {
  const evs = realEvents().slice(0, 6);
  const byId = new Map(evs.map((e) => [e.id, e]));
  const withTime = (e: NormalizedEvent, t: number): NormalizedEvent => ({ ...e, timestamps: { ...e.timestamps, deviceEpochMs: t } });

  test("only events with a failure or heuristic warning; newest first as given; findings failures first with their own messages", () => {
    const [a, b, c, d] = evs;
    const qa = new Map<string, QaResult[]>([
      [a.id, [result(a.id, "pass"), result(a.id, "not_checkable")]],
      [b.id, [result(b.id, "warning", { message: "possible duplicate of evt" }), result(b.id, "fail", { message: "item_id is missing" })]],
      [c.id, [result(c.id, "warning")]],
      [d.id, []],
    ]);
    const ids = [d.id, c.id, b.id, a.id]; // stream order: newest first
    const list = needsAttention(ids, byId, qa);
    expect(list.map((x) => x.event.id)).toEqual([c.id, b.id]);
    expect(list[1].worst).toBe("fail");
    expect(list[1].issues.map((x) => [x.status, x.message])).toEqual([["fail", "item_id is missing"], ["warning", "possible duplicate of evt"]]);
    expect(list[1].issues[0].path).toBe("missing parameter item_id");
    expect(countNeedingAttention(qa)).toBe(2);
    expect(countNeedingAttention(qa, [a.id, b.id])).toBe(1);
    expect(worstFinding(qa.get(a.id))).toBeNull();
  });

  test("at the same time, errors sort before warnings; different times keep newest first", () => {
    const w1 = withTime(evs[0], 2000);
    const f1 = withTime(evs[1], 2000);
    const w2 = withTime(evs[2], 2000);
    const f0 = withTime(evs[3], 1000);
    const w0 = withTime(evs[4], 3000);
    const m = new Map([w1, f1, w2, f0, w0].map((e) => [e.id, e]));
    const qa = new Map<string, QaResult[]>([
      [w1.id, [result(w1.id, "warning")]],
      [f1.id, [result(f1.id, "fail")]],
      [w2.id, [result(w2.id, "warning")]],
      [f0.id, [result(f0.id, "fail")]],
      [w0.id, [result(w0.id, "warning")]],
    ]);
    const order = [w0.id, w1.id, f1.id, w2.id, f0.id];
    expect(needsAttention(order, m, qa).map((x) => x.event.id)).toEqual([w0.id, f1.id, w1.id, w2.id, f0.id]);
  });
});

describe("event-type icon and the status filter", () => {
  test("icon category by GA4 event name", () => {
    expect(["view_item", "view_item_list", "add_to_cart", "purchase"].map(eventCategory)).toEqual(["shopping", "shopping", "shopping", "shopping"]);
    expect(eventCategory("screen_view")).toBe("screen");
    expect(["session_start", "first_open", "app_open", "app_update"].map(eventCategory)).toEqual(["lifecycle", "lifecycle", "lifecycle", "lifecycle"]);
    expect(["select_content", "select_item", "search", "login", "sign_up"].map(eventCategory)).toEqual(["touch", "touch", "touch", "touch", "touch"]);
    expect(["custom_event", "user_engagement", "Screen_View"].map(eventCategory)).toEqual(["other", "other", "other"]);
  });

  test("'Without QA findings' keeps events with no failure and no heuristic warning", () => {
    expect(QA_FILTER_LABELS.none).toBe("Without QA findings");
    expect(matchesQaFilter(undefined, "none")).toBe(true);
    expect(matchesQaFilter([result("e", "pass"), result("e", "not_checkable")], "none")).toBe(true);
    expect(matchesQaFilter([result("e", "warning")], "none")).toBe(false);
    expect(matchesQaFilter([result("e", "fail")], "none")).toBe(false);
  });
});
