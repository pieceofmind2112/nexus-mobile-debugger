/**
 * Sequences (Milestone 17, richer checks in Milestone 19): an expected journey
 * of one app, written down as ordered steps, and tested on a capture. Shared by
 * the agent and the browser (browser-safe: imports nothing from Node).
 *
 * - A step is an event name (matched against the logged name or short name,
 *   as QA rules do) plus optional conditions on its parameters. Every check
 *   reads the logged `rawValue` text; nothing is parsed into another type or
 *   coerced (numbers are compared as decimal text, exactly).
 * - A condition can compare with a parameter of an earlier step's event in
 *   the same attempt (`same_as_step`).
 * - Attempts are found automatically: an event matching step 1, when the open
 *   attempt is not waiting for it as its next step, starts a new attempt.
 * - Strict mode flags other events between the steps, except those on the
 *   sequence's ignore list. Non-strict mode checks order only.
 * - A missing (or waiting) step lists its near misses: events with its name
 *   that failed a condition, and why.
 * - Results are computed on read and never stored.
 *
 * The walking rules are listed on `evaluateSequence`.
 */
import { z } from "zod";
import { compareEventOrder } from "./compare.ts";
import { AppIdentifierSchema, type NormalizedEvent } from "./schemas.ts";

export const SEQUENCE_FORMAT = "nexus-mobile.sequence" as const;
/** Written by this version. Version 1 (Milestone 17) is still read, and upgraded. */
export const SEQUENCE_FORMAT_VERSION = 2 as const;
export const SEQUENCE_READABLE_VERSIONS: readonly number[] = [1, 2];

export const SEQUENCE_LIMITS = {
  nameChars: 120,
  descriptionChars: 2000,
  steps: 50,
  conditionsPerStep: 20,
  ignoredEvents: 100,
  eventNameChars: 100,
  labelChars: 120,
  valueChars: 1000,
  oneOfValues: 100,
  patternChars: 200,
  /** Longest logged text a pattern is tested against. */
  patternInputChars: 1000,
  /** Longest logged text read as a plain number. */
  numberInputChars: 100,
  /** Near-miss events listed per step (all are counted). */
  nearMisses: 3,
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
const parameterName = z.string().min(1, "is empty").max(SEQUENCE_LIMITS.eventNameChars);
const valueText = z.string().max(SEQUENCE_LIMITS.valueChars);

/** A bound of a number check: decimal text, e.g. `"10"`, `"-0.5"`. */
export const DECIMAL_BOUND = /^-?\d{1,30}(?:\.\d{1,30})?$/;
const decimal = z.string().regex(DECIMAL_BOUND, "is not a plain decimal number (like 10, -2 or 0.5)");

/** Compiles a pattern as a whole-value match. Throws on an invalid pattern. */
export function compileValuePattern(pattern: string, ignoreCase = false): RegExp {
  return new RegExp(`^(?:${pattern})$`, ignoreCase ? "iu" : "u");
}

export const CONDITION_CHECKS = ["present", "absent", "equals", "not_equals", "contains", "one_of", "pattern", "number", "same_as_step"] as const;
export type ConditionCheck = (typeof CONDITION_CHECKS)[number];
export const CONDITION_CHECK_LABELS: Record<ConditionCheck, string> = {
  present: "is present",
  absent: "is absent",
  equals: "equals",
  not_equals: "does not equal",
  contains: "contains",
  one_of: "is one of",
  pattern: "matches pattern",
  number: "number",
  same_as_step: "same as step",
};

export const NUMBER_OPS = ["gt", "gte", "lt", "lte", "eq", "between"] as const;
export type NumberOp = (typeof NUMBER_OPS)[number];
export const NUMBER_OP_SYMBOLS: Record<NumberOp, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", between: "between" };

const ignoreCase = z.boolean().optional();

export const SequenceConditionSchema = z
  .discriminatedUnion("check", [
    z.object({ parameter: parameterName, check: z.literal("present") }).strict(),
    z.object({ parameter: parameterName, check: z.literal("absent") }).strict(),
    z.object({ parameter: parameterName, check: z.literal("equals"), value: valueText, ignoreCase }).strict(),
    z.object({ parameter: parameterName, check: z.literal("not_equals"), value: valueText, ignoreCase }).strict(),
    z.object({ parameter: parameterName, check: z.literal("contains"), value: valueText.min(1, "is empty"), ignoreCase }).strict(),
    z
      .object({ parameter: parameterName, check: z.literal("one_of"), values: z.array(valueText).min(1, "needs at least one value").max(SEQUENCE_LIMITS.oneOfValues), ignoreCase })
      .strict(),
    z.object({ parameter: parameterName, check: z.literal("pattern"), pattern: z.string().min(1, "is empty").max(SEQUENCE_LIMITS.patternChars), ignoreCase }).strict(),
    z.object({ parameter: parameterName, check: z.literal("number"), op: z.enum(NUMBER_OPS), value: decimal.optional(), min: decimal.optional(), max: decimal.optional() }).strict(),
    z
      .object({ parameter: parameterName, check: z.literal("same_as_step"), step: z.number().int().min(1).max(SEQUENCE_LIMITS.steps), stepParameter: parameterName.optional(), ignoreCase })
      .strict(),
  ])
  .superRefine((c, ctx) => {
    if (c.check === "one_of") {
      const seen = new Set<string>();
      for (const [i, v] of c.values.entries()) {
        if (seen.has(v)) ctx.addIssue({ code: "custom", path: ["values", i], message: `${JSON.stringify(v)} is listed twice` });
        seen.add(v);
      }
    } else if (c.check === "pattern") {
      try {
        compileValuePattern(c.pattern, c.ignoreCase);
      } catch (e) {
        // The engine's message repeats the whole wrapped pattern ("Invalid regular expression: /^(?:menu_()$/u: Unterminated group"); keep the reason.
        const m = e instanceof Error ? e.message : String(e);
        ctx.addIssue({ code: "custom", path: ["pattern"], message: `invalid regular expression: ${m.replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, "")}` });
      }
    } else if (c.check === "number") {
      if (c.op === "between") {
        if (c.value !== undefined) ctx.addIssue({ code: "custom", path: ["value"], message: "between takes min and max, not value" });
        if (c.min === undefined) ctx.addIssue({ code: "custom", path: ["min"], message: "between needs min" });
        if (c.max === undefined) ctx.addIssue({ code: "custom", path: ["max"], message: "between needs max" });
        if (c.min !== undefined && c.max !== undefined && DECIMAL_BOUND.test(c.min) && DECIMAL_BOUND.test(c.max) && compareDecimalText(c.min, c.max) > 0) {
          ctx.addIssue({ code: "custom", path: ["max"], message: `is below min (${c.min})` });
        }
      } else {
        if (c.value === undefined) ctx.addIssue({ code: "custom", path: ["value"], message: `${NUMBER_OP_SYMBOLS[c.op]} needs a value` });
        if (c.min !== undefined) ctx.addIssue({ code: "custom", path: ["min"], message: "min only applies to between" });
        if (c.max !== undefined) ctx.addIssue({ code: "custom", path: ["max"], message: "max only applies to between" });
      }
    }
  });
export type SequenceCondition = z.infer<typeof SequenceConditionSchema>;

/** A condition with a stable key order, to find one listed twice. */
const conditionKey = (c: SequenceCondition) => JSON.stringify(c, Object.keys(c).sort());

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
      const key = conditionKey(c);
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["conditions", i], message: "the same condition is listed twice" });
      seen.add(key);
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
    for (const [i, st] of s.steps.entries()) {
      for (const [k, c] of (st.conditions ?? []).entries()) {
        if (c.check === "same_as_step" && c.step >= i + 1) {
          ctx.addIssue({ code: "custom", path: ["steps", i, "conditions", k, "step"], message: `must refer to an earlier step (this is step ${i + 1})` });
        }
      }
    }
  });
export type Sequence = z.infer<typeof SequenceSchema>;

// --- version 1 (Milestone 17), read and upgraded ---------------------------------------

const V1ConditionSchema = z
  .object({ parameter: parameterName, equals: valueText.optional(), ignoreCase: z.boolean().optional() })
  .strict()
  .superRefine((c, ctx) => {
    if (c.ignoreCase !== undefined && c.equals === undefined) ctx.addIssue({ code: "custom", path: ["ignoreCase"], message: "ignoreCase only applies with equals" });
  });
const V1StepSchema = z
  .object({ eventName, label: z.string().min(1, "is empty").max(SEQUENCE_LIMITS.labelChars).optional(), conditions: z.array(V1ConditionSchema).max(SEQUENCE_LIMITS.conditionsPerStep).optional() })
  .strict()
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    for (const [i, c] of (s.conditions ?? []).entries()) {
      if (seen.has(c.parameter)) ctx.addIssue({ code: "custom", path: ["conditions", i, "parameter"], message: `parameter ${JSON.stringify(c.parameter)} has two conditions; merge them` });
      seen.add(c.parameter);
    }
  });
const V1SequenceSchema = z
  .object({
    format: z.literal(SEQUENCE_FORMAT),
    formatVersion: z.literal(1),
    appIdentifier: AppIdentifierSchema,
    name: SequenceNameSchema,
    description: z.string().max(SEQUENCE_LIMITS.descriptionChars).optional(),
    strict: z.boolean(),
    ignoredEvents: z.array(eventName).max(SEQUENCE_LIMITS.ignoredEvents),
    steps: z.array(V1StepSchema).min(1, "a sequence needs at least one step").max(SEQUENCE_LIMITS.steps),
  })
  .strict();

/** A version 1 condition as version 2: no `equals` is *present*; `equals` is *equals* with `value`. */
function upgradeV1Condition(c: z.infer<typeof V1ConditionSchema>): SequenceCondition {
  if (c.equals === undefined) return { parameter: c.parameter, check: "present" };
  return c.ignoreCase ? { parameter: c.parameter, check: "equals", value: c.equals, ignoreCase: true } : { parameter: c.parameter, check: "equals", value: c.equals };
}

export type SequenceCheck = { ok: true; value: Sequence } | { ok: false; code: string; issues: string[] };

const FIELD_WORDS: Readonly<Record<string, string>> = {
  eventName: "event name",
  ignoreCase: "ignore case",
  ignoredEvents: "ignored events",
  appIdentifier: "app",
  formatVersion: "format version",
  stepParameter: "step parameter",
  op: "operator",
};

/** Where an issue is, in words: `["steps", 1, "conditions", 0, "parameter"]` → "Step 2, condition 1, parameter". */
export function issuePlace(path: readonly PropertyKey[]): string {
  const parts: string[] = [];
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    const next = path[i + 1];
    if (typeof next === "number" && (key === "steps" || key === "conditions" || key === "ignoredEvents" || key === "values")) {
      const word = key === "steps" ? "step" : key === "conditions" ? "condition" : key === "values" ? "value" : "ignored event";
      parts.push(`${word} ${next + 1}`);
      i++;
    } else if (typeof key === "number") parts.push(`item ${key + 1}`);
    else parts.push(FIELD_WORDS[String(key)] ?? String(key));
  }
  const text = parts.join(", ") || "file";
  return text[0].toUpperCase() + text.slice(1);
}

const issueTexts = (e: z.ZodError) => e.issues.slice(0, 30).map((i) => `${issuePlace(i.path)}: ${i.message}`);

/**
 * Validates a sequence document (untrusted). Issues name the place in words,
 * e.g. "Step 3, condition 1, value: …". A version 1 document is upgraded:
 * the value returned is always version 2.
 */
export function checkSequence(data: unknown): SequenceCheck {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { ok: false, code: "not_a_sequence", issues: ["the file is not a JSON object"] };
  const head = data as Record<string, unknown>;
  if (head.format !== SEQUENCE_FORMAT) return { ok: false, code: "not_a_sequence", issues: [`format is ${JSON.stringify(head.format)}, expected "${SEQUENCE_FORMAT}"`] };
  if (head.formatVersion === 1) {
    const r1 = V1SequenceSchema.safeParse(data);
    if (!r1.success) return { ok: false, code: "invalid_sequence", issues: issueTexts(r1.error) };
    const { steps, ...rest } = r1.data;
    const upgraded = {
      ...rest,
      formatVersion: SEQUENCE_FORMAT_VERSION,
      steps: steps.map(({ conditions, ...st }) => (conditions ? { ...st, conditions: conditions.map(upgradeV1Condition) } : st)),
    };
    const r = SequenceSchema.safeParse(upgraded);
    return r.success ? { ok: true, value: r.data } : { ok: false, code: "invalid_sequence", issues: issueTexts(r.error) };
  }
  if (head.formatVersion !== SEQUENCE_FORMAT_VERSION) {
    return { ok: false, code: "unsupported_version", issues: [`formatVersion ${JSON.stringify(head.formatVersion)} is not supported (this version reads ${SEQUENCE_READABLE_VERSIONS.join(" and ")})`] };
  }
  const r = SequenceSchema.safeParse(data);
  if (!r.success) return { ok: false, code: "invalid_sequence", issues: issueTexts(r.error) };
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

const anyCase = (c: { ignoreCase?: boolean }) => (c.ignoreCase ? " (any case)" : "");

/**
 * One condition as text, e.g. `firebase_screen = "Home"`, `value ≥ 10`,
 * `item_id = step 1's item_id`. Values are quoted as JSON strings.
 */
export function oneConditionText(c: SequenceCondition): string {
  const p = c.parameter;
  switch (c.check) {
    case "present":
      return `${p} present`;
    case "absent":
      return `${p} absent`;
    case "equals":
      return `${p} = ${JSON.stringify(c.value)}${anyCase(c)}`;
    case "not_equals":
      return `${p} ≠ ${JSON.stringify(c.value)}${anyCase(c)}`;
    case "contains":
      return `${p} contains ${JSON.stringify(c.value)}${anyCase(c)}`;
    case "one_of":
      return c.values.length <= 3 ? `${p} one of ${c.values.map((v) => JSON.stringify(v)).join(", ")}${anyCase(c)}` : `${p} one of ${c.values.length} values${anyCase(c)}`;
    case "pattern":
      return `${p} matches /${c.pattern}/${anyCase(c)}`;
    case "number":
      return c.op === "between" ? `${p} between ${c.min} and ${c.max}` : `${p} ${NUMBER_OP_SYMBOLS[c.op]} ${c.value}`;
    case "same_as_step":
      return `${p} = step ${c.step}'s ${c.stepParameter ?? p}${anyCase(c)}`;
  }
}

/** One line describing a step's conditions, e.g. `firebase_screen = "Home", item_id present`. */
export const conditionText = (s: SequenceStep): string => (s.conditions ?? []).map(oneConditionText).join(", ");

/** The step's conditions compare with another step. */
export const refersToStep = (c: SequenceCondition) => c.check === "same_as_step";
export const hasCrossStep = (s: SequenceStep) => (s.conditions ?? []).some(refersToStep);

// --- decimal text ------------------------------------------------------------------------

/** Logged text read as a number: digits, an optional minus sign and fraction. No `+`, exponent, spaces or separators. */
export const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?$/;

interface Dec {
  neg: boolean;
  int: string;
  frac: string;
}
function readDec(t: string): Dec {
  const neg = t.startsWith("-");
  const [i, f = ""] = (neg ? t.slice(1) : t).split(".");
  const int = i.replace(/^0+/, "");
  const frac = f.replace(/0+$/, "");
  return { neg: neg && (int !== "" || frac !== ""), int, frac };
}
function compareMagnitude(a: Dec, b: Dec): number {
  if (a.int.length !== b.int.length) return a.int.length < b.int.length ? -1 : 1;
  if (a.int !== b.int) return a.int < b.int ? -1 : 1;
  const n = Math.max(a.frac.length, b.frac.length);
  const fa = a.frac.padEnd(n, "0");
  const fb = b.frac.padEnd(n, "0");
  return fa === fb ? 0 : fa < fb ? -1 : 1;
}
/**
 * Compares two plain decimal texts exactly (no floating point): -1, 0 or 1.
 * `-0` equals `0`, `1.50` equals `1.5`, and integers beyond 2^53 compare correctly.
 */
export function compareDecimalText(a: string, b: string): number {
  const x = readDec(a);
  const y = readDec(b);
  if (x.neg !== y.neg) return x.neg ? -1 : 1;
  const m = compareMagnitude(x, y);
  return x.neg ? -m : m;
}

// --- matching -------------------------------------------------------------------------

/** The event's logged name or short name is this name (the QA rules' rule). */
export const eventHasName = (e: Pick<NormalizedEvent, "eventName" | "eventShortName">, name: string) => e.eventName === name || (e.eventShortName !== undefined && e.eventShortName === name);

const findParameter = (e: NormalizedEvent, name: string) => e.parameters.find((x) => x.name === name || (x.shortName !== undefined && x.shortName === name));

/** What the conditions of a step can see of the attempt: the event matched to step j (0-based), or null. */
export interface ConditionContext {
  stepEvent(j: number): NormalizedEvent | null;
}
const NO_ATTEMPT: ConditionContext = { stepEvent: () => null };

/**
 * A failed condition: the reason (never containing a captured value), the
 * logged text, and for *same as step* the earlier step's logged text.
 */
export type ConditionOutcome = { ok: true } | { ok: false; reason: string; loggedValue: string | null; comparedValue?: string };
const OK: ConditionOutcome = { ok: true };
const fail = (reason: string, loggedValue: string | null, comparedValue?: string): ConditionOutcome =>
  comparedValue === undefined ? { ok: false, reason, loggedValue } : { ok: false, reason, loggedValue, comparedValue };

const patternCache = new Map<string, RegExp>();
function cachedPattern(p: string, ignoreCase: boolean): RegExp {
  const key = `${ignoreCase ? "i" : "-"}${p}`;
  let re = patternCache.get(key);
  if (!re) {
    re = compileValuePattern(p, ignoreCase);
    if (patternCache.size > 100) patternCache.clear();
    patternCache.set(key, re);
  }
  return re;
}

/**
 * Checks one condition on an event. Every check but *absent* needs the
 * parameter logged. The reason is short text for the near-miss list, without
 * the parameter name (`does not equal "Home"`). Captured text is never in the
 * reason: it is in `loggedValue` and `comparedValue`, so it can be redacted.
 */
export function checkCondition(e: NormalizedEvent, c: SequenceCondition, ctx: ConditionContext = NO_ATTEMPT): ConditionOutcome {
  const p = findParameter(e, c.parameter);
  if (c.check === "absent") return p ? fail("logged", p.rawValue) : OK;
  if (!p) return fail("not logged", null);
  const raw = p.rawValue;
  const fold = (t: string) => ("ignoreCase" in c && c.ignoreCase ? t.toLowerCase() : t);
  const cs = anyCase(c as { ignoreCase?: boolean });
  switch (c.check) {
    case "present":
      return OK;
    case "equals":
      return fold(raw) === fold(c.value) ? OK : fail(`does not equal ${JSON.stringify(c.value)}${cs}`, raw);
    case "not_equals":
      return fold(raw) !== fold(c.value) ? OK : fail(`equals ${JSON.stringify(c.value)}${cs}`, raw);
    case "contains":
      return fold(raw).includes(fold(c.value)) ? OK : fail(`does not contain ${JSON.stringify(c.value)}${cs}`, raw);
    case "one_of": {
      const v = fold(raw);
      return c.values.some((x) => fold(x) === v) ? OK : fail(`is not one of the ${c.values.length} value${c.values.length === 1 ? "" : "s"}${cs}`, raw);
    }
    case "pattern":
      if (raw.length > SEQUENCE_LIMITS.patternInputChars) return fail(`longer than ${SEQUENCE_LIMITS.patternInputChars.toLocaleString("en-US")} characters; not tested`, raw);
      return cachedPattern(c.pattern, c.ignoreCase ?? false).test(raw) ? OK : fail(`does not match /${c.pattern}/${cs}`, raw);
    case "number": {
      if (raw.length > SEQUENCE_LIMITS.numberInputChars || !PLAIN_NUMBER.test(raw)) return fail("is not a plain number", raw);
      if (c.op === "between") {
        const ok = compareDecimalText(raw, c.min!) >= 0 && compareDecimalText(raw, c.max!) <= 0;
        return ok ? OK : fail(`is not between ${c.min} and ${c.max}`, raw);
      }
      const d = compareDecimalText(raw, c.value!);
      const ok = c.op === "gt" ? d > 0 : c.op === "gte" ? d >= 0 : c.op === "lt" ? d < 0 : c.op === "lte" ? d <= 0 : d === 0;
      return ok ? OK : fail(`is not ${NUMBER_OP_SYMBOLS[c.op]} ${c.value}`, raw);
    }
    case "same_as_step": {
      const other = ctx.stepEvent(c.step - 1);
      if (!other) return fail(`step ${c.step} was not matched in this attempt`, raw);
      const name = c.stepParameter ?? c.parameter;
      const q = findParameter(other, name);
      if (!q) return fail(`step ${c.step} did not log ${name}`, raw);
      return fold(raw) === fold(q.rawValue) ? OK : fail(`does not equal step ${c.step}'s ${name}${cs}`, raw, q.rawValue);
    }
  }
}

/** The condition holds on the event (see `checkCondition`). */
export const conditionHolds = (e: NormalizedEvent, c: SequenceCondition, ctx: ConditionContext = NO_ATTEMPT) => checkCondition(e, c, ctx).ok;

/** The event's name and every condition of the step match. Without a context, conditions on another step do not hold. */
export const stepMatches = (e: NormalizedEvent, s: SequenceStep, ctx: ConditionContext = NO_ATTEMPT) =>
  eventHasName(e, s.eventName) && (s.conditions ?? []).every((c) => conditionHolds(e, c, ctx));

/** The event's name and the step's conditions that do not refer to another step match (for counts without an attempt). */
const stepMatchesOwn = (e: NormalizedEvent, s: SequenceStep) => eventHasName(e, s.eventName) && (s.conditions ?? []).every((c) => refersToStep(c) || conditionHolds(e, c));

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

/**
 * One failed condition of a near miss: its 0-based index in the step's
 * conditions, why, the logged text, and for *same as step* the earlier step's
 * logged text.
 */
export const NearMissConditionSchema = z.object({
  condition: z.number().int().min(0),
  reason: z.string(),
  loggedValue: z.string().nullable(),
  comparedValue: z.string().optional(),
});
export type NearMissCondition = z.infer<typeof NearMissConditionSchema>;

/**
 * Milestone 19: events with a step's name that failed one of its conditions.
 * `events` holds the first few in device-time order; `total` counts all.
 */
export const NearMissesSchema = z.object({
  total: z.number().int().min(1),
  events: z.array(z.object({ eventId: z.string(), eventName: z.string(), failed: z.array(NearMissConditionSchema).min(1) })),
});
export type NearMisses = z.infer<typeof NearMissesSchema>;

export const SequenceAttemptSchema = z.object({
  /** 1-based, in device-time order. */
  index: z.number().int().min(1),
  status: AttemptStatusSchema,
  startEventId: z.string(),
  /** The attempt's last event: the one before the next attempt starts, or the window's last. */
  endEventId: z.string(),
  steps: z.array(
    z.object({
      step: z.number().int().min(0),
      status: StepStatusSchema,
      eventId: z.string().nullable(),
      /** Milestone 19: only on a missing or waiting step with conditions, when an event with its name failed one. */
      nearMisses: NearMissesSchema.optional(),
    }),
  ),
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
  /**
   * Only when there is no attempt: how many window events match each step
   * (its name and its conditions that do not refer to another step).
   */
  stepCounts: z.array(z.number().int().nonnegative()).nullable(),
  /** Milestone 19, only when there is no attempt: near misses of each step that never matched (else null). */
  stepNearMisses: z.array(NearMissesSchema.nullable()).nullable().optional(),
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
 * every condition of step k match; a condition on step j compares with the
 * event matched to step j in the open attempt, and fails while there is none):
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
 *
 * Near misses (Milestone 19): a missing or waiting step lists the attempt's
 * events with its name that are not tied to a step (not a step, out of order or
 * duplicate) and fail one of its conditions, checked against the attempt's
 * final matched events. Without an attempt, each step that never matched lists
 * them over the whole window, with its own conditions only.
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

  const byId = new Map(win.map((e) => [e.id, e] as const));
  const contextOf = (a: OpenAttempt): ConditionContext => ({
    stepEvent: (j) => {
      const id = a.stepEvents[j];
      return id === null || id === undefined ? null : (byId.get(id) ?? null);
    },
  });

  for (const e of win) {
    const ctx = cur ? contextOf(cur) : undefined;
    const matches = (k: number) => stepMatches(e, steps[k], ctx);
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
    const ctx = contextOf(a);
    const stepResults = a.states.map((s, k) => {
      const status: StepStatus =
        s === "matched" ? "matched" : s === "out_of_order" ? "out_of_order" : s === "skipped" ? "missing" : last && opts.open ? "waiting" : "missing";
      const base = { step: k, status, eventId: a.stepEvents[k] };
      if (status !== "missing" && status !== "waiting") return base;
      const candidates = evs.filter((x) => x.mark !== "step" && x.mark !== "out_of_order" && x.mark !== "duplicate").map((x) => byId.get(x.eventId)!);
      const nearMisses = findNearMisses(candidates, steps[k], ctx, false);
      return nearMisses ? { ...base, nearMisses } : base;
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
    ...noAttempt(win, steps, attempts.length === 0),
  };
}

/**
 * Near misses of a step among `events`: those with its name that fail at
 * least one condition. `ownOnly` leaves out conditions on another step (no
 * attempt to compare with). Null when there is none, or the step has no
 * condition to fail.
 */
function findNearMisses(events: readonly NormalizedEvent[], step: SequenceStep, ctx: ConditionContext, ownOnly: boolean): NearMisses | null {
  const conds = step.conditions ?? [];
  if (conds.length === 0) return null;
  let total = 0;
  const listed: NearMisses["events"] = [];
  for (const e of events) {
    if (!eventHasName(e, step.eventName)) continue;
    const failed: NearMissCondition[] = [];
    for (const [i, c] of conds.entries()) {
      if (ownOnly && refersToStep(c)) continue;
      const o = checkCondition(e, c, ctx);
      if (!o.ok) failed.push(o.comparedValue === undefined ? { condition: i, reason: o.reason, loggedValue: o.loggedValue } : { condition: i, reason: o.reason, loggedValue: o.loggedValue, comparedValue: o.comparedValue });
    }
    if (failed.length === 0) continue;
    total++;
    if (listed.length < SEQUENCE_LIMITS.nearMisses) listed.push({ eventId: e.id, eventName: e.eventName, failed });
  }
  return total > 0 ? { total, events: listed } : null;
}

function noAttempt(win: readonly NormalizedEvent[], steps: readonly SequenceStep[], none: boolean): Pick<SequenceTestResult, "stepCounts" | "stepNearMisses"> {
  if (!none) return { stepCounts: null, stepNearMisses: null };
  const stepCounts = steps.map((s) => win.filter((e) => stepMatchesOwn(e, s)).length);
  const stepNearMisses = steps.map((s, k) => (stepCounts[k] > 0 ? null : findNearMisses(win, s, NO_ATTEMPT, true)));
  return { stepCounts, stepNearMisses };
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
