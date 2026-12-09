/**
 * Compare a saved run with its app's baseline (Milestones 12 and 13). Pure:
 * the agent runs it over two stored sessions and their frozen QA findings.
 *
 * - Pairing events (`match`):
 *   - `sequence` (default, Milestone 13): the two runs' event sequences, in
 *     device-time order, are aligned like a text diff (a longest common
 *     subsequence on event names), so one extra or missing event is one row
 *     and the events after it stay paired. When several alignments pair as
 *     many events, the one whose pairs share more non-volatile parameter
 *     values wins, then the one whose pairs are closer in time since each
 *     run's first event, then a fixed rule (a pair, then leaving the baseline
 *     event unpaired). Above `MAX_ALIGNMENT_CELLS` (baseline × run events)
 *     a names-only diff (Myers) is used instead (`alignment.method:
 *     "names_only"`).
 *   - Moved events (Milestone 16, sequence mode only): after the alignment,
 *     a missing and an added event of the same name are paired as one
 *     *moved* pair when they share enough non-volatile parameter values
 *     (equal × 2 ≥ the union of names), or when each side has exactly one
 *     unpaired event of that name. See `pairMoved`.
 *   - `occurrence` (Milestone 12): the 1st `screen_view` of the run with the
 *     1st of the baseline, and so on.
 * - Parameters of a pair are matched by name and compared on `rawValue` and
 *   `type` exactly as stored. Nothing is coerced: `1` and `1.0` differ, and
 *   `unknown` vs `integer` is a type change.
 * - Volatile parameters (values that differ on every run: the built-in list
 *   plus the app's own, from its rule set) are not reported when only their
 *   value or type changed, unless asked; added or missing ones always are.
 * - Version-linked changes: when the two sessions' app versions differ, a
 *   changed value that goes from the baseline's version (name or code) to the
 *   run's is marked, still listed.
 * - Findings: the frozen findings of a pair that only one side has.
 *
 * Captured values appear in the result as text (before/after), for the UI to
 * show as text. The result never leaves the machine.
 */
import { z } from "zod";
import type { QaCheck, QaStatus, QaTarget } from "./qa/evaluate.ts";
import type { NormalizedEvent, Parameter } from "./schemas.ts";

/** Parameters whose value is expected to differ between two runs of the same journey. */
export const VOLATILE_PARAMETERS: ReadonlyArray<{ name: string; shortName: string }> = [
  { name: "ga_session_id", shortName: "_sid" },
  { name: "ga_session_number", shortName: "_sno" },
  { name: "engagement_time_msec", shortName: "_et" },
  { name: "ga_screen_id", shortName: "_si" },
  { name: "ga_previous_id", shortName: "_pi" },
];

/**
 * Volatile: in the built-in list (by name or short name), or in the app's own
 * list (`comparison.volatileParameters` of its rule set; exact name or short name).
 */
export const isVolatile = (p: Pick<Parameter, "name" | "shortName">, appVolatile: readonly string[] = []) =>
  VOLATILE_PARAMETERS.some((v) => p.name === v.name || p.name === v.shortName || (p.shortName !== undefined && p.shortName === v.shortName)) ||
  appVolatile.includes(p.name) ||
  (p.shortName !== undefined && appVolatile.includes(p.shortName));

/** Above this many cells (baseline events + 1) × (run events + 1), sequence alignment falls back to a names-only diff. */
export const MAX_ALIGNMENT_CELLS = 4_000_000;

export const MATCH_MODES = ["sequence", "occurrence"] as const;
export const MatchModeSchema = z.enum(MATCH_MODES);
export type MatchMode = z.infer<typeof MatchModeSchema>;

export const DIFF_KINDS = [
  "missing_event",
  "added_event",
  "moved_event",
  "missing_parameter",
  "added_parameter",
  "changed_value",
  "changed_type",
  "finding_added",
  "finding_resolved",
] as const;
export const DiffKindSchema = z.enum(DIFF_KINDS);
export type DiffKind = z.infer<typeof DiffKindSchema>;

export const DIFF_KIND_LABELS: Record<DiffKind, string> = {
  missing_event: "Missing event",
  added_event: "Added event",
  moved_event: "Moved event",
  missing_parameter: "Missing parameter",
  added_parameter: "Added parameter",
  changed_value: "Changed value",
  changed_type: "Changed type",
  finding_added: "Finding added",
  finding_resolved: "Finding resolved",
};

export const RunDifferenceSchema = z.object({
  kind: DiffKindSchema,
  /** `screen_view #2`: the event name and its occurrence in device-time order (the run's; the baseline's for a missing event). */
  key: z.string(),
  eventName: z.string(),
  occurrence: z.number().int().min(1),
  /** Occurrence of the event on each side (null on the side that has none). */
  baselineOccurrence: z.number().int().min(1).nullable(),
  runOccurrence: z.number().int().min(1).nullable(),
  /** Its row in `aligned` (sequence mode); null with occurrence matching. */
  position: z.number().int().min(0).nullable(),
  baselineEventId: z.string().nullable(),
  runEventId: z.string().nullable(),
  /** The parameter name as logged, for parameter differences. */
  parameter: z.string().nullable(),
  /** Text as stored (raw values are not coerced); null when that side has nothing. A moved event: each side's key (`watch_progress #2`). */
  before: z.string().nullable(),
  after: z.string().nullable(),
  volatile: z.boolean(),
  /** A changed value from the baseline's app version (name or code) to the run's. */
  versionLinked: z.boolean(),
});
export type RunDifference = z.infer<typeof RunDifferenceSchema>;

/** One row of the alignment: a pair, or an event only one side has. Event names only, no parameter value. */
export const AlignedRowSchema = z.object({
  position: z.number().int().min(0),
  eventName: z.string(),
  baselineEventId: z.string().nullable(),
  runEventId: z.string().nullable(),
  baselineOccurrence: z.number().int().min(1).nullable(),
  runOccurrence: z.number().int().min(1).nullable(),
  /** Milliseconds since that run's first event. */
  baselineOffsetMs: z.number().nullable(),
  runOffsetMs: z.number().nullable(),
  /** How many listed differences this row has with the current options. */
  differences: z.number().int().min(0),
  /** Milestone 16: a moved pair, at the run event's position. */
  moved: z.boolean(),
  /** For a moved pair: the position the baseline event would have had (the row after its nearest earlier baseline event that is not moved). Null otherwise. */
  movedFrom: z.number().int().min(0).nullable(),
});
export type AlignedRow = z.infer<typeof AlignedRowSchema>;

export const AppVersionSchema = z.object({ version: z.string().nullable(), versionCode: z.string().nullable() });
export type AppVersion = z.infer<typeof AppVersionSchema>;

export const RunComparisonSchema = z.object({
  volatile: z.enum(["ignore", "include"]),
  match: MatchModeSchema,
  alignment: z.object({ method: z.enum(["sequence", "names_only", "occurrence"]) }),
  baselineEvents: z.number().int(),
  runEvents: z.number().int(),
  matchedEvents: z.number().int(),
  /** Milestone 16: pairs of a missing and an added event paired as moved (not counted in `matchedEvents`). */
  movedEvents: z.number().int(),
  /** Value or type changes of volatile parameters that were not reported (volatile: ignore). */
  volatileSkipped: z.number().int(),
  /** Listed changed values that follow the app version. */
  versionLinked: z.number().int(),
  counts: z.record(DiffKindSchema, z.number().int()),
  differences: z.array(RunDifferenceSchema),
  aligned: z.array(AlignedRowSchema),
  versions: z.object({ baseline: AppVersionSchema, run: AppVersionSchema, differ: z.boolean() }),
  volatileParameters: z.object({ builtIn: z.array(z.string()), app: z.array(z.string()), ruleSetRevision: z.number().int().nullable() }),
});
export type RunComparison = z.infer<typeof RunComparisonSchema>;

/** What a comparison needs of a frozen finding. Findings never contain a captured value. */
export interface ComparableFinding {
  eventId: string;
  check: QaCheck;
  status: QaStatus;
  target: QaTarget;
  ruleLabel: string;
  message: string;
}

export interface ComparedRun {
  events: readonly NormalizedEvent[];
  findings: readonly ComparableFinding[];
  /** The session's app version (null when it is not known). */
  app?: AppVersion;
}

export interface CompareOptions {
  volatile?: "ignore" | "include";
  match?: MatchMode;
  /** The app's own volatile parameters (its rule set's `comparison.volatileParameters`) and that rule set's revision. */
  appVolatile?: { names: readonly string[]; ruleSetRevision: number | null };
  /** For tests: the sequence alignment's size cap. */
  maxCells?: number;
}

const time = (e: NormalizedEvent) => e.timestamps.deviceEpochMs ?? Date.parse(e.timestamps.received);

/** Device-time order; received time, then id, break ties. */
export function compareEventOrder(a: NormalizedEvent, b: NormalizedEvent): number {
  return time(a) - time(b) || Date.parse(a.timestamps.received) - Date.parse(b.timestamps.received) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

interface Keyed {
  key: string;
  occurrence: number;
  event: NormalizedEvent;
  /** Milliseconds since the run's first event: the two runs are ordered on this shared scale. */
  offset: number;
}

/** A run's events in device-time order, each with its occurrence and offset. */
function sequenceOf(events: readonly NormalizedEvent[]): Keyed[] {
  const sorted = [...events].sort(compareEventOrder);
  const start = sorted.length > 0 ? time(sorted[0]) : 0;
  const counts = new Map<string, number>();
  return sorted.map((e) => {
    const occurrence = (counts.get(e.eventName) ?? 0) + 1;
    counts.set(e.eventName, occurrence);
    const offset = time(e) - start;
    return { key: `${e.eventName} #${occurrence}`, occurrence, event: e, offset: Number.isFinite(offset) ? offset : 0 };
  });
}

function targetText(t: QaTarget): string {
  switch (t.kind) {
    case "event":
      return "event";
    case "parameter":
      return t.name;
    case "item":
      return t.path;
  }
}

/** Same finding on both sides: status, check, rule and what it is about (not the parameter's index, which can move). */
const findingSignature = (f: ComparableFinding) => `${f.status}|${f.check}|${f.ruleLabel}|${targetText(f.target)}|${f.message}`;
const findingText = (f: ComparableFinding) => `${f.status}: ${f.ruleLabel} (${targetText(f.target)}): ${f.message}`;

function byEvent(findings: readonly ComparableFinding[]): Map<string, ComparableFinding[]> {
  const m = new Map<string, ComparableFinding[]>();
  for (const f of findings) {
    const list = m.get(f.eventId);
    if (list) list.push(f);
    else m.set(f.eventId, [f]);
  }
  return m;
}

function paramsByName(e: NormalizedEvent): Map<string, Parameter> {
  const m = new Map<string, Parameter>();
  // The first one wins if a name repeats (it does not in real logs: Bundle and NSDictionary keys are unique).
  for (const p of e.parameters) if (!m.has(p.name)) m.set(p.name, p);
  return m;
}

// --- alignment ------------------------------------------------------------------------

/** One alignment row by index into the baseline (`b`) and run (`r`) sequences; `moved`: a moved pair (Milestone 16). */
type Row = { b: number | null; r: number | null; moved?: boolean };

/**
 * Builds the rows from increasing pairs: between two pairs, the events only
 * one side has, merged by offset (the baseline's first on a tie).
 */
function rowsFromPairs(pairs: ReadonlyArray<readonly [number, number]>, B: readonly Keyed[], R: readonly Keyed[]): Row[] {
  const rows: Row[] = [];
  let i = 0;
  let j = 0;
  const gap = (iEnd: number, jEnd: number) => {
    while (i < iEnd || j < jEnd) {
      if (j >= jEnd || (i < iEnd && B[i].offset <= R[j].offset)) rows.push({ b: i++, r: null });
      else rows.push({ b: null, r: j++ });
    }
  };
  for (const [pi, pj] of pairs) {
    gap(pi, pj);
    rows.push({ b: pi, r: pj });
    i = pi + 1;
    j = pj + 1;
  }
  gap(B.length, R.length);
  return rows;
}

/**
 * Sequence alignment by dynamic programming. Only events with the same name
 * can pair. Best = most pairs, then most shared non-volatile parameter
 * values, then the smallest total offset difference; on a full tie a pair,
 * then skipping the baseline event. Null when over the size cap.
 */
function alignBySequence(B: readonly Keyed[], R: readonly Keyed[], vol: (p: Parameter) => boolean, maxCells: number): Array<[number, number]> | null {
  const n = B.length;
  const m = R.length;
  if ((n + 1) * (m + 1) > maxCells) return null;
  const ids = new Map<string, number>();
  const nameId = (k: Keyed) => {
    let id = ids.get(k.event.eventName);
    if (id === undefined) ids.set(k.event.eventName, (id = ids.size));
    return id;
  };
  const nb = Int32Array.from(B, nameId);
  const nr = Int32Array.from(R, nameId);
  const sig = (k: Keyed) => {
    const s = new Set<string>();
    for (const [name, p] of paramsByName(k.event)) if (!vol(p)) s.add(`${name}\u0000${p.rawValue}`);
    return s;
  };
  const sb = B.map(sig);
  const sr = R.map(sig);
  const similarity = (i: number, j: number) => {
    const [small, large] = sb[i].size <= sr[j].size ? [sb[i], sr[j]] : [sr[j], sb[i]];
    let n = 0;
    for (const x of small) if (large.has(x)) n++;
    return n;
  };

  const W = m + 1;
  /** 1: skip the baseline event, 2: skip the run event, 3: pair. */
  const dir = new Uint8Array((n + 1) * W);
  let pP = new Int32Array(W);
  let pS = new Int32Array(W);
  let pO = new Float64Array(W);
  let cP = new Int32Array(W);
  let cS = new Int32Array(W);
  let cO = new Float64Array(W);
  for (let j = 1; j <= m; j++) dir[j] = 2;
  const better = (p1: number, s1: number, o1: number, p2: number, s2: number, o2: number) => p1 > p2 || (p1 === p2 && (s1 > s2 || (s1 === s2 && o1 < o2)));
  for (let i = 1; i <= n; i++) {
    cP[0] = 0;
    cS[0] = 0;
    cO[0] = 0;
    dir[i * W] = 1;
    for (let j = 1; j <= m; j++) {
      let bp = pP[j];
      let bs = pS[j];
      let bo = pO[j];
      let bd = 1;
      if (better(cP[j - 1], cS[j - 1], cO[j - 1], bp, bs, bo)) {
        bp = cP[j - 1];
        bs = cS[j - 1];
        bo = cO[j - 1];
        bd = 2;
      }
      if (nb[i - 1] === nr[j - 1]) {
        const p = pP[j - 1] + 1;
        const s = pS[j - 1] + similarity(i - 1, j - 1);
        const o = pO[j - 1] + Math.abs(B[i - 1].offset - R[j - 1].offset);
        if (!better(bp, bs, bo, p, s, o)) {
          bp = p;
          bs = s;
          bo = o;
          bd = 3;
        }
      }
      cP[j] = bp;
      cS[j] = bs;
      cO[j] = bo;
      dir[i * W + j] = bd;
    }
    [pP, cP] = [cP, pP];
    [pS, cS] = [cS, pS];
    [pO, cO] = [cO, pO];
  }
  const pairs: Array<[number, number]> = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const d = dir[i * W + j];
    if (d === 3) pairs.push([--i, --j]);
    else if (d === 1) i--;
    else j--;
  }
  return pairs.reverse();
}

/**
 * A longest common subsequence of two integer sequences (Myers' O((N+M)D)
 * diff, linear space: the bisection of diff-match-patch), as increasing pairs.
 */
export function lcsPairs(a: ArrayLike<number>, b: ArrayLike<number>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const rec = (aLo: number, aHi: number, bLo: number, bHi: number) => {
    while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) out.push([aLo++, bLo++]);
    let suffix = 0;
    while (aLo < aHi - suffix && bLo < bHi - suffix && a[aHi - 1 - suffix] === b[bHi - 1 - suffix]) suffix++;
    const N = aHi - aLo - suffix;
    const M = bHi - bLo - suffix;
    if (N > 0 && M > 0) {
      const split = bisect(a, aLo, N, b, bLo, M);
      if (split) {
        rec(aLo, aLo + split[0], bLo, bLo + split[1]);
        rec(aLo + split[0], aLo + N, bLo + split[1], bLo + M);
      }
    }
    for (let k = 0; k < suffix; k++) out.push([aHi - suffix + k, bHi - suffix + k]);
  };
  rec(0, a.length, 0, b.length);
  return out;
}

/** The middle of an edit path between a[aLo..aLo+N) and b[bLo..bLo+M), or null if they share nothing. */
function bisect(a: ArrayLike<number>, aLo: number, N: number, b: ArrayLike<number>, bLo: number, M: number): [number, number] | null {
  const maxD = Math.ceil((N + M) / 2);
  const vOffset = maxD;
  const vLength = 2 * maxD + 2;
  const v1 = new Int32Array(vLength).fill(-1);
  const v2 = new Int32Array(vLength).fill(-1);
  v1[vOffset + 1] = 0;
  v2[vOffset + 1] = 0;
  const delta = N - M;
  const front = delta % 2 !== 0;
  let k1start = 0;
  let k1end = 0;
  let k2start = 0;
  let k2end = 0;
  for (let d = 0; d < maxD; d++) {
    for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
      const k1o = vOffset + k1;
      let x1 = k1 === -d || (k1 !== d && v1[k1o - 1] < v1[k1o + 1]) ? v1[k1o + 1] : v1[k1o - 1] + 1;
      let y1 = x1 - k1;
      while (x1 < N && y1 < M && a[aLo + x1] === b[bLo + y1]) {
        x1++;
        y1++;
      }
      v1[k1o] = x1;
      if (x1 > N) k1end += 2;
      else if (y1 > M) k1start += 2;
      else if (front) {
        const k2o = vOffset + delta - k1;
        if (k2o >= 0 && k2o < vLength && v2[k2o] !== -1 && x1 >= N - v2[k2o]) return [x1, y1];
      }
    }
    for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
      const k2o = vOffset + k2;
      let x2 = k2 === -d || (k2 !== d && v2[k2o - 1] < v2[k2o + 1]) ? v2[k2o + 1] : v2[k2o - 1] + 1;
      let y2 = x2 - k2;
      while (x2 < N && y2 < M && a[aLo + N - x2 - 1] === b[bLo + M - y2 - 1]) {
        x2++;
        y2++;
      }
      v2[k2o] = x2;
      if (x2 > N) k2end += 2;
      else if (y2 > M) k2start += 2;
      else if (!front) {
        const k1o = vOffset + delta - k2;
        if (k1o >= 0 && k1o < vLength && v1[k1o] !== -1) {
          const x1 = v1[k1o];
          const y1 = vOffset + x1 - k1o;
          if (x1 >= N - x2) return [x1, y1];
        }
      }
    }
  }
  return null;
}

/** Names-only alignment for runs over the size cap. */
function alignByNames(B: readonly Keyed[], R: readonly Keyed[]): Array<[number, number]> {
  const ids = new Map<string, number>();
  const id = (k: Keyed) => {
    let v = ids.get(k.event.eventName);
    if (v === undefined) ids.set(k.event.eventName, (v = ids.size));
    return v;
  };
  return lcsPairs(Int32Array.from(B, id), Int32Array.from(R, id));
}

/** Milestone 12: by event name and occurrence. Rows in run order (missing events at the baseline's offset), then key. */
function alignByOccurrence(B: readonly Keyed[], R: readonly Keyed[]): Row[] {
  const inBase = new Map(B.map((k, i) => [k.key, i]));
  const inRun = new Map(R.map((k, i) => [k.key, i]));
  const rows: Array<Row & { offset: number; key: string }> = [];
  for (const [j, k] of R.entries()) rows.push({ b: inBase.get(k.key) ?? null, r: j, offset: k.offset, key: k.key });
  for (const [i, k] of B.entries()) if (!inRun.has(k.key)) rows.push({ b: i, r: null, offset: k.offset, key: k.key });
  rows.sort((x, y) => x.offset - y.offset || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return rows.map(({ b, r }) => ({ b, r }));
}

// --- moved events (Milestone 16) -------------------------------------------------------

/**
 * Pairs the events the alignment left unpaired: a baseline event and a run
 * event with the same name are one *moved* pair when
 * - equal × 2 ≥ the union of their non-volatile parameter names (union not
 *   empty), where equal is a parameter with the same name and `rawValue` on
 *   both sides; or
 * - that name has exactly one unpaired event on each side (a unique leftover
 *   is the same event, moved).
 * Pairs are chosen greedily, no event twice: most equal parameters, then the
 * smallest |offset difference|, then the baseline's order, then the run's.
 *
 * A moved pair takes the run event's row; the baseline event's own row goes.
 */
function pairMoved(rows: readonly Row[], B: readonly Keyed[], R: readonly Keyed[], vol: (p: Parameter) => boolean): Row[] {
  const lonelyB = new Map<string, number[]>();
  const lonelyR = new Map<string, number[]>();
  for (const row of rows) {
    if (row.r === null && row.b !== null) addTo(lonelyB, B[row.b].event.eventName, row.b);
    else if (row.b === null && row.r !== null) addTo(lonelyR, R[row.r].event.eventName, row.r);
  }
  type Candidate = { b: number; r: number; equal: number; gap: number };
  const candidates: Candidate[] = [];
  for (const [name, bs] of lonelyB) {
    const rs = lonelyR.get(name);
    if (!rs) continue;
    const unique = bs.length === 1 && rs.length === 1;
    const pb = bs.map((i) => nonVolatile(B[i].event, vol));
    const pr = rs.map((j) => nonVolatile(R[j].event, vol));
    for (const [x, i] of bs.entries()) {
      for (const [y, j] of rs.entries()) {
        const { equal, union } = overlap(pb[x], pr[y]);
        if (unique || (union > 0 && equal * 2 >= union)) candidates.push({ b: i, r: j, equal, gap: Math.abs(B[i].offset - R[j].offset) });
      }
    }
  }
  if (candidates.length === 0) return [...rows];
  candidates.sort((x, y) => y.equal - x.equal || x.gap - y.gap || x.b - y.b || x.r - y.r);
  const partnerOfRun = new Map<number, number>();
  const usedB = new Set<number>();
  for (const c of candidates) {
    if (usedB.has(c.b) || partnerOfRun.has(c.r)) continue;
    usedB.add(c.b);
    partnerOfRun.set(c.r, c.b);
  }
  const out: Row[] = [];
  for (const row of rows) {
    if (row.r === null && row.b !== null && usedB.has(row.b)) continue;
    const partner = row.b === null && row.r !== null ? partnerOfRun.get(row.r) : undefined;
    out.push(partner === undefined ? row : { b: partner, r: row.r, moved: true });
  }
  return out;
}

function addTo(m: Map<string, number[]>, key: string, v: number) {
  const list = m.get(key);
  if (list) list.push(v);
  else m.set(key, [v]);
}

/** An event's non-volatile parameters by name: name → rawValue. */
function nonVolatile(e: NormalizedEvent, vol: (p: Parameter) => boolean): Map<string, string> {
  const m = new Map<string, string>();
  for (const [name, p] of paramsByName(e)) if (!vol(p)) m.set(name, p.rawValue);
  return m;
}

/** Equal: same name and same `rawValue` text on both sides. Union: names on either side. */
function overlap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): { equal: number; union: number } {
  let equal = 0;
  let shared = 0;
  for (const [name, v] of a) {
    if (!b.has(name)) continue;
    shared++;
    if (b.get(name) === v) equal++;
  }
  return { equal, union: a.size + b.size - shared };
}

/**
 * Where each moved pair's baseline event would have been: the row after its
 * nearest earlier baseline event that is not itself moved (0 when there is none).
 */
function movedFromPositions(rows: readonly Row[]): Array<number | null> {
  const rowOfB = new Map<number, number>();
  for (const [position, row] of rows.entries()) if (row.b !== null && !row.moved) rowOfB.set(row.b, position);
  return rows.map((row) => {
    if (!row.moved || row.b === null) return null;
    for (let k = row.b - 1; k >= 0; k--) {
      const at = rowOfB.get(k);
      if (at !== undefined) return at + 1;
    }
    return 0;
  });
}

// --- comparison -----------------------------------------------------------------------

const KIND_ORDER = new Map(DIFF_KINDS.map((k, i) => [k, i]));
const NO_VERSION: AppVersion = { version: null, versionCode: null };

/** Both known and different. */
const differs = (a: string | null, b: string | null) => a !== null && b !== null && a !== b;

export function compareRuns(baseline: ComparedRun, run: ComparedRun, opts: CompareOptions = {}): RunComparison {
  const volatileMode = opts.volatile ?? "ignore";
  const match = opts.match ?? "sequence";
  const appVolatile = opts.appVolatile?.names ?? [];
  const vol = (p: Pick<Parameter, "name" | "shortName">) => isVolatile(p, appVolatile);
  const B = sequenceOf(baseline.events);
  const R = sequenceOf(run.events);
  const vb = baseline.app ?? NO_VERSION;
  const vr = run.app ?? NO_VERSION;
  const versionField = differs(vb.version, vr.version) ? "version" : null;
  const codeField = differs(vb.versionCode, vr.versionCode) ? "versionCode" : null;
  const isVersionChange = (before: string, after: string) =>
    (versionField !== null && before === vb.version && after === vr.version) || (codeField !== null && before === vb.versionCode && after === vr.versionCode);

  let method: RunComparison["alignment"]["method"] = "occurrence";
  let rows: Row[];
  if (match === "occurrence") rows = alignByOccurrence(B, R);
  else {
    const pairs = alignBySequence(B, R, vol, opts.maxCells ?? MAX_ALIGNMENT_CELLS);
    method = pairs ? "sequence" : "names_only";
    rows = pairMoved(rowsFromPairs(pairs ?? alignByNames(B, R), B, R), B, R, vol);
  }
  const movedFrom = movedFromPositions(rows);

  const beforeFindings = byEvent(baseline.findings);
  const afterFindings = byEvent(run.findings);
  const diffs: Array<RunDifference & { offset: number }> = [];
  const perRow = Array.from({ length: rows.length }, () => 0);
  let matched = 0;
  let moved = 0;
  let volatileSkipped = 0;
  let versionLinked = 0;

  for (const [position, row] of rows.entries()) {
    const b = row.b === null ? null : B[row.b];
    const a = row.r === null ? null : R[row.r];
    const at = (a ?? b)!;
    const push = (d: Pick<RunDifference, "kind" | "parameter" | "before" | "after" | "volatile"> & { versionLinked?: boolean }) => {
      perRow[position]++;
      diffs.push({
        key: at.key,
        eventName: at.event.eventName,
        occurrence: at.occurrence,
        baselineOccurrence: b?.occurrence ?? null,
        runOccurrence: a?.occurrence ?? null,
        position: match === "sequence" ? position : null,
        baselineEventId: b?.event.id ?? null,
        runEventId: a?.event.id ?? null,
        offset: at.offset,
        ...d,
        versionLinked: d.versionLinked ?? false,
      });
    };
    if (!b) {
      push({ kind: "added_event", parameter: null, before: null, after: a!.event.eventName, volatile: false });
      continue;
    }
    if (!a) {
      push({ kind: "missing_event", parameter: null, before: b.event.eventName, after: null, volatile: false });
      continue;
    }
    if (row.moved) {
      moved++;
      push({ kind: "moved_event", parameter: null, before: b.key, after: a.key, volatile: false });
    } else matched++;
    const pb = paramsByName(b.event);
    const pa = paramsByName(a.event);
    for (const [name, p] of pb) {
      if (!pa.has(name)) push({ kind: "missing_parameter", parameter: name, before: p.rawValue, after: null, volatile: vol(p) });
    }
    for (const [name, p] of pa) {
      const old = pb.get(name);
      if (!old) {
        push({ kind: "added_parameter", parameter: name, before: null, after: p.rawValue, volatile: vol(p) });
        continue;
      }
      const v = vol(p) || vol(old);
      const changes: Array<Pick<RunDifference, "kind" | "before" | "after">> = [];
      if (old.rawValue !== p.rawValue) changes.push({ kind: "changed_value", before: old.rawValue, after: p.rawValue });
      if (old.type !== p.type) changes.push({ kind: "changed_type", before: old.type, after: p.type });
      for (const c of changes) {
        if (v && volatileMode === "ignore") {
          volatileSkipped++;
          continue;
        }
        const linked = c.kind === "changed_value" && isVersionChange(c.before!, c.after!);
        if (linked) versionLinked++;
        push({ ...c, parameter: name, volatile: v, versionLinked: linked });
      }
    }
    const fb = beforeFindings.get(b.event.id) ?? [];
    const fa = afterFindings.get(a.event.id) ?? [];
    const sb = new Set(fb.map(findingSignature));
    const sa = new Set(fa.map(findingSignature));
    for (const f of fa) if (!sb.has(findingSignature(f))) push({ kind: "finding_added", parameter: null, before: null, after: findingText(f), volatile: false });
    for (const f of fb) if (!sa.has(findingSignature(f))) push({ kind: "finding_resolved", parameter: null, before: findingText(f), after: null, volatile: false });
  }

  const byName = (x: string | null, y: string | null) => ((x ?? "") < (y ?? "") ? -1 : (x ?? "") > (y ?? "") ? 1 : 0);
  const kindOrder = (x: RunDifference, y: RunDifference) => (KIND_ORDER.get(x.kind) ?? 0) - (KIND_ORDER.get(y.kind) ?? 0);
  if (match === "sequence") diffs.sort((x, y) => x.position! - y.position! || kindOrder(x, y) || byName(x.parameter, y.parameter));
  else diffs.sort((x, y) => x.offset - y.offset || byName(x.key, y.key) || kindOrder(x, y) || byName(x.parameter, y.parameter));

  const counts = Object.fromEntries(DIFF_KINDS.map((k) => [k, 0])) as Record<DiffKind, number>;
  for (const d of diffs) counts[d.kind]++;
  return {
    volatile: volatileMode,
    match,
    alignment: { method },
    baselineEvents: B.length,
    runEvents: R.length,
    matchedEvents: matched,
    movedEvents: moved,
    volatileSkipped,
    versionLinked,
    counts,
    differences: diffs.map(({ offset: _offset, ...d }) => d),
    aligned: rows.map((row, position) => {
      const b = row.b === null ? null : B[row.b];
      const a = row.r === null ? null : R[row.r];
      return {
        position,
        eventName: (a ?? b)!.event.eventName,
        baselineEventId: b?.event.id ?? null,
        runEventId: a?.event.id ?? null,
        baselineOccurrence: b?.occurrence ?? null,
        runOccurrence: a?.occurrence ?? null,
        baselineOffsetMs: b?.offset ?? null,
        runOffsetMs: a?.offset ?? null,
        differences: perRow[position],
        moved: row.moved === true,
        movedFrom: movedFrom[position],
      };
    }),
    versions: { baseline: vb, run: vr, differ: versionField !== null || codeField !== null },
    volatileParameters: { builtIn: VOLATILE_PARAMETERS.map((v) => v.name), app: [...appVolatile], ruleSetRevision: opts.appVolatile?.ruleSetRevision ?? null },
  };
}
