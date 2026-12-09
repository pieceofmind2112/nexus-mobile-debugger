/**
 * Sequences page and Live tab (Milestone 17): the builder's edits, the
 * capture list, the Live tab's label. Pure, so it is tested without a page.
 */
import {
  ACTIVE_SESSION_STATUSES,
  checkSequence,
  DEFAULT_IGNORED_EVENTS,
  type SavedRunWithSession,
  type Sequence,
  type SequenceCheck,
  type SequenceCondition,
  type SequenceStep,
  type SequenceTestResult,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { formatLocal } from "../sessions/history.ts";

// --- builder edits (each returns a new sequence) -------------------------------------

export const addStep = (s: Sequence, eventName = ""): Sequence => ({ ...s, steps: [...s.steps, { eventName }] });

export const removeStep = (s: Sequence, i: number): Sequence => (s.steps.length <= 1 ? s : { ...s, steps: s.steps.filter((_, k) => k !== i) });

/** Moves step `i` one place up (-1) or down (+1); out of range does nothing. */
export function moveStep(s: Sequence, i: number, dir: -1 | 1): Sequence {
  const j = i + dir;
  if (i < 0 || j < 0 || i >= s.steps.length || j >= s.steps.length) return s;
  const steps = [...s.steps];
  [steps[i], steps[j]] = [steps[j], steps[i]];
  return { ...s, steps };
}

/** Changes a step's fields; an empty label is removed rather than kept as "". */
export function updateStep(s: Sequence, i: number, patch: Partial<Pick<SequenceStep, "eventName" | "label">>): Sequence {
  return {
    ...s,
    steps: s.steps.map((st, k) => {
      if (k !== i) return st;
      const next: SequenceStep = { ...st, ...patch };
      if (next.label !== undefined && next.label.trim() === "") delete next.label;
      return next;
    }),
  };
}

export function addCondition(s: Sequence, i: number): Sequence {
  return { ...s, steps: s.steps.map((st, k) => (k === i ? { ...st, conditions: [...(st.conditions ?? []), { parameter: "" }] } : st)) };
}

export function removeCondition(s: Sequence, i: number, c: number): Sequence {
  return {
    ...s,
    steps: s.steps.map((st, k) => {
      if (k !== i) return st;
      const conditions = (st.conditions ?? []).filter((_, x) => x !== c);
      const { conditions: _old, ...rest } = st;
      return conditions.length > 0 ? { ...rest, conditions } : rest;
    }),
  };
}

/**
 * A condition's editable shape: `mode` "present" drops `equals` and
 * `ignoreCase`; "equals" keeps the value (empty text is a valid value).
 */
export interface ConditionEdit {
  parameter?: string;
  mode?: "present" | "equals";
  equals?: string;
  ignoreCase?: boolean;
}

export function updateCondition(s: Sequence, i: number, c: number, edit: ConditionEdit): Sequence {
  return {
    ...s,
    steps: s.steps.map((st, k) => {
      if (k !== i) return st;
      const conditions = (st.conditions ?? []).map((cond, x) => (x === c ? editCondition(cond, edit) : cond));
      return { ...st, conditions };
    }),
  };
}

function editCondition(cond: SequenceCondition, edit: ConditionEdit): SequenceCondition {
  const parameter = edit.parameter ?? cond.parameter;
  const mode = edit.mode ?? (cond.equals === undefined ? "present" : "equals");
  if (mode === "present") return { parameter };
  const equals = edit.equals ?? cond.equals ?? "";
  const ignoreCase = edit.ignoreCase ?? cond.ignoreCase ?? false;
  return ignoreCase ? { parameter, equals, ignoreCase: true } : { parameter, equals };
}

/** Adds a name to the ignore list (trimmed; empty or already listed does nothing). */
export function addIgnored(s: Sequence, name: string): Sequence {
  const n = name.trim();
  if (!n || s.ignoredEvents.includes(n)) return s;
  return { ...s, ignoredEvents: [...s.ignoredEvents, n] };
}

export const removeIgnored = (s: Sequence, name: string): Sequence => ({ ...s, ignoredEvents: s.ignoredEvents.filter((x) => x !== name) });

export const resetIgnored = (s: Sequence): Sequence => ({ ...s, ignoredEvents: [...DEFAULT_IGNORED_EVENTS] });

/** An empty description is left out of the document. */
export function setDescription(s: Sequence, text: string): Sequence {
  const { description: _old, ...rest } = s;
  return text === "" ? rest : { ...rest, description: text };
}

/** The builder's validation, with the name trimmed as the agent stores it. */
export const checkDraft = (s: Sequence): SequenceCheck => checkSequence({ ...s, name: s.name.trim() });

/** Same document text: the builder has nothing unsaved. */
export const sameSequence = (a: Sequence, b: Sequence) => JSON.stringify(a) === JSON.stringify(b);

/** The name a duplicate is created under: "<name> (copy)", then "(copy 2)" … until it is free. */
export function copyName(name: string, taken: readonly string[]): string {
  const base = `${name} (copy)`.slice(0, 120);
  if (!taken.includes(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const n = `${name} (copy ${i})`.slice(0, 120);
    if (!taken.includes(n)) return n;
  }
  return base;
}

/** A sequence file the user picked. */
export function sequenceFromFile(text: string): SequenceCheck {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch (e) {
    return { ok: false, code: "not_json", issues: [`the file is not JSON (${e instanceof Error ? e.message : String(e)})`] };
  }
  return checkSequence(data);
}

/** Stored sequences grouped by app (apps A–Z), each group newest updated first as the agent lists them. */
export function groupByApp(list: readonly StoredSequence[]): Array<{ app: string; sequences: StoredSequence[] }> {
  const m = new Map<string, StoredSequence[]>();
  for (const s of list) {
    const g = m.get(s.sequence.appIdentifier);
    if (g) g.push(s);
    else m.set(s.sequence.appIdentifier, [s]);
  }
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([app, sequences]) => ({ app, sequences }));
}

// --- captures a sequence can be tested on -----------------------------------------------

export interface CaptureOption {
  sessionId: string;
  kind: "run" | "session";
  /** Run name, or the session's device and start time. */
  label: string;
  baseline: boolean;
  capturing: boolean;
  startedAt: string;
}

export const isCapturing = (status: string) => (ACTIVE_SESSION_STATUSES as readonly string[]).includes(status);

/**
 * The app's saved runs first (the baseline first, then newest saved), then
 * its other stored sessions, newest started first. A session that is a run is
 * listed once, as the run.
 */
export function captureOptions(app: string, runs: readonly SavedRunWithSession[], sessions: readonly SessionSummary[]): CaptureOption[] {
  const appRuns = runs
    .filter((r) => r.appIdentifier === app)
    .sort((a, b) => Number(b.isBaseline) - Number(a.isBaseline) || (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
  const inRuns = new Set(appRuns.map((r) => r.sessionId));
  const rest = sessions
    .filter((s) => s.app_identifier === app && !inRuns.has(s.id))
    .sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0));
  const options: CaptureOption[] = [
    ...appRuns.map((r) => ({ sessionId: r.sessionId, kind: "run" as const, label: r.name, baseline: r.isBaseline, capturing: false, startedAt: r.session.started_at })),
    ...rest.map((s) => ({
      sessionId: s.id,
      kind: "session" as const,
      label: `${s.device_model ?? s.device_id} · ${formatLocal(s.started_at)}`,
      baseline: false,
      capturing: isCapturing(s.status),
      startedAt: s.started_at,
    })),
  ];
  // Two captures with the same label (an imported copy, say) get the start of their session ID.
  const count = new Map<string, number>();
  for (const o of options) count.set(o.label, (count.get(o.label) ?? 0) + 1);
  return options.map((o) => ((count.get(o.label) ?? 0) > 1 ? { ...o, label: `${o.label} · ${o.sessionId.replace(/^ses_/, "").slice(0, 8)}` } : o));
}

// --- results ------------------------------------------------------------------------------

/** One line for a result: "3 attempts · 1 passed · 2 failed". */
export function summaryText(r: SequenceTestResult): string {
  const s = r.summary;
  if (s.attempts === 0) return "No attempt";
  const parts = [`${s.attempts} attempt${s.attempts === 1 ? "" : "s"}`, `${s.passed} passed`, `${s.failed} failed`];
  if (s.inProgress > 0) parts.push(`${s.inProgress} in progress`);
  return parts.join(" · ");
}

/** The Live tab's label: the latest attempt's progress ("2/5"), in the error tone when it has a finding. */
export function liveTabLabel(r: SequenceTestResult | null, stepCount: number): { text: string; tone: "error" | "ok" | null } {
  if (!r) return { text: "", tone: null };
  const last = r.attempts.at(-1);
  if (!last) return { text: `0/${stepCount}`, tone: null };
  const done = last.steps.filter((s) => s.status === "matched" || s.status === "out_of_order").length;
  return { text: `${done}/${stepCount}`, tone: last.findings > 0 ? "error" : last.status === "passed" ? "ok" : null };
}

/** "Step 1 (screen_view) never appeared; step 2 appeared 3 times." for a result without an attempt. */
export function noAttemptText(steps: readonly SequenceStep[], counts: readonly number[]): string {
  const title = (i: number) => `step ${i + 1} (${steps[i].label ?? steps[i].eventName})`;
  const first = `${title(0).replace(/^s/, "S")} never appeared`;
  const others = counts
    .slice(1)
    .map((n, k) => (n > 0 ? `${title(k + 1)} appeared ${n === 1 ? "once" : `${n} times`}` : null))
    .filter((x): x is string => x !== null);
  return `${[first, ...others].join("; ")}.`;
}

// --- throttling (the Live tab re-evaluates at most every 250 ms) -------------------------------

export const LIVE_EVAL_INTERVAL_MS = 250;

/**
 * When to run next, given the last run and now: immediately when the last run
 * is at least `interval` ago, otherwise at the end of the interval.
 */
export const nextEvalDelay = (lastRunAt: number | null, now: number, interval = LIVE_EVAL_INTERVAL_MS) =>
  lastRunAt === null ? 0 : Math.max(0, lastRunAt + interval - now);
