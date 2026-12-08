/**
 * Saved events and saved runs (Milestone 12): the pure parts of the pages,
 * so they can be tested without a browser.
 */
import {
  DIFF_KIND_LABELS,
  DIFF_KINDS,
  SessionSavedDetailsSchema,
  VOLATILE_PARAMETERS,
  type DiffKind,
  type RunComparison,
  type RunDifference,
  type SavedInSession,
  type SavedRunWithSession,
  type SessionSummary,
} from "@nexus-mobile/event-engine/protocol";

/** What a delete would remove besides the capture itself, from a 409 session_saved answer. Null if it is not one. */
export function savedFromError(code: string, details: unknown): SavedInSession[] | null {
  if (code !== "session_saved") return null;
  const parsed = SessionSavedDetailsSchema.safeParse(details);
  return parsed.success ? parsed.data.saved : [];
}

/** What is saved in one listed session, from its summary (null: nothing). */
export function savedInSummary(s: Pick<SessionSummary, "id" | "saved_run" | "saved_event_count">): SavedInSession | null {
  const runName = s.saved_run?.name ?? null;
  const savedEvents = s.saved_event_count ?? 0;
  return runName !== null || savedEvents > 0 ? { sessionId: s.id, runName, savedEvents } : null;
}

/** One sentence naming what is saved, for a delete confirmation. */
export function savedText(saved: readonly SavedInSession[]): string {
  const runs = saved.filter((s) => s.runName !== null);
  const events = saved.reduce((n, s) => n + s.savedEvents, 0);
  const parts: string[] = [];
  if (runs.length === 1) parts.push(`the saved run “${runs[0].runName}”`);
  else if (runs.length > 1) parts.push(`${runs.length} saved runs`);
  if (events > 0) parts.push(`${events} saved event${events === 1 ? "" : "s"}`);
  return parts.length === 0 ? "" : `This also removes ${parts.join(" and ")}.`;
}

/** Runs grouped by app (newest saved first inside each), with each app's baseline. */
export function runsByApp(runs: readonly SavedRunWithSession[]): Array<{ app: string; baseline: SavedRunWithSession | null; runs: SavedRunWithSession[] }> {
  const groups = new Map<string, SavedRunWithSession[]>();
  for (const r of runs) groups.set(r.appIdentifier, [...(groups.get(r.appIdentifier) ?? []), r]);
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([app, list]) => ({ app, baseline: list.find((r) => r.isBaseline) ?? null, runs: list }));
}

/** Why "Compare with baseline" is not available for this run (null: it is). */
export function compareBlocked(run: Pick<SavedRunWithSession, "id" | "isBaseline">, baseline: Pick<SavedRunWithSession, "id"> | null): string | null {
  if (!baseline) return "Choose a baseline for this app first (Use as baseline on another run).";
  if (run.isBaseline || run.id === baseline.id) return "This run is the baseline.";
  return null;
}

/** The comparison's differences of the chosen kinds (all when none is chosen). */
export function filterDifferences(c: RunComparison, kinds: ReadonlySet<DiffKind>): RunDifference[] {
  return kinds.size === 0 ? c.differences : c.differences.filter((d) => kinds.has(d.kind));
}

/** "3 missing events · 1 changed value" (kinds with a count only); "No differences" when empty. */
export function countsText(c: RunComparison): string {
  const parts = DIFF_KINDS.filter((k) => (c.counts[k] ?? 0) > 0).map((k) => `${c.counts[k]} × ${DIFF_KIND_LABELS[k].toLowerCase()}`);
  return parts.length === 0 ? "No differences" : parts.join(" · ");
}

export const VOLATILE_TEXT = VOLATILE_PARAMETERS.map((v) => `${v.name} (${v.shortName})`).join(", ");

export const DIFF_TONE: Record<DiffKind, "error" | "warn" | "info" | "ok"> = {
  missing_event: "error",
  added_event: "info",
  missing_parameter: "error",
  added_parameter: "info",
  changed_value: "warn",
  changed_type: "warn",
  finding_added: "error",
  finding_resolved: "ok",
};
