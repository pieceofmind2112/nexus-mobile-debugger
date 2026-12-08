/**
 * QA rule sets (spec §6E, Milestone 4): the `nexus-mobile.rules` file format.
 *
 * One rule set per app package. The schema is strict (unknown keys are
 * refused) and bounded, because a rule file can come from someone else.
 * Optional fields stay optional in the parsed value (no defaults are filled
 * in), so a rule set saved and read back is the same JSON.
 *
 * There is deliberately no "unexpected parameter" check: a parameter is never
 * flagged just because the rules (or GA4's recommended events) do not list it.
 *
 * Browser-safe: imports nothing from Node.
 */
import { z } from "zod";
import { AppIdentifierSchema } from "../schemas.ts";

export const RULES_FORMAT = "nexus-mobile.rules" as const;
/**
 * Bump on any incompatible change to the rule file. Version 2 (Milestone 13)
 * adds the optional `comparison` section; version 1 files are still read and
 * upgraded in memory (formatVersion 2, no `comparison`).
 */
export const RULES_FORMAT_VERSION = 2 as const;
/** Versions this code reads. */
export const READABLE_RULES_FORMAT_VERSIONS: readonly number[] = [1, 2];

export const RULE_LIMITS = {
  eventRules: 500,
  parametersPerEvent: 200,
  allowedValues: 1000,
  nameChars: 100,
  valueChars: 1000,
  patternChars: 200,
  /** Longest event name a custom pattern is tested against (Android caps names at 40). */
  patternInputChars: 256,
} as const;

/**
 * Types a rule can expect. `number` accepts `integer` too (an integer is a
 * number); `integer` accepts only `integer`. They are compared with the type
 * the device stated (an upload batch dump), never with a type guessed from text.
 */
export const ExpectedTypeSchema = z.enum(["string", "integer", "number", "boolean", "array", "object"]);
export type ExpectedType = z.infer<typeof ExpectedTypeSchema>;

/**
 * Checks on the exact logged text. They say what the text looks like, not
 * what type the app passed: Android prints the Long 3 and the String "3" the
 * same way.
 */
export const TextFormatSchema = z.enum(["integer_text", "decimal_text", "non_empty_text"]);
export type TextFormat = z.infer<typeof TextFormatSchema>;

export const TEXT_FORMAT_LABELS: Record<TextFormat, string> = {
  integer_text: "an integer (optional minus sign, then digits only)",
  decimal_text: "a decimal number (optional minus sign, digits, optionally a point and more digits)",
  non_empty_text: "non-blank text",
};

const name = z.string().min(1).max(RULE_LIMITS.nameChars);

export const ParameterRuleSchema = z
  .object({
    /** Matched against the logged name and the short name (e.g. `ga_screen` or `_sn`). */
    name,
    /** The event must carry this parameter. */
    required: z.boolean().optional(),
    /** Expected type; checkable only when an upload batch dump stated the type. */
    type: ExpectedTypeSchema.optional(),
    /** A check on the logged text, not the type. */
    textFormat: TextFormatSchema.optional(),
    /** The logged text must be exactly one of these. */
    allowedValues: z.array(z.string().max(RULE_LIMITS.valueChars)).min(1).max(RULE_LIMITS.allowedValues).optional(),
    /** Compare allowed values without regard to case (ASCII and Unicode lower-casing). */
    ignoreCase: z.boolean().optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.required === undefined && r.type === undefined && r.textFormat === undefined && r.allowedValues === undefined) {
      ctx.addIssue({ code: "custom", message: "a parameter rule needs at least one of required, type, textFormat, allowedValues" });
    }
    if (r.ignoreCase !== undefined && r.allowedValues === undefined) {
      ctx.addIssue({ code: "custom", path: ["ignoreCase"], message: "ignoreCase only applies to allowedValues" });
    }
  });
export type ParameterRule = z.infer<typeof ParameterRuleSchema>;

export const ItemsRuleSchema = z
  .object({
    /** The parameter holding the items. Default `items`. */
    parameter: name.optional(),
    minItems: z.number().int().min(0).max(200).optional(),
    /** Keys every item must have. */
    requiredKeys: z.array(name).max(50).optional(),
    /** Each group: every item must have at least one of these keys (GA4: item_id or item_name). */
    requireOneOf: z.array(z.array(name).min(2).max(10)).max(10).optional(),
    /** Expected JSON type of an item key, when the item has it. */
    keyTypes: z.record(name, ExpectedTypeSchema).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.keyTypes && Object.keys(r.keyTypes).length > 50) ctx.addIssue({ code: "custom", path: ["keyTypes"], message: "at most 50 keys" });
  });
export type ItemsRule = z.infer<typeof ItemsRuleSchema>;

export const EventRuleSchema = z
  .object({
    /** Matched exactly against the logged event name (or its short name). */
    eventName: name,
    description: z.string().max(2000).optional(),
    parameters: z.array(ParameterRuleSchema).max(RULE_LIMITS.parametersPerEvent).optional(),
    items: ItemsRuleSchema.optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const seen = new Set<string>();
    for (const [i, p] of (r.parameters ?? []).entries()) {
      if (seen.has(p.name)) ctx.addIssue({ code: "custom", path: ["parameters", i, "name"], message: `parameter ${JSON.stringify(p.name)} has two rules; merge them` });
      seen.add(p.name);
    }
  });
export type EventRule = z.infer<typeof EventRuleSchema>;

export const NAMING_PRESETS = {
  /** Lower-case words joined by single underscores, starting with a letter. */
  snake_case: "^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$",
} as const;

/** Compiles a user pattern as a whole-name match. Throws on an invalid pattern. */
export function compileNamePattern(pattern: string): RegExp {
  return new RegExp(`^(?:${pattern})$`, "u");
}

export const EventNameConventionSchema = z
  .object({
    enabled: z.boolean(),
    preset: z.enum(["snake_case", "custom"]),
    /** `custom` only. JavaScript regular expression matched against the whole name. */
    pattern: z.string().min(1).max(RULE_LIMITS.patternChars).optional(),
    maxLength: z.number().int().min(1).max(500).optional(),
    /** Also check events the SDK logged itself (origin `auto`, e.g. session_start). Default false. */
    checkAutoEvents: z.boolean().optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.preset === "custom") {
      if (r.pattern === undefined) {
        ctx.addIssue({ code: "custom", path: ["pattern"], message: "preset custom needs a pattern" });
        return;
      }
      try {
        compileNamePattern(r.pattern);
      } catch (e) {
        ctx.addIssue({ code: "custom", path: ["pattern"], message: `invalid regular expression: ${e instanceof Error ? e.message : String(e)}` });
      }
    } else if (r.pattern !== undefined) {
      ctx.addIssue({ code: "custom", path: ["pattern"], message: `pattern only applies to preset custom (${r.preset} is fixed)` });
    }
  });
export type EventNameConvention = z.infer<typeof EventNameConventionSchema>;

export const DuplicateRuleSchema = z
  .object({
    enabled: z.boolean(),
    /** Two events match when their device times are at most this far apart. */
    windowMs: z.number().int().min(0).max(60_000),
    /** Parameters left out of the comparison (by name or short name). */
    ignoreParameters: z.array(name).max(100),
  })
  .strict();
export type DuplicateRule = z.infer<typeof DuplicateRuleSchema>;

/**
 * Run comparison settings (formatVersion 2, Milestone 13). QA checks ignore
 * this section: it changes no finding.
 */
export const ComparisonSettingsSchema = z
  .object({
    /**
     * Parameters whose value differs on every run of this app (a per-session
     * id, a load time). Added to the built-in list (ga_session_id, ...):
     * value and type changes are skipped unless included. Name or short name.
     */
    volatileParameters: z.array(name).max(100).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const seen = new Set<string>();
    for (const [i, n] of (r.volatileParameters ?? []).entries()) {
      if (seen.has(n)) ctx.addIssue({ code: "custom", path: ["volatileParameters", i], message: `${JSON.stringify(n)} is listed twice` });
      seen.add(n);
    }
  });
export type ComparisonSettings = z.infer<typeof ComparisonSettingsSchema>;

const RuleSetV2Schema = z
  .object({
    format: z.literal(RULES_FORMAT),
    formatVersion: z.literal(RULES_FORMAT_VERSION),
    appIdentifier: AppIdentifierSchema,
    eventNameConvention: EventNameConventionSchema,
    duplicates: DuplicateRuleSchema,
    events: z.array(EventRuleSchema).max(RULE_LIMITS.eventRules),
    comparison: ComparisonSettingsSchema.optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const seen = new Set<string>();
    for (const [i, e] of r.events.entries()) {
      if (seen.has(e.eventName)) ctx.addIssue({ code: "custom", path: ["events", i, "eventName"], message: `event ${JSON.stringify(e.eventName)} has two rules; merge them` });
      seen.add(e.eventName);
    }
  });

/**
 * A version 1 rule set (no `comparison` section) read as version 2. Anything
 * else is left as it is for the schema to judge.
 */
export function upgradeRuleSet(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return data;
  const head = data as Record<string, unknown>;
  if (head.format !== RULES_FORMAT || head.formatVersion !== 1 || "comparison" in head) return data;
  return { ...head, formatVersion: RULES_FORMAT_VERSION };
}

/** A rule set of formatVersion 2, or 1 (upgraded on parse). */
export const RuleSetSchema = z.preprocess(upgradeRuleSet, RuleSetV2Schema);
export type RuleSet = z.infer<typeof RuleSetV2Schema>;

/** The app's own volatile parameters for run comparison. */
export const comparisonVolatile = (rs: RuleSet): string[] => rs.comparison?.volatileParameters ?? [];

/** The rules an app has before anyone edits them: only the duplicate heuristic. */
export function defaultRuleSet(appIdentifier: string): RuleSet {
  return {
    format: RULES_FORMAT,
    formatVersion: RULES_FORMAT_VERSION,
    appIdentifier,
    eventNameConvention: { enabled: false, preset: "snake_case" },
    duplicates: { enabled: true, windowMs: 1000, ignoreParameters: [] },
    events: [],
  };
}

export type RuleSetCheck = { ok: true; value: RuleSet } | { ok: false; code: string; issues: string[] };

/** Validates a rule file (untrusted). Issues name the path, e.g. `events.2.parameters.0.type`. */
export function checkRuleSet(data: unknown): RuleSetCheck {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { ok: false, code: "not_a_rule_set", issues: ["the file is not a JSON object"] };
  const head = data as Record<string, unknown>;
  if (head.format !== RULES_FORMAT) return { ok: false, code: "not_a_rule_set", issues: [`format is ${JSON.stringify(head.format)}, expected "${RULES_FORMAT}"`] };
  if (typeof head.formatVersion !== "number" || !READABLE_RULES_FORMAT_VERSIONS.includes(head.formatVersion)) {
    return {
      ok: false,
      code: "unsupported_version",
      issues: [`formatVersion ${JSON.stringify(head.formatVersion)} is not supported (this version reads ${READABLE_RULES_FORMAT_VERSIONS.join(" and ")})`],
    };
  }
  if (head.formatVersion === 1 && "comparison" in head) return { ok: false, code: "invalid_rules", issues: ["comparison: needs formatVersion 2"] };
  const r = RuleSetSchema.safeParse(data);
  if (!r.success) return { ok: false, code: "invalid_rules", issues: r.error.issues.slice(0, 30).map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`) };
  return { ok: true, value: r.data };
}
