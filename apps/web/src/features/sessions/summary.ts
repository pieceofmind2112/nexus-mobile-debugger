/**
 * Milestone 11: the one-line session summary above the Session Timeline, and
 * the diagnostics heading. The full grid of facts is behind "Details".
 */
import type { SessionDetail, SessionDiagnostic } from "@nexus-mobile/event-engine/protocol";
import { captureDuration, formatDuration } from "../live/model.ts";
import { formatLocal } from "./history.ts";

export interface SummaryPart {
  label: string;
  text: string;
  title?: string;
}

/** "Android 15" rather than "android Android 15"; the platform alone when the version is unknown. */
export function osText(platform: string, osVersion: string | null | undefined): string {
  if (!osVersion) return platform;
  return osVersion.toLowerCase().startsWith(platform.toLowerCase()) ? osVersion : `${platform} ${osVersion}`;
}

const n = (x: number) => x.toLocaleString("en-US");
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

/** "Dec 3, 08:12 PM": the start without year and seconds (the full time is the title, and in Details). */
export function shortLocal(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * Device · app version · start · captured time · events · pauses, as short
 * labelled texts. Rejected and diagnostics counts are on the toolbar's
 * checkboxes, so they are not repeated here.
 */
export function summaryParts(s: SessionDetail): SummaryPart[] {
  const pauses = s.pauses ?? [];
  const d = s.ended_at ? captureDuration(s.started_at, s.ended_at, pauses, Date.parse(s.ended_at)) : null;
  return [
    { label: "Device", text: `${s.device_model ?? "unknown model"} · ${osText(s.platform, s.device_os_version)}`, title: s.device_id },
    { label: "App version", text: s.app_version ? `${s.app_version}${s.app_version_code ? ` (${s.app_version_code})` : ""}` : "unknown version" },
    { label: "Capture start", text: shortLocal(s.started_at), title: `${formatLocal(s.started_at)} (${s.started_at})` },
    {
      label: "Captured time",
      text: d ? `${formatDuration(d.activeMs)} captured${d.pausedMs > 0 ? ` (${formatDuration(d.pausedMs)} paused)` : ""}` : "still capturing",
      title: "Duration excluding pauses",
    },
    { label: "Events", text: plural(s.event_count, "event"), title: `${n(s.rejected_count)} rejected · ${plural(s.diagnostic_count, "diagnostic")} · ${n(s.raw_count)} raw lines` },
    { label: "Pauses", text: pauses.length === 0 ? "no pauses" : plural(pauses.length, "pause") },
  ];
}

/** "3 · 1 warning", "10 · 4 warnings · 1 error": shown with the diagnostics heading at all times. */
export function diagnosticsCount(ds: readonly SessionDiagnostic[]): string {
  const warnings = ds.filter((d) => d.severity === "warning").length;
  const errors = ds.filter((d) => d.severity === "error").length;
  return [n(ds.length), ...(warnings ? [plural(warnings, "warning")] : []), ...(errors ? [plural(errors, "error")] : [])].join(" · ");
}

/** The diagnostics list shows about this many lines before it scrolls on its own. */
export const DIAGNOSTICS_VISIBLE_LINES = 3;
