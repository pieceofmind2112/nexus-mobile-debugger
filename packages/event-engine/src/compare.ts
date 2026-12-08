/**
 * Compare a saved run with its app's baseline (Milestone 12). Pure: the agent
 * runs it over two stored sessions and their frozen QA findings.
 *
 * - Events are matched by event name and occurrence order: the 1st
 *   `screen_view` of the run with the 1st of the baseline, and so on, in
 *   device-time order (received time, then id, break ties).
 * - Parameters of a matched pair are matched by name and compared on
 *   `rawValue` and `type` exactly as stored. Nothing is coerced: `1` and
 *   `1.0` differ, and `unknown` vs `integer` is a type change.
 * - Volatile parameters (values that differ on every run) are not reported
 *   when only their value or type changed, unless asked; added or missing
 *   ones always are.
 * - Findings: the frozen findings of a matched pair that only one side has.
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

export const isVolatile = (p: Pick<Parameter, "name" | "shortName">) =>
  VOLATILE_PARAMETERS.some((v) => p.name === v.name || p.name === v.shortName || (p.shortName !== undefined && p.shortName === v.shortName));

export const DIFF_KINDS = [
  "missing_event",
  "added_event",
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
  missing_parameter: "Missing parameter",
  added_parameter: "Added parameter",
  changed_value: "Changed value",
  changed_type: "Changed type",
  finding_added: "Finding added",
  finding_resolved: "Finding resolved",
};

export const RunDifferenceSchema = z.object({
  kind: DiffKindSchema,
  /** `screen_view #2`: the event name and its occurrence in device-time order. */
  key: z.string(),
  eventName: z.string(),
  occurrence: z.number().int().min(1),
  baselineEventId: z.string().nullable(),
  runEventId: z.string().nullable(),
  /** The parameter name as logged, for parameter differences. */
  parameter: z.string().nullable(),
  /** Text as stored (raw values are not coerced); null when that side has nothing. */
  before: z.string().nullable(),
  after: z.string().nullable(),
  volatile: z.boolean(),
});
export type RunDifference = z.infer<typeof RunDifferenceSchema>;

export const RunComparisonSchema = z.object({
  volatile: z.enum(["ignore", "include"]),
  baselineEvents: z.number().int(),
  runEvents: z.number().int(),
  matchedEvents: z.number().int(),
  /** Value or type changes of volatile parameters that were not reported (volatile: ignore). */
  volatileSkipped: z.number().int(),
  counts: z.record(DiffKindSchema, z.number().int()),
  differences: z.array(RunDifferenceSchema),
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

function keyed(events: readonly NormalizedEvent[]): Map<string, Keyed> {
  const sorted = [...events].sort(compareEventOrder);
  const start = sorted.length > 0 ? time(sorted[0]) : 0;
  const counts = new Map<string, number>();
  const out = new Map<string, Keyed>();
  for (const e of sorted) {
    const occurrence = (counts.get(e.eventName) ?? 0) + 1;
    counts.set(e.eventName, occurrence);
    const key = `${e.eventName} #${occurrence}`;
    out.set(key, { key, occurrence, event: e, offset: Number.isFinite(time(e) - start) ? time(e) - start : 0 });
  }
  return out;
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

const KIND_ORDER = new Map(DIFF_KINDS.map((k, i) => [k, i]));

export function compareRuns(baseline: ComparedRun, run: ComparedRun, opts: { volatile?: "ignore" | "include" } = {}): RunComparison {
  const volatileMode = opts.volatile ?? "ignore";
  const before = keyed(baseline.events);
  const after = keyed(run.events);
  const beforeFindings = byEvent(baseline.findings);
  const afterFindings = byEvent(run.findings);
  const rows: Array<RunDifference & { offset: number }> = [];
  let matched = 0;
  let volatileSkipped = 0;

  const push = (k: Keyed, d: Omit<RunDifference, "key" | "eventName" | "occurrence">) =>
    rows.push({ key: k.key, eventName: k.event.eventName, occurrence: k.occurrence, offset: k.offset, ...d });

  for (const [key, a] of after) {
    const b = before.get(key);
    if (!b) {
      push(a, { kind: "added_event", baselineEventId: null, runEventId: a.event.id, parameter: null, before: null, after: a.event.eventName, volatile: false });
      continue;
    }
    matched++;
    const ids = { baselineEventId: b.event.id, runEventId: a.event.id };
    const pb = paramsByName(b.event);
    const pa = paramsByName(a.event);
    for (const [name, p] of pb) {
      if (!pa.has(name)) push(a, { kind: "missing_parameter", ...ids, parameter: name, before: p.rawValue, after: null, volatile: isVolatile(p) });
    }
    for (const [name, p] of pa) {
      const old = pb.get(name);
      if (!old) {
        push(a, { kind: "added_parameter", ...ids, parameter: name, before: null, after: p.rawValue, volatile: isVolatile(p) });
        continue;
      }
      const vol = isVolatile(p) || isVolatile(old);
      const changes: Array<Pick<RunDifference, "kind" | "before" | "after">> = [];
      if (old.rawValue !== p.rawValue) changes.push({ kind: "changed_value", before: old.rawValue, after: p.rawValue });
      if (old.type !== p.type) changes.push({ kind: "changed_type", before: old.type, after: p.type });
      for (const c of changes) {
        if (vol && volatileMode === "ignore") {
          volatileSkipped++;
          continue;
        }
        push(a, { ...c, ...ids, parameter: name, volatile: vol });
      }
    }
    const fb = beforeFindings.get(b.event.id) ?? [];
    const fa = afterFindings.get(a.event.id) ?? [];
    const sb = new Set(fb.map(findingSignature));
    const sa = new Set(fa.map(findingSignature));
    for (const f of fa) if (!sb.has(findingSignature(f))) push(a, { kind: "finding_added", ...ids, parameter: null, before: null, after: findingText(f), volatile: false });
    for (const f of fb) if (!sa.has(findingSignature(f))) push(a, { kind: "finding_resolved", ...ids, parameter: null, before: findingText(f), after: null, volatile: false });
  }
  for (const [key, b] of before) {
    if (!after.has(key)) push(b, { kind: "missing_event", baselineEventId: b.event.id, runEventId: null, parameter: null, before: b.event.eventName, after: null, volatile: false });
  }

  rows.sort(
    (x, y) =>
      x.offset - y.offset ||
      (x.key < y.key ? -1 : x.key > y.key ? 1 : 0) ||
      (KIND_ORDER.get(x.kind) ?? 0) - (KIND_ORDER.get(y.kind) ?? 0) ||
      ((x.parameter ?? "") < (y.parameter ?? "") ? -1 : (x.parameter ?? "") > (y.parameter ?? "") ? 1 : 0),
  );
  const counts = Object.fromEntries(DIFF_KINDS.map((k) => [k, 0])) as Record<DiffKind, number>;
  for (const r of rows) counts[r.kind]++;
  return {
    volatile: volatileMode,
    baselineEvents: before.size,
    runEvents: after.size,
    matchedEvents: matched,
    volatileSkipped,
    counts,
    differences: rows.map(({ offset: _offset, ...d }) => d),
  };
}
