/**
 * Sequences (Milestone 17): an expected journey of one app, written down as
 * ordered steps, and tested on a capture. Shared by the agent and the browser
 * (browser-safe: imports nothing from Node).
 *
 * - A step is an event name (matched against the logged name or short name,
 *   as QA rules do) plus optional conditions: a parameter that must be present,
 *   or whose logged `rawValue` text must equal a given text. Nothing is parsed
 *   or coerced.
 * - Attempts are found automatically: an event matching step 1, when the open
 *   attempt is not waiting for it as its next step, starts a new attempt.
 * - Strict mode flags other events between the steps, except those on the
 *   sequence's ignore list. Non-strict mode checks order only.
 * - Results are computed on read and never stored.
 *
 * The walking rules are listed on `evaluateSequence`.
 */
import { z } from "zod";
import { compareEventOrder } from "./compare.ts";
import { AppIdentifierSchema, type NormalizedEvent } from "./schemas.ts";

export const SEQUENCE_FORMAT = "nexus-mobile.sequence" as const;
export const SEQUENCE_FORMAT_VERSION = 1 as const;

export const SEQUENCE_LIMITS = {
  nameChars: 120,
  descriptionChars: 2000,
  steps: 50,
  conditionsPerStep: 20,
  ignoredEvents: 100,
  eventNameChars: 100,
  labelChars: 120,
  valueChars: 1000,
} as const;

/**
 * GA4's automatically collected app events that land in the middle of a
 * journey. New sequences start with this ignore list. `screen_view` is not on
 * it: it is usually a step.
 */
export const DEFAULT_IGNORED_EVENTS: readonly string[] = [
  "user_engagement",
  "session_start",
  "first_open",
  "app_update",
  "os_update",
  "app_exception",
  "firebase_campaign",
];

const eventName = z.string().min(1, "is empty").max(SEQUENCE_LIMITS.eventNameChars);

export const SequenceConditionSchema = z
  .object({
    /** Matched against the parameter's logged name or its short name. */
    parameter: z.string().min(1, "is empty").max(SEQUENCE_LIMITS.eventNameChars),
    /** The logged text must equal this. Omitted: the parameter must be present. */
    equals: z.string().max(SEQUENCE_LIMITS.valueChars).optional(),
    /** Compare `equals` after lower-casing both sides. */
    ignoreCase: z.boolean().optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.ignoreCase !== undefined && c.equals === undefined) ctx.addIssue({ code: "custom", path: ["ignoreCase"], message: "ignoreCase only applies with equals" });
  });
export type SequenceCondition = z.infer<typeof SequenceConditionSchema>;

export const SequenceStepSchema = z
  .object({
    eventName,
    /** Shown instead of the event name. */
    label: z.string().min(1, "is empty").max(SEQUENCE_LIMITS.labelChars).optional(),
    conditions: z.array(SequenceConditionSchema).max(SEQUENCE_LIMITS.conditionsPerStep).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    for (const [i, c] of (s.conditions ?? []).entries()) {
      if (seen.has(c.parameter)) ctx.addIssue({ code: "custom", path: ["conditions", i, "parameter"], message: `parameter ${JSON.stringify(c.parameter)} has two conditions; merge them` });
      seen.add(c.parameter);
    }
  });
export type SequenceStep = z.infer<typeof SequenceStepSchema>;

export const SequenceNameSchema = z.string().trim().min(1, "the name is empty").max(SEQUENCE_LIMITS.nameChars);

export const SequenceSchema = z
  .object({
    format: z.literal(SEQUENCE_FORMAT),
    formatVersion: z.literal(SEQUENCE_FORMAT_VERSION),
    appIdentifier: AppIdentifierSchema,
    name: SequenceNameSchema,
    description: z.string().max(SEQUENCE_LIMITS.descriptionChars).optional(),
    strict: z.boolean(),
    ignoredEvents: z.array(eventName).max(SEQUENCE_LIMITS.ignoredEvents),
    steps: z.array(SequenceStepSchema).min(1, "a sequence needs at least one step").max(SEQUENCE_LIMITS.steps),
  })
  .strict()
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    for (const [i, n] of s.ignoredEvents.entries()) {
      if (seen.has(n)) ctx.addIssue({ code: "custom", path: ["ignoredEvents", i], message: `${JSON.stringify(n)} is listed twice` });
      seen.add(n);
    }
  });
export type Sequence = z.infer<typeof SequenceSchema>;

export type SequenceCheck = { ok: true; value: Sequence } | { ok: false; code: string; issues: string[] };

const FIELD_WORDS: Readonly<Record<string, string>> = {
  eventName: "event name",
  equals: "value",
  ignoreCase: "ignore case",
  ignoredEvents: "ignored events",
  appIdentifier: "app",
  formatVersion: "format version",
};

/** Where an issue is, in words: `["steps", 1, "conditions", 0, "parameter"]` → "Step 2, condition 1, parameter". */
export function issuePlace(path: readonly PropertyKey[]): string {
  const parts: string[] = [];
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    const next = path[i + 1];
    if (typeof next === "number" && (key === "steps" || key === "conditions" || key === "ignoredEvents")) {
      const word = key === "steps" ? "step" : key === "conditions" ? "condition" : "ignored event";
      parts.push(`${word} ${next + 1}`);
      i++;
    } else if (typeof key === "number") parts.push(`item ${key + 1}`);
    else parts.push(FIELD_WORDS[String(key)] ?? String(key));
  }
  const text = parts.join(", ") || "file";
  return text[0].toUpperCase() + text.slice(1);
}

/** Validates a sequence document (untrusted). Issues name the place in words, e.g. "Step 3, condition 1, value: …". */
export function checkSequence(data: unknown): SequenceCheck {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { ok: false, code: "not_a_sequence", issues: ["the file is not a JSON object"] };
  const head = data as Record<string, unknown>;
  if (head.format !== SEQUENCE_FORMAT) return { ok: false, code: "not_a_sequence", issues: [`format is ${JSON.stringify(head.format)}, expected "${SEQUENCE_FORMAT}"`] };
  if (head.formatVersion !== SEQUENCE_FORMAT_VERSION) {
    return { ok: false, code: "unsupported_version", issues: [`formatVersion ${JSON.stringify(head.formatVersion)} is not supported (this version reads ${SEQUENCE_FORMAT_VERSION})`] };
  }
  const r = SequenceSchema.safeParse(data);
  if (!r.success) return { ok: false, code: "invalid_sequence", issues: r.error.issues.slice(0, 30).map((i) => `${issuePlace(i.path)}: ${i.message}`) };
  return { ok: true, value: r.data };
}

/** A new sequence: one empty-named step is not valid, so it starts with `screen_view`. */
export function newSequence(appIdentifier: string, name = "New sequence"): Sequence {
  return {
    format: SEQUENCE_FORMAT,
    formatVersion: SEQUENCE_FORMAT_VERSION,
    appIdentifier,
    name,
    strict: true,
    ignoredEvents: [...DEFAULT_IGNORED_EVENTS],
    steps: [{ eventName: "screen_view" }],
  };
}

/** What a step is called on screen: its label, or its event name. */
export const stepTitle = (s: SequenceStep) => s.label ?? s.eventName;

/** One line describing a step's conditions, e.g. `firebase_screen = "Home", item_id present`. */
export function conditionText(s: SequenceStep): string {
  return (s.conditions ?? [])
    .map((c) => (c.equals === undefined ? `${c.parameter} present` : `${c.parameter} = ${JSON.stringify(c.equals)}${c.ignoreCase ? " (any case)" : ""}`))
    .join(", ");
}

// --- matching -------------------------------------------------------------------------

/** The event's logged name or short name is this name (the QA rules' rule). */
export const eventHasName = (e: Pick<NormalizedEvent, "eventName" | "eventShortName">, name: string) => e.eventName === name || (e.eventShortName !== undefined && e.eventShortName === name);

export function conditionHolds(e: NormalizedEvent, c: SequenceCondition): boolean {
  const p = e.parameters.find((x) => x.name === c.parameter || (x.shortName !== undefined && x.shortName === c.parameter));
  if (!p) return false;
  if (c.equals === undefined) return true;
  return c.ignoreCase ? p.rawValue.toLowerCase() === c.equals.toLowerCase() : p.rawValue === c.equals;
}

/** The event's name and every condition of the step match. */
export const stepMatches = (e: NormalizedEvent, s: SequenceStep) => eventHasName(e, s.eventName) && (s.conditions ?? []).every((c) => conditionHolds(e, c));

// --- result ---------------------------------------------------------------------------

export const STEP_STATUSES = ["matched", "out_of_order", "missing", "waiting"] as const;
export const StepStatusSchema = z.enum(STEP_STATUSES);
export type StepStatus = z.infer<typeof StepStatusSchema>;
export const STEP_STATUS_LABELS: Record<StepStatus, string> = { matched: "matched", out_of_order: "out of order", missing: "missing", waiting: "waiting" };

/**
 * What an event in an attempt is:
 * - `step`: it matched a step in order;
 * - `out_of_order`: it matched a step that was skipped earlier;
 * - `duplicate`: it matched a step already matched;
 * - `unexpected`: strict mode, not a step and not on the ignore list;
 * - `ignored`: on the ignore list;
 * - `other`: non-strict mode, not a step;
 * - `after`: an unexpected event after the attempt's last step event (not flagged).
 */
export const EVENT_MARKS = ["step", "out_of_order", "duplicate", "unexpected", "ignored", "other", "after"] as const;
export const EventMarkSchema = z.enum(EVENT_MARKS);
export type EventMark = z.infer<typeof EventMarkSchema>;
export const EVENT_MARK_LABELS: Record<EventMark, string> = {
  step: "step",
  out_of_order: "out of order",
  duplicate: "duplicate",
  unexpected: "unexpected",
  ignored: "ignored",
  other: "not a step",
  after: "after the journey",
};

export const ATTEMPT_STATUSES = ["passed", "failed", "in_progress"] as const;
export const AttemptStatusSchema = z.enum(ATTEMPT_STATUSES);
export type AttemptStatus = z.infer<typeof AttemptStatusSchema>;
export const ATTEMPT_STATUS_LABELS: Record<AttemptStatus, string> = { passed: "passed", failed: "failed", in_progress: "in progress" };

export const SequenceAttemptSchema = z.object({
  /** 1-based, in device-time order. */
  index: z.number().int().min(1),
  status: AttemptStatusSchema,
  startEventId: z.string(),
  /** The attempt's last event: the one before the next attempt starts, or the window's last. */
  endEventId: z.string(),
  steps: z.array(z.object({ step: z.number().int().min(0), status: StepStatusSchema, eventId: z.string().nullable() })),
  events: z.array(z.object({ eventId: z.string(), eventName: z.string(), mark: EventMarkSchema, step: z.number().int().min(0).nullable() })),
  findings: z.number().int().nonnegative(),
});
export type SequenceAttempt = z.infer<typeof SequenceAttemptSchema>;

export const SequenceTestResultSchema = z.object({
  windowEventCount: z.number().int().nonnegative(),
  /** Window events before the first attempt (counted, not flagged). */
  beforeFirstAttempt: z.number().int().nonnegative(),
  attempts: z.array(SequenceAttemptSchema),
  summary: z.object({
    attempts: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    inProgress: z.number().int().nonnegative(),
  }),
  /** Only when there is no attempt: how many window events match each step. */
  stepCounts: z.array(z.number().int().nonnegative()).nullable(),
});
export type SequenceTestResult = z.infer<typeof SequenceTestResultSchema>;

export class SequenceWindowError extends Error {
  readonly code: "window_event_not_found" | "window_reversed";
  constructor(code: "window_event_not_found" | "window_reversed", message: string) {
    super(message);
    this.code = code;
  }
}

export interface SequenceTestOptions {
  /** First event of the window (included). */
  from?: string | null;
  /** Last event of the window (included). */
  to?: string | null;
  /** The capture is still running: the last attempt's unreached steps are waiting, not missing. */
  open?: boolean;
}

/** The events a test looks at: device-time order (`compareEventOrder`), cut at `from` and `to` (both included). */
export function sequenceWindow(events: readonly NormalizedEvent[], opts: Pick<SequenceTestOptions, "from" | "to"> = {}): NormalizedEvent[] {
  const sorted = [...events].sort(compareEventOrder);
  let start = 0;
  let end = sorted.length - 1;
  if (opts.from) {
    start = sorted.findIndex((e) => e.id === opts.from);
    if (start < 0) throw new SequenceWindowError("window_event_not_found", "the start event is not in this capture");
  }
  if (opts.to) {
    end = sorted.findIndex((e) => e.id === opts.to);
    if (end < 0) throw new SequenceWindowError("window_event_not_found", "the end event is not in this capture");
  }
  if (start > end) throw new SequenceWindowError("window_reversed", "the start event comes after the end event");
  return sorted.slice(start, end + 1);
}

type Working = "pending" | "matched" | "skipped" | "out_of_order";

interface OpenAttempt {
  states: Working[];
  stepEvents: Array<string | null>;
  events: Array<{ eventId: string; eventName: string; mark: EventMark; step: number | null }>;
  /** Next step expected (0-based). */
  cursor: number;
  /** Index in `events` of the last event tied to a step. */
  lastLinked: number;
}

/**
 * Tests a capture against a sequence. Pure.
 *
 * Each window event, in device-time order ("matches step k": its name and
 * every condition of step k match):
 * 1. No attempt open: an event matching step 1 starts one; any other is
 *    counted in `beforeFirstAttempt`.
 * 2. An attempt waiting for step c:
 *    1. matches step c: step c is matched;
 *    2. else matches step 1 (and c > 1): the attempt closes and a new one starts;
 *    3. else matches a later step k: steps c … k−1 are skipped, step k is matched;
 *    4. else matches an earlier step j: a skipped step j becomes out of order
 *       with this event; otherwise the event is a duplicate of step j;
 *    5. else on the ignore list: ignored;
 *    6. else unexpected (strict) or not a step (non-strict).
 * 3. Closing: unexpected events after the last step event become *after the
 *    journey*; unreached steps are missing, or waiting in the last attempt when
 *    `open`; skipped steps that never came are missing.
 *
 * Findings: missing and out-of-order steps, unexpected events, and duplicates
 * in strict mode. An attempt with a finding failed; else one with a waiting
 * step is in progress; else it passed.
 */
export function evaluateSequence(events: readonly NormalizedEvent[], sequence: Sequence, opts: SequenceTestOptions = {}): SequenceTestResult {
  const win = sequenceWindow(events, opts);
  const steps = sequence.steps;
  const n = steps.length;
  const ignored = sequence.ignoredEvents;
  const closed: OpenAttempt[] = [];
  let cur: OpenAttempt | null = null;
  let before = 0;

  const start = (e: NormalizedEvent): OpenAttempt => {
    const a: OpenAttempt = { states: steps.map(() => "pending"), stepEvents: steps.map(() => null), events: [], cursor: 1, lastLinked: 0 };
    a.states[0] = "matched";
    a.stepEvents[0] = e.id;
    a.events.push({ eventId: e.id, eventName: e.eventName, mark: "step", step: 0 });
    return a;
  };

  for (const e of win) {
    const matches = (k: number) => stepMatches(e, steps[k]);
    if (!cur) {
      if (matches(0)) cur = start(e);
      else before++;
      continue;
    }
    const a: OpenAttempt = cur;
    const push = (mark: EventMark, step: number | null) => {
      a.events.push({ eventId: e.id, eventName: e.eventName, mark, step });
      if (mark === "step" || mark === "out_of_order") a.lastLinked = a.events.length - 1;
    };
    const c = a.cursor;
    if (c < n && matches(c)) {
      a.states[c] = "matched";
      a.stepEvents[c] = e.id;
      a.cursor = c + 1;
      push("step", c);
      continue;
    }
    if (c > 0 && matches(0)) {
      closed.push(a);
      cur = start(e);
      continue;
    }
    let later = -1;
    for (let k = c + 1; k < n; k++) {
      if (matches(k)) {
        later = k;
        break;
      }
    }
    if (later >= 0) {
      for (let k = c; k < later; k++) a.states[k] = "skipped";
      a.states[later] = "matched";
      a.stepEvents[later] = e.id;
      a.cursor = later + 1;
      push("step", later);
      continue;
    }
    let skipped = -1;
    let earlier = -1;
    for (let j = 0; j < Math.min(c, n); j++) {
      if (!matches(j)) continue;
      if (a.states[j] === "skipped") {
        skipped = j;
        break;
      }
      if (earlier < 0) earlier = j;
    }
    if (skipped >= 0) {
      a.states[skipped] = "out_of_order";
      a.stepEvents[skipped] = e.id;
      push("out_of_order", skipped);
      continue;
    }
    if (earlier >= 0) {
      push("duplicate", earlier);
      continue;
    }
    if (ignored.some((name) => eventHasName(e, name))) push("ignored", null);
    else push(sequence.strict ? "unexpected" : "other", null);
  }
  if (cur) closed.push(cur);

  const attempts: SequenceAttempt[] = closed.map((a, i) => {
    const last = i === closed.length - 1;
    const evs = a.events.map((x, idx) => (x.mark === "unexpected" && idx > a.lastLinked ? { ...x, mark: "after" as const } : x));
    const stepResults = a.states.map((s, k) => {
      const status: StepStatus =
        s === "matched" ? "matched" : s === "out_of_order" ? "out_of_order" : s === "skipped" ? "missing" : last && opts.open ? "waiting" : "missing";
      return { step: k, status, eventId: a.stepEvents[k] };
    });
    const findings =
      stepResults.filter((s) => s.status === "missing" || s.status === "out_of_order").length +
      evs.filter((x) => x.mark === "unexpected" || (sequence.strict && x.mark === "duplicate")).length;
    const status: AttemptStatus = findings > 0 ? "failed" : stepResults.some((s) => s.status === "waiting") ? "in_progress" : "passed";
    return { index: i + 1, status, startEventId: evs[0].eventId, endEventId: evs[evs.length - 1].eventId, steps: stepResults, events: evs, findings };
  });

  return {
    windowEventCount: win.length,
    beforeFirstAttempt: before,
    attempts,
    summary: {
      attempts: attempts.length,
      passed: attempts.filter((a) => a.status === "passed").length,
      failed: attempts.filter((a) => a.status === "failed").length,
      inProgress: attempts.filter((a) => a.status === "in_progress").length,
    },
    stepCounts: attempts.length === 0 ? steps.map((s) => win.filter((e) => stepMatches(e, s)).length) : null,
  };
}

// --- API shapes (agent <-> browser) ----------------------------------------------------

/** A stored sequence (`GET /api/sequences`, and the answer to a create or update). */
export const StoredSequenceSchema = z.object({
  id: z.string(),
  revision: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  sequence: SequenceSchema,
});
export type StoredSequence = z.infer<typeof StoredSequenceSchema>;

/** `GET /api/sequences?app=`: newest updated first. */
export const SequenceListSchema = z.object({ sequences: z.array(StoredSequenceSchema) });
export type SequenceList = z.infer<typeof SequenceListSchema>;

/** `POST /api/sequences`. The sequence is checked with `checkSequence`. */
export const CreateSequenceBodySchema = z.object({ sequence: z.unknown() }).strict();
/** `PUT /api/sequences/:id`. A stale `baseRevision` gets 409 `sequence_changed`. */
export const UpdateSequenceBodySchema = z.object({ sequence: z.unknown(), baseRevision: z.number().int().min(1) }).strict();
export const SequenceListQuerySchema = z.object({ app: AppIdentifierSchema.optional() }).strict();
export const SequenceTestQuerySchema = z
  .object({ session: z.string().min(1).max(128), from: z.string().min(1).max(128).optional(), to: z.string().min(1).max(128).optional() })
  .strict();

/** `GET /api/sequences/:id/test?session=&from=&to=`. */
export const SequenceTestResponseSchema = z.object({
  sequence: StoredSequenceSchema,
  session: z.object({ id: z.string(), appIdentifier: z.string(), startedAt: z.string(), status: z.string(), deviceModel: z.string().nullable() }),
  /** The session was still capturing: the last attempt's unreached steps are waiting. */
  open: z.boolean(),
  result: SequenceTestResultSchema,
});
export type SequenceTestResponse = z.infer<typeof SequenceTestResponseSchema>;

/** WebSocket `sequences.changed`: a sequence of this app was created, changed or deleted. Pages re-read. */
export const SequencesChangedSchema = z.object({ appIdentifier: z.string() });
export type SequencesChanged = z.infer<typeof SequencesChangedSchema>;

/** The file name an exported sequence is saved as: `<app>-<name>.sequence.json`, with unsafe characters replaced. */
export function sequenceFileName(s: Pick<Sequence, "appIdentifier" | "name">): string {
  const safe = (t: string) =>
    t
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  return `${safe(s.appIdentifier) || "app"}-${safe(s.name) || "sequence"}.sequence.json`;
}
