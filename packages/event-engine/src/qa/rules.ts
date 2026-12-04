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
// legacy-ga4md: the Milestone 7 id, still in saved rule sets (the database) and in older files. Read as RULES_FORMAT; never written. Remove in M9.
export const LEGACY_RULES_FORMAT = "ga4md.rules" as const;
/** A rule file's format id, either name. */
export const isRulesFormat = (f: unknown) => f === RULES_FORMAT || f === LEGACY_RULES_FORMAT;
/** Bump on any incompatible change to the rule file. */
export const RULES_FORMAT_VERSION = 1 as const;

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

export const RuleSetSchema = z
  .object({
    /** Read as either id, always the new one in the parsed value (legacy-ga4md: drop LEGACY_RULES_FORMAT in M9). */
    format: z.literal([RULES_FORMAT, LEGACY_RULES_FORMAT]).transform(() => RULES_FORMAT),
    formatVersion: z.literal(RULES_FORMAT_VERSION),
    appIdentifier: AppIdentifierSchema,
    eventNameConvention: EventNameConventionSchema,
    duplicates: DuplicateRuleSchema,
    events: z.array(EventRuleSchema).max(RULE_LIMITS.eventRules),
  })
  .strict()
  .superRefine((r, ctx) => {
    const seen = new Set<string>();
    for (const [i, e] of r.events.entries()) {
      if (seen.has(e.eventName)) ctx.addIssue({ code: "custom", path: ["events", i, "eventName"], message: `event ${JSON.stringify(e.eventName)} has two rules; merge them` });
      seen.add(e.eventName);
    }
  });
export type RuleSet = z.infer<typeof RuleSetSchema>;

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
  if (!isRulesFormat(head.format)) return { ok: false, code: "not_a_rule_set", issues: [`format is ${JSON.stringify(head.format)}, expected "${RULES_FORMAT}"`] };
  if (head.formatVersion !== RULES_FORMAT_VERSION) {
    return { ok: false, code: "unsupported_version", issues: [`formatVersion ${JSON.stringify(head.formatVersion)} is not supported (this version reads ${RULES_FORMAT_VERSION})`] };
  }
  const r = RuleSetSchema.safeParse(data);
  if (!r.success) return { ok: false, code: "invalid_rules", issues: r.error.issues.slice(0, 30).map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`) };
  return { ok: true, value: r.data };
}
