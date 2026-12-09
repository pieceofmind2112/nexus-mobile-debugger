/**
 * Live debugger view model (Milestone 7). Pure functions only; the hero card,
 * the workbench and the tests call these.
 */
import type { NormalizedEvent, PauseInterval, QaResult, QaStatus } from "@nexus-mobile/event-engine/protocol";
import { sortForDisplay, targetText } from "../qa/model.ts";

// --- event type icon -----------------------------------------------------------

export type EventCategory = "shopping" | "screen" | "lifecycle" | "touch" | "other";

const SHOPPING = new Set([
  "add_to_cart", "remove_from_cart", "view_cart", "begin_checkout", "add_payment_info", "add_shipping_info",
  "purchase", "refund", "add_to_wishlist", "view_promotion",
]);
const LIFECYCLE = new Set(["session_start", "first_open"]);
const TOUCH = new Set(["search", "login", "sign_up"]);

/** The icon tile for an event, by its GA4 name only (decoration; says nothing about the event's validity). */
export function eventCategory(name: string): EventCategory {
  if (name.startsWith("view_item") || SHOPPING.has(name)) return "shopping";
  if (name === "screen_view") return "screen";
  if (LIFECYCLE.has(name) || name.startsWith("app_")) return "lifecycle";
  if (name.startsWith("select_") || TOUCH.has(name)) return "touch";
  return "other";
}

// --- time ----------------------------------------------------------------------

const ms = (iso: string): number => Date.parse(iso);

/** Pause intervals as [start, end) in host epoch ms; an open pause runs to `nowMs`. Unparseable entries are skipped. */
export function pauseSpans(pauses: readonly PauseInterval[] | undefined, nowMs: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const p of pauses ?? []) {
    const a = ms(p.startedAt);
    const b = p.endedAt === null ? nowMs : ms(p.endedAt);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) out.push([a, b]);
  }
  return out;
}

export interface CaptureDuration {
  /** Wall time from start to end (or now). */
  totalMs: number;
  /** Time spent paused inside that span (an open pause counts up to the end). */
  pausedMs: number;
  /** totalMs − pausedMs: what the Duration metric shows. */
  activeMs: number;
}

/** Duration of a capture excluding its pauses. Overlapping pauses are counted once; pauses are clipped to the capture. */
export function captureDuration(startedAt: string, endedAt: string | null, pauses: readonly PauseInterval[] | undefined, nowMs: number): CaptureDuration {
  const start = ms(startedAt);
  const end = endedAt === null ? nowMs : ms(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { totalMs: 0, pausedMs: 0, activeMs: 0 };
  const spans = pauseSpans(pauses, end)
    .map(([a, b]): [number, number] => [Math.max(a, start), Math.min(b, end)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let paused = 0;
  let curA = -Infinity;
  let curB = -Infinity;
  for (const [a, b] of spans) {
    if (a > curB) {
      if (curB > curA) paused += curB - curA;
      curA = a;
      curB = b;
    } else curB = Math.max(curB, b);
  }
  if (curB > curA) paused += curB - curA;
  const total = end - start;
  return { totalMs: total, pausedMs: paused, activeMs: total - paused };
}

/** 1:05:09, 4:02, 0:07. */
export function formatDuration(msTotal: number): string {
  const s = Math.max(0, Math.floor(msTotal / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

// --- event activity ------------------------------------------------------------

export interface ActivityBucket {
  /** Host epoch ms of the second's start. */
  startMs: number;
  /** Events received by the agent (host clock) in [startMs, startMs + 1000). */
  count: number;
  /** The capture was paused for at least part of this second. */
  paused: boolean;
}

/**
 * Per-second event counts for the last `seconds` seconds by host receive time
 * (`timestamps.received`), oldest first; the last bucket is the current second.
 * Device clocks are not used: they can be off, and iOS years/zones are inferred.
 */
export function activityBuckets(
  receivedIso: Iterable<string>,
  pauses: readonly PauseInterval[] | undefined,
  nowMs: number,
  seconds = 60,
): ActivityBucket[] {
  const lastStart = Math.floor(nowMs / 1000) * 1000;
  const firstStart = lastStart - (seconds - 1) * 1000;
  const buckets: ActivityBucket[] = [];
  for (let i = 0; i < seconds; i++) buckets.push({ startMs: firstStart + i * 1000, count: 0, paused: false });
  for (const iso of receivedIso) {
    const t = ms(iso);
    if (!Number.isFinite(t) || t < firstStart || t >= lastStart + 1000) continue;
    buckets[Math.floor((t - firstStart) / 1000)].count++;
  }
  for (const [a, b] of pauseSpans(pauses, nowMs)) {
    for (const bk of buckets) if (a < bk.startMs + 1000 && b > bk.startMs) bk.paused = true;
  }
  return buckets;
}

// --- QA ------------------------------------------------------------------------

/** A finding of a problem: a rule failure or a heuristic warning. Not checkable and pass are not. */
export const isFinding = (r: QaResult) => r.status === "fail" || r.status === "warning";

/** The worst finding status of an event, or null when it has none. */
export function worstFinding(results: readonly QaResult[] | undefined): Extract<QaStatus, "fail" | "warning"> | null {
  let w: "fail" | "warning" | null = null;
  for (const r of results ?? []) {
    if (r.status === "fail") return "fail";
    if (r.status === "warning") w = "warning";
  }
  return w;
}

/** Events with at least one finding (the hero's "Need attention"). */
export function countNeedingAttention(qa: ReadonlyMap<string, readonly QaResult[]>, ids?: Iterable<string>): number {
  let n = 0;
  if (ids) {
    for (const id of ids) if (worstFinding(qa.get(id))) n++;
  } else for (const rs of qa.values()) if (worstFinding(rs)) n++;
  return n;
}

export interface AttentionItem {
  event: NormalizedEvent;
  worst: "fail" | "warning";
  issues: Array<{ id: string; status: "fail" | "warning"; path: string; message: string; rule: string }>;
}

const eventTime = (e: NormalizedEvent) => e.timestamps.deviceEpochMs ?? (Number.isFinite(ms(e.timestamps.received)) ? ms(e.timestamps.received) : null);

/**
 * The Needs attention list: events with findings, newest first (the order of
 * `ids`, which is the stream's). Events logged at the same time put rule
 * failures before heuristic warnings. Each item lists its findings, failures
 * first, with the finding's own message.
 */
export function needsAttention(ids: readonly string[], byId: ReadonlyMap<string, NormalizedEvent>, qa: ReadonlyMap<string, readonly QaResult[]>): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const id of ids) {
    const e = byId.get(id);
    const rs = qa.get(id);
    const worst = worstFinding(rs);
    if (!e || !rs || !worst) continue;
    const issues = sortForDisplay(rs.filter(isFinding)).map((r) => ({ id: r.id, status: r.status as "fail" | "warning", path: targetText(r), message: r.message, rule: r.ruleLabel }));
    items.push({ event: e, worst, issues });
  }
  // Within a run of equal times, failures first (stable otherwise).
  const out: AttentionItem[] = [];
  let i = 0;
  while (i < items.length) {
    let j = i + 1;
    const t = eventTime(items[i].event);
    while (j < items.length && t !== null && eventTime(items[j].event) === t) j++;
    const run = items.slice(i, j);
    out.push(...run.filter((x) => x.worst === "fail"), ...run.filter((x) => x.worst === "warning"));
    i = j;
  }
  return out;
}

// --- hero identity (Milestone 15) -----------------------------------------------

export interface HeroIdentity {
  model: string | null;
  os: string | null;
  /** null: nothing is known (no device, no session). */
  platform: "android" | "ios" | null;
  /**
   * The selected device's name when the card shows another device's session
   * (for the "Selected device:" line); null when the card shows the selected device.
   */
  selectedOther: string | null;
}

/**
 * What the hero card's device identity (model, OS, platform) describes: the
 * shown session. The selected device's facts are used while it captures, while
 * the shown session is on it, and when no session is shown.
 */
export function heroIdentity(
  device: { id: string; platform: "android" | "ios"; model?: string | null; osVersion?: string | null } | null,
  active: { deviceId: string } | null,
  session: { device_id: string; platform: string; device_model: string | null; device_os_version: string | null } | null,
): HeroIdentity {
  const sessionPlatform = session ? (session.platform === "ios" ? "ios" : "android") : null;
  if (session && device && !active && session.device_id !== device.id) {
    return { model: session.device_model, os: session.device_os_version, platform: sessionPlatform, selectedOther: device.model || device.id };
  }
  return {
    model: device?.model ?? session?.device_model ?? null,
    os: device?.osVersion ?? session?.device_os_version ?? null,
    platform: device?.platform ?? sessionPlatform,
    selectedOther: null,
  };
}
