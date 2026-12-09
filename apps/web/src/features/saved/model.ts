/**
 * Saved events and saved runs (Milestone 12): the pure parts of the pages,
 * so they can be tested without a browser.
 */
import {
  MAX_ALIGNMENT_CELLS,
  DIFF_KIND_LABELS,
  DIFF_KINDS,
  SessionSavedDetailsSchema,
  VOLATILE_PARAMETERS,
  type AlignedRow,
  type AppVersion,
  type DiffKind,
  type RunComparison,
  type RunDifference,
  type SavedInSession,
  type SavedRun,
  type SavedRunWithSession,
  type SessionSummary,
} from "@nexus-mobile/event-engine/protocol";
import { href } from "../../app/route.ts";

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

/**
 * Milestone 16: the runs "Compare with…" offers for this run: the app's other
 * runs, the baseline first, then newest saved first.
 */
export function compareTargets<T extends Pick<SavedRunWithSession, "id" | "isBaseline" | "savedAt">>(run: Pick<T, "id">, appRuns: readonly T[]): T[] {
  return appRuns
    .filter((r) => r.id !== run.id)
    .sort((a, b) => Number(b.isBaseline) - Number(a.isBaseline) || (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Why "Compare with baseline" is not available for this run (null: it is). */
export function compareBlocked(run: Pick<SavedRunWithSession, "id" | "isBaseline">, baseline: Pick<SavedRunWithSession, "id"> | null): string | null {
  if (!baseline) return "Choose a baseline for this app first (Use as baseline on another run).";
  if (run.isBaseline || run.id === baseline.id) return "This run is the baseline.";
  return null;
}

/** The comparison's differences of the chosen kinds (all when none is chosen), optionally without the ones that follow the app version. */
export function filterDifferences(c: RunComparison, kinds: ReadonlySet<DiffKind>, opts: { hideVersionLinked?: boolean } = {}): RunDifference[] {
  return c.differences.filter((d) => (kinds.size === 0 || kinds.has(d.kind)) && !(opts.hideVersionLinked && d.versionLinked));
}

// --- Milestone 13: versions, links, the aligned view ---------------------------------

/** `2027.1.0 (425)`; `unknown` when neither is known. */
export function versionText(v: AppVersion): string {
  if (v.version === null && v.versionCode === null) return "unknown";
  if (v.versionCode === null) return v.version!;
  return v.version === null ? `unknown (${v.versionCode})` : `${v.version} (${v.versionCode})`;
}

/**
 * Milestone 16: what the other run of a comparison is called. "baseline" when
 * it is the app's baseline, "reference" when it is any other run of the app.
 */
export type RefWord = "baseline" | "reference";

export const capitalize = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** The page's wording for the reference run, and the Swap target. */
export function referenceWording(r: { run: Pick<SavedRun, "id" | "name">; baseline: Pick<SavedRun, "id" | "name" | "isBaseline"> }): {
  word: RefWord;
  title: string;
  swapHref: string;
} {
  const word: RefWord = r.baseline.isBaseline ? "baseline" : "reference";
  return {
    word,
    title: word === "baseline" ? `${r.run.name} vs baseline` : `“${r.run.name}” vs “${r.baseline.name}”`,
    swapHref: href.compare(r.baseline.id, r.run.id),
  };
}

/** The version banner's text, or null when the runs are on the same app version (as far as both are known). */
export function versionBanner(c: Pick<RunComparison, "versions" | "versionLinked">, word: RefWord = "baseline"): { title: string; detail: string | null } | null {
  if (!c.versions.differ) return null;
  return {
    title: `Different app versions: ${word} ${versionText(c.versions.baseline)}, this run ${versionText(c.versions.run)}.`,
    detail:
      c.versionLinked > 0
        ? `${c.versionLinked} change${c.versionLinked === 1 ? " follows" : "s follow"} the version (a value going from the ${word}'s version to this run's); ${c.versionLinked === 1 ? "it is" : "they are"} marked “version”.`
        : null,
  };
}

/** The Event cell: the key, and the baseline's occurrence when the pair's occurrences differ (`screen_view #2 · baseline #3`). */
export function keyText(d: Pick<RunDifference, "key" | "baselineOccurrence" | "runOccurrence">, word: RefWord = "baseline"): string {
  return d.baselineOccurrence !== null && d.runOccurrence !== null && d.baselineOccurrence !== d.runOccurrence ? `${d.key} · ${word} #${d.baselineOccurrence}` : d.key;
}

/** Links to the event on each side that has one, each in its own run's timeline. */
export function differenceLinks(
  d: Pick<RunDifference, "baselineEventId" | "runEventId">,
  runSessionId: string,
  baselineSessionId: string,
  word: RefWord = "baseline",
): Array<{ side: "run" | "baseline"; label: string; href: string; title: string }> {
  const out: Array<{ side: "run" | "baseline"; label: string; href: string; title: string }> = [];
  if (d.runEventId) out.push({ side: "run", label: "Run", href: href.session(runSessionId, d.runEventId), title: "Open in this run's timeline" });
  if (d.baselineEventId) out.push({ side: "baseline", label: capitalize(word), href: href.session(baselineSessionId, d.baselineEventId), title: `Open in the ${word}'s timeline` });
  return out;
}

/** A parameter change that could be silenced by listing the parameter as volatile for the app. */
export function canTreatAsVolatile(d: Pick<RunDifference, "kind" | "volatile" | "parameter">): d is Pick<RunDifference, "kind" | "volatile"> & { parameter: string } {
  return (d.kind === "changed_value" || d.kind === "changed_type") && !d.volatile && d.parameter !== null;
}

/**
 * The middle marker of an aligned row: `=` no differences, `≠ 3`, `−` only the
 * baseline has it, `+` only the run, `↕` a moved pair (`↕ ≠ 2` with 2 other differences).
 */
export function alignedMarker(r: Pick<AlignedRow, "baselineEventId" | "runEventId" | "differences"> & Partial<Pick<AlignedRow, "moved" | "movedFrom">>): {
  text: string;
  tone: "ok" | "warn" | "error" | "info";
  label: string;
} {
  if (r.runEventId === null) return { text: "−", tone: "error", label: "missing in this run" };
  if (r.baselineEventId === null) return { text: "+", tone: "info", label: "added in this run" };
  if (r.moved) {
    // The moved_event difference is one of the row's differences.
    const other = Math.max(0, r.differences - 1);
    const from = r.movedFrom === null || r.movedFrom === undefined ? "" : `, moved from row ${r.movedFrom + 1}`;
    return other === 0
      ? { text: "↕", tone: "info", label: `moved, no other differences${from}` }
      : { text: `↕ ≠ ${other}`, tone: "warn", label: `moved, ${other} other difference${other === 1 ? "" : "s"}${from}` };
  }
  return r.differences === 0
    ? { text: "=", tone: "ok", label: "no differences" }
    : { text: `≠ ${r.differences}`, tone: "warn", label: `${r.differences} difference${r.differences === 1 ? "" : "s"}` };
}

export function filterAligned(rows: readonly AlignedRow[], onlyDifferences: boolean): readonly AlignedRow[] {
  return onlyDifferences ? rows.filter((r) => r.differences > 0) : rows;
}

/** `+12.4 s` since the run's first event. */
export function offsetText(ms: number | null): string {
  if (ms === null) return "";
  return ms < 60_000 ? `+${(ms / 1000).toFixed(1)} s` : `+${Math.floor(ms / 60_000)} min ${((ms % 60_000) / 1000).toFixed(0)} s`;
}

/** How the events were paired, for the note under the counts. */
export function matchNote(c: Pick<RunComparison, "match" | "alignment">): string {
  if (c.match === "occurrence")
    return "Events are matched by name and occurrence order (the 1st screen_view with the 1st, and so on, in device-time order). One extra event early on shifts every later pair of that name.";
  const how =
    "Events are paired by aligning the two runs' sequences of event names in device-time order, like a text diff: an extra or missing event is one row and the events after it stay paired. When several pairings are possible, the one whose events share more parameter values wins, then the one closer in time since each run's first event.";
  const moved =
    " An event that moved past others is then paired as moved (one row at the run's position) when its name has one leftover on each side, or when the two share at least half their non-volatile parameter names with the same value.";
  return c.alignment.method === "names_only"
    ? `${how} These runs are too long for that (over ${MAX_ALIGNMENT_CELLS.toLocaleString("en-US")} event pairs to weigh), so events were paired by name only, without the tie-breaks.${moved}`
    : how + moved;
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
  moved_event: "info",
  missing_parameter: "error",
  added_parameter: "info",
  changed_value: "warn",
  changed_type: "warn",
  finding_added: "error",
  finding_resolved: "ok",
};
