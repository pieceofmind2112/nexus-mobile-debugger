/** Data & settings page: retention form and confirmation logic. Pure, tested. */
import { RetentionSettingsSchema, type RetentionPreview, type RetentionSettings } from "@nexus-mobile/event-engine/protocol";
import { plural } from "../../lib/plural.ts";

export interface RetentionForm {
  enabled: boolean;
  maxAgeDays: string;
  maxSessions: string;
  maxDataMiB: string;
}

type LimitField = "maxAgeDays" | "maxSessions" | "maxDataMiB";

export const formFromSettings = (s: RetentionSettings): RetentionForm => ({
  enabled: s.enabled,
  maxAgeDays: s.maxAgeDays === null ? "" : String(s.maxAgeDays),
  maxSessions: s.maxSessions === null ? "" : String(s.maxSessions),
  maxDataMiB: s.maxDataMiB === null ? "" : String(s.maxDataMiB),
});

const LIMITS: Record<LimitField, { label: string; max: number }> = {
  maxAgeDays: { label: "Age", max: 3650 },
  maxSessions: { label: "Session count", max: 100_000 },
  maxDataMiB: { label: "Stored capture data", max: 1_000_000 },
};

/** Empty field: no limit. Anything else must be a whole number in range; nothing is guessed or rounded. */
export function settingsFromForm(f: RetentionForm): { ok: true; settings: RetentionSettings } | { ok: false; errors: Partial<Record<LimitField | "enabled", string>> } {
  const errors: Partial<Record<LimitField | "enabled", string>> = {};
  const out: Record<LimitField, number | null> = { maxAgeDays: null, maxSessions: null, maxDataMiB: null };
  for (const k of Object.keys(LIMITS) as LimitField[]) {
    const raw = f[k].trim();
    if (raw === "") continue;
    if (!/^\d+$/.test(raw)) {
      errors[k] = `${LIMITS[k].label}: a whole number, or empty for no limit`;
      continue;
    }
    const n = Number(raw);
    if (n < 1 || n > LIMITS[k].max) errors[k] = `${LIMITS[k].label}: 1 to ${LIMITS[k].max.toLocaleString()}`;
    else out[k] = n;
  }
  if (f.enabled && out.maxAgeDays === null && out.maxSessions === null && out.maxDataMiB === null && Object.keys(errors).length === 0) {
    errors.enabled = "Automatic runs need at least one limit.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = RetentionSettingsSchema.safeParse({ enabled: f.enabled, ...out });
  return parsed.success ? { ok: true, settings: parsed.data } : { ok: false, errors: { enabled: parsed.error.message } };
}

export const sameSettings = (a: RetentionSettings, b: RetentionSettings) =>
  a.enabled === b.enabled && a.maxAgeDays === b.maxAgeDays && a.maxSessions === b.maxSessions && a.maxDataMiB === b.maxDataMiB;

export function formatBytes(n: number | null): string {
  if (n === null) return "unknown";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

/** One line saying what a run with these settings would do now. */
export function previewSummary(p: RetentionPreview): string {
  const { settings: s, totals: t } = p;
  if (s.maxAgeDays === null && s.maxSessions === null && s.maxDataMiB === null) return "No limit is set: retention deletes nothing.";
  const active = p.skippedActive.length;
  const saved = p.skippedSaved?.length ?? 0;
  if (p.candidates.length === 0) {
    const kept = [
      active ? `${active} capturing session${active === 1 ? " matches a limit and is" : "s match a limit and are"} kept regardless` : "",
      saved ? `${saved} saved session${saved === 1 ? " matches a limit and is" : "s match a limit and are"} kept regardless` : "",
    ].filter(Boolean);
    // Sessions kept regardless are over a limit: do not call them "within the limits".
    if (kept.length > 0) return `Nothing to delete now: ${kept.join("; ")}, and the others are within the limits.`;
    return `Nothing to delete now: all ${t.sessions} session${t.sessions === 1 ? "" : "s"} are within the limits.`;
  }
  return (
    `A run now deletes ${p.candidates.length} of ${plural(t.sessions, "session")} (${plural(t.deleteEvents, "event")}, ${plural(t.deleteRawLines, "raw line")}, ${formatBytes(t.deleteDataBytes)} of capture data) ` +
    `and keeps ${t.keptSessions}.` +
    (active ? ` ${active} capturing session${active === 1 ? " matches" : "s match"} a limit and ${active === 1 ? "is" : "are"} kept.` : "") +
    (saved ? ` ${saved} session${saved === 1 ? " that matches" : "s that match"} a limit ${saved === 1 ? "is" : "are"} kept because ${saved === 1 ? "it holds" : "they hold"} a saved run or saved events.` : "")
  );
}

export const reasonText = { age: "older than the age limit", count: "beyond the session count", size: "over the data limit" } as const;

export const DELETE_ALL_PHRASE = "delete all local data";
export const deleteAllConfirmed = (typed: string) => typed.trim().toLowerCase() === DELETE_ALL_PHRASE;
