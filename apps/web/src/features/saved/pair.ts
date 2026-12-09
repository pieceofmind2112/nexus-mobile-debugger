/**
 * The pair Inspector on the Compare page (Milestone 16): the pure parts, so
 * they can be tested without a browser. Values stay the text as stored; they
 * are compared exactly, never converted.
 */
import { isVolatile, type AlignedRow, type DiffKind, type NormalizedEvent, type ParamType, type RunComparison, type RunDifference } from "@nexus-mobile/event-engine/protocol";
import { DIFF_TONE, type RefWord } from "./model.ts";

export type PairKind = Extract<DiffKind, "missing_parameter" | "added_parameter" | "changed_value" | "changed_type"> | "same";

export interface PairParamRow {
  name: string;
  /** The value as logged and its stored type; null on the side that does not have the parameter. */
  baseline: { rawValue: string; type: ParamType } | null;
  run: { rawValue: string; type: ParamType } | null;
  /** The first change, in the Differences table's order: missing, added, value, then type. */
  kind: PairKind;
  valueDiffers: boolean;
  /** Both sides have it and their stored types differ: each value shows its type. */
  typeDiffers: boolean;
  volatile: boolean;
  /** A changed value from the reference's app version to the run's, as the comparison marks it. */
  versionLinked: boolean;
  /** Highlight tone (the matching difference kind's); null for an unchanged row. */
  tone: "error" | "warn" | "info" | "ok" | null;
}

/** First parameter of a name wins, as in the comparison. */
function byName(e: NormalizedEvent | null): Map<string, NormalizedEvent["parameters"][number]> {
  const m = new Map<string, NormalizedEvent["parameters"][number]>();
  for (const p of e?.parameters ?? []) if (!m.has(p.name)) m.set(p.name, p);
  return m;
}

const known = (a: string | null, b: string | null) => a !== null && b !== null && a !== b;

/**
 * One row per parameter name in either event: the reference's in its order,
 * then the run's others in theirs. Volatile rows stay (marked), whatever the
 * comparison's volatile option, so the table shows the events as they are.
 */
export function pairParameterRows(
  baseline: NormalizedEvent | null,
  run: NormalizedEvent | null,
  c: Pick<RunComparison, "versions" | "volatileParameters">,
): PairParamRow[] {
  const pb = byName(baseline);
  const pr = byName(run);
  const names = [...pb.keys(), ...[...pr.keys()].filter((n) => !pb.has(n))];
  const vb = c.versions.baseline;
  const vr = c.versions.run;
  const linked = (before: string, after: string) =>
    (known(vb.version, vr.version) && before === vb.version && after === vr.version) || (known(vb.versionCode, vr.versionCode) && before === vb.versionCode && after === vr.versionCode);
  return names.map((name) => {
    const b = pb.get(name) ?? null;
    const r = pr.get(name) ?? null;
    const both = b !== null && r !== null;
    const valueDiffers = both && b.rawValue !== r.rawValue;
    const typeDiffers = both && b.type !== r.type;
    const kind: PairKind = b === null ? "added_parameter" : r === null ? "missing_parameter" : valueDiffers ? "changed_value" : typeDiffers ? "changed_type" : "same";
    return {
      name,
      baseline: b && { rawValue: b.rawValue, type: b.type },
      run: r && { rawValue: r.rawValue, type: r.type },
      kind,
      valueDiffers,
      typeDiffers,
      volatile: (b !== null && isVolatile(b, c.volatileParameters.app)) || (r !== null && isVolatile(r, c.volatileParameters.app)),
      versionLinked: valueDiffers && linked(b.rawValue, r.rawValue),
      tone: kind === "same" ? null : DIFF_TONE[kind],
    };
  });
}

/** "Only differing parameters". */
export const filterPairRows = (rows: readonly PairParamRow[], onlyDiffering: boolean): readonly PairParamRow[] => (onlyDiffering ? rows.filter((r) => r.kind !== "same") : rows);

/** The pair's *finding added / resolved* rows, from the comparison. */
export function pairFindings(c: Pick<RunComparison, "differences">, row: Pick<AlignedRow, "baselineEventId" | "runEventId">): RunDifference[] {
  return c.differences.filter((d) => (d.kind === "finding_added" || d.kind === "finding_resolved") && d.baselineEventId === row.baselineEventId && d.runEventId === row.runEventId);
}

/** The aligned row of a difference (its position in sequence mode; by its events in occurrence mode). */
export function rowOfDifference(c: Pick<RunComparison, "aligned">, d: Pick<RunDifference, "position" | "baselineEventId" | "runEventId">): number | null {
  if (d.position !== null && c.aligned[d.position]) return d.position;
  return c.aligned.find((x) => x.baselineEventId === d.baselineEventId && x.runEventId === d.runEventId)?.position ?? null;
}

/** The pair Inspector's header line: `baseline #2 → run #3`, with where a moved event came from, or which side has no partner. */
export function pairText(row: AlignedRow, word: RefWord = "baseline", rows?: number): string {
  if (row.runEventId === null) return `${word} #${row.baselineOccurrence} · not in this run`;
  if (row.baselineEventId === null) return `run #${row.runOccurrence} · not in the ${word}`;
  const pair = `${word} #${row.baselineOccurrence} → run #${row.runOccurrence}`;
  if (!row.moved || row.movedFrom === null) return pair;
  return rows !== undefined && row.movedFrom >= rows ? `${pair} · moved from the end` : `${pair} · moved from row ${row.movedFrom + 1}`;
}

/** Room for both Inspectors side by side: each needs at least 400 px. */
export const MIN_INSPECTOR_PX = 400;
export const pairLayout = (panelWidth: number, gapPx = 16): "side" | "switch" => ((panelWidth - gapPx) / 2 >= MIN_INSPECTOR_PX ? "side" : "switch");

// --- keyboard in the Aligned list ----------------------------------------------------------

/** `active`: the highlighted row (a position in `aligned`); `open`: the pair Inspector shows it. */
export interface AlignedSelection {
  active: number | null;
  open: boolean;
}

/**
 * ↑ ↓ Home End move the highlighted row among the rows shown; Enter opens the
 * pair Inspector on it; Escape closes the panel. Null: not a key of the list.
 * A highlighted row the filter hides steps to its nearest shown neighbour.
 */
export function alignedKey(s: AlignedSelection, key: string, shown: readonly number[]): AlignedSelection | null {
  switch (key) {
    case "ArrowDown":
    case "ArrowUp":
    case "Home":
    case "End": {
      const next = stepPosition(shown, s.active, key);
      return next === null ? s : { ...s, active: next };
    }
    case "Enter":
      return s.active === null ? s : { ...s, open: true };
    case "Escape":
      return s.open ? { ...s, open: false } : null;
    default:
      return null;
  }
}

function stepPosition(shown: readonly number[], current: number | null, key: "ArrowDown" | "ArrowUp" | "Home" | "End"): number | null {
  if (shown.length === 0) return null;
  if (key === "Home") return shown[0];
  if (key === "End") return shown[shown.length - 1];
  if (current === null) return shown[0];
  const i = shown.indexOf(current);
  if (i >= 0) return key === "ArrowDown" ? shown[Math.min(shown.length - 1, i + 1)] : shown[Math.max(0, i - 1)];
  // Hidden by the filter: the nearest shown row in that direction (or the edge).
  if (key === "ArrowDown") return shown.find((p) => p > current) ?? shown[shown.length - 1];
  for (let k = shown.length - 1; k >= 0; k--) if (shown[k] < current) return shown[k];
  return shown[0];
}
