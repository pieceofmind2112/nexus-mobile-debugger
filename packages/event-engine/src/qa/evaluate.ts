/**
 * QA rule evaluation (spec §6E). Pure and deterministic: the same events and
 * rule set always give the same results, in the same order. The agent (export,
 * findings endpoint) and the browser (Live stream, Timeline) run this same code.
 *
 * Every result names the event, the rule (`rulePath`) and the target
 * (the parameter and its index, or an item path such as `items[1].item_id`).
 *
 * Statuses:
 *  - `pass`: the rule held.
 *  - `fail`: the rule did not hold, on what was logged.
 *  - `warning`: the duplicate heuristic matched. Only the heuristic warns, and
 *    a heuristic match is never a proof of a duplicate.
 *  - `not_checkable`: the capture does not carry what the rule needs (for
 *    example the type of a value read from log text). Never counted as a failure
 *    or a pass.
 *
 * Results never copy a captured value: messages describe the problem and the
 * UI shows the value from the event. So redacting an export cannot miss a
 * value hidden in a finding. Values in `expected` come from the rule set.
 *
 * Nothing here converts a value: text checks read `rawValue` exactly; type
 * checks read the `type` the device stated, never `value`.
 */
import type { NormalizedEvent, Parameter, ParamType } from "../schemas.ts";
import {
  compileNamePattern,
  NAMING_PRESETS,
  RULE_LIMITS,
  TEXT_FORMAT_LABELS,
  type DuplicateRule,
  type EventRule,
  type ExpectedType,
  type ItemsRule,
  type ParameterRule,
  type RuleSet,
  type TextFormat,
} from "./rules.ts";

/** Bump when a check's logic changes (exports record it). */
export const QA_ENGINE_VERSION = "1.0.0";

export type QaCheck = "required" | "type" | "text_format" | "allowed_values" | "event_name" | "items_structure" | "duplicate";
export type QaStatus = "pass" | "fail" | "warning" | "not_checkable";

export const QA_CHECK_LABELS: Record<QaCheck, string> = {
  required: "required parameter",
  type: "parameter type",
  text_format: "logged text format",
  allowed_values: "allowed values",
  event_name: "event name convention",
  items_structure: "items structure",
  duplicate: "possible duplicate (heuristic)",
};

export const QA_STATUS_LABELS: Record<QaStatus, string> = {
  pass: "pass",
  fail: "fail",
  warning: "warning (heuristic)",
  not_checkable: "not checkable",
};

export type QaTarget =
  | { kind: "event" }
  /** `index`: position in `event.parameters`; null when the parameter is missing. */
  | { kind: "parameter"; name: string; index: number | null }
  /** `path`: e.g. `items`, `items[1]`, `items[1].item_id`. */
  | { kind: "item"; parameter: string; index: number; path: string };

export interface QaResult {
  /** Stable for the same event, check, target and rule. */
  id: string;
  eventId: string;
  eventName: string;
  check: QaCheck;
  status: QaStatus;
  /** True only for the duplicate check. */
  heuristic: boolean;
  /** Where the rule is in the rule set, e.g. `events[purchase].parameters[currency].allowedValues`. */
  rulePath: string;
  /** Readable form, e.g. `purchase › currency › allowed values`. */
  ruleLabel: string;
  target: QaTarget;
  /** What happened. Never contains a captured value. */
  message: string;
  /** What the rule expects, from the rule set. */
  expected?: string;
  /** Duplicate heuristic: the other events that matched. */
  relatedEventIds?: string[];
}

export const isFinding = (r: QaResult) => r.status !== "pass";

export interface QaSummary {
  events: number;
  eventsWithFindings: number;
  pass: number;
  fail: number;
  warning: number;
  not_checkable: number;
}

// --- helpers -------------------------------------------------------------------

const ruleKey = (s: string) => `[${s}]`;

function targetKey(t: QaTarget): string {
  switch (t.kind) {
    case "event":
      return "event";
    case "parameter":
      return `param:${t.name}:${t.index ?? "missing"}`;
    case "item":
      return `item:${t.index}:${t.path}`;
  }
}

function result(e: NormalizedEvent, r: Omit<QaResult, "id" | "eventId" | "eventName" | "heuristic"> & { heuristic?: boolean }): QaResult {
  return {
    id: `${e.id}|${r.check}|${targetKey(r.target)}|${r.rulePath}`,
    eventId: e.id,
    eventName: e.eventName,
    heuristic: r.heuristic ?? false,
    ...r,
  };
}

const paramMatches = (p: Parameter, ruleName: string) => p.name === ruleName || p.shortName === ruleName;

/** The type the device stated for this parameter, or null when it is not known. */
export function statedType(p: Parameter): ParamType | null {
  return p.typeSource === "upload_batch" && p.type !== "unknown" ? p.type : null;
}

const typeAccepts = (expected: ExpectedType, actual: ParamType): boolean => expected === actual || (expected === "number" && actual === "integer");

const TEXT_FORMATS: Record<TextFormat, (t: string) => boolean> = {
  integer_text: (t) => /^-?\d+$/.test(t),
  decimal_text: (t) => /^-?\d+(?:\.\d+)?$/.test(t),
  non_empty_text: (t) => t.trim().length > 0,
};

/** JSON type of a typed value (inside a structured `items` value). `integer` for whole numbers. */
export function jsonTypeOf(v: unknown): ParamType {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  switch (typeof v) {
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "number":
      return Number.isInteger(v) ? "integer" : "number";
    case "object":
      return "object";
    default:
      return "unknown";
  }
}

/** A Java array printed as its identity, e.g. `[Landroid.os.Bundle;@1a2b3c`: the contents were not logged. */
export const JAVA_ARRAY_IDENTITY = /^\[L[\w.$]+;@[0-9a-fA-F]+$/;

// --- per-event checks ---------------------------------------------------------

function findEventRule(e: NormalizedEvent, rules: RuleSet): EventRule | undefined {
  return rules.events.find((r) => r.eventName === e.eventName) ?? (e.eventShortName ? rules.events.find((r) => r.eventName === e.eventShortName) : undefined);
}

function parameterChecks(e: NormalizedEvent, er: EventRule, pr: ParameterRule): QaResult[] {
  const out: QaResult[] = [];
  const base = `events${ruleKey(er.eventName)}.parameters${ruleKey(pr.name)}`;
  const label = `${er.eventName} › ${pr.name}`;
  const hits = e.parameters.flatMap((p, i) => (paramMatches(p, pr.name) ? [{ p, i }] : []));

  if (pr.required) {
    out.push(
      result(e, {
        check: "required",
        status: hits.length > 0 ? "pass" : "fail",
        rulePath: `${base}.required`,
        ruleLabel: `${label} › required`,
        target: { kind: "parameter", name: pr.name, index: hits[0]?.i ?? null },
        message: hits.length > 0 ? `${pr.name} is present` : `${pr.name} is missing: the event was logged without it`,
        expected: "present",
      }),
    );
  }

  for (const { p, i } of hits) {
    const target: QaTarget = { kind: "parameter", name: p.name, index: i };
    if (pr.type) {
      const t = statedType(p);
      out.push(
        result(e, {
          check: "type",
          status: t === null ? "not_checkable" : typeAccepts(pr.type, t) ? "pass" : "fail",
          rulePath: `${base}.type`,
          ruleLabel: `${label} › type`,
          target,
          message:
            t === null
              ? "type not known: the value was read from log text, which does not carry a type (only an upload batch dump states one)"
              : typeAccepts(pr.type, t)
                ? `type is ${t} (stated by an upload batch dump)`
                : `type is ${t} (stated by an upload batch dump), expected ${pr.type}`,
          expected: pr.type,
        }),
      );
    }
    if (pr.textFormat) {
      const ok = TEXT_FORMATS[pr.textFormat](p.rawValue);
      out.push(
        result(e, {
          check: "text_format",
          status: ok ? "pass" : "fail",
          rulePath: `${base}.textFormat`,
          ruleLabel: `${label} › logged text format`,
          target,
          message: `logged text ${ok ? "looks" : "does not look"} like ${TEXT_FORMAT_LABELS[pr.textFormat]} (a check on the text, not on the type)`,
          expected: pr.textFormat,
        }),
      );
    }
    if (pr.allowedValues) {
      const fold = (s: string) => (pr.ignoreCase ? s.toLowerCase() : s);
      const ok = pr.allowedValues.some((v) => fold(v) === fold(p.rawValue));
      const n = pr.allowedValues.length;
      out.push(
        result(e, {
          check: "allowed_values",
          status: ok ? "pass" : "fail",
          rulePath: `${base}.allowedValues`,
          ruleLabel: `${label} › allowed values`,
          target,
          message: ok
            ? `logged text is one of the ${n} allowed value${n === 1 ? "" : "s"}`
            : `logged text is not one of the ${n} allowed value${n === 1 ? "" : "s"}${pr.ignoreCase ? " (ignoring case)" : " (exact, case-sensitive)"}`,
          expected: JSON.stringify(pr.allowedValues),
        }),
      );
    }
  }
  return out;
}

function itemsChecks(e: NormalizedEvent, er: EventRule, ir: ItemsRule): QaResult[] {
  const param = ir.parameter ?? "items";
  const rulePath = `events${ruleKey(er.eventName)}.items`;
  const ruleLabel = `${er.eventName} › ${param} › structure`;
  const out: QaResult[] = [];
  const hits = e.parameters.flatMap((p, i) => (paramMatches(p, param) ? [{ p, i }] : []));
  // Absent items: a structure check has nothing to read. Use `required` to make absence a failure.
  for (const { p, i } of hits) {
    const at = (path: string): QaTarget => ({ kind: "item", parameter: p.name, index: i, path });
    const one = (status: QaStatus, path: string, message: string, expected?: string) =>
      out.push(result(e, { check: "items_structure", status, rulePath, ruleLabel, target: at(path), message, ...(expected !== undefined ? { expected } : {}) }));
    const t = statedType(p);

    if (t === null || !(t === "array" && Array.isArray(p.value))) {
      if (t !== null && t !== "array") {
        one("fail", p.name, `${p.name} has type ${t} (stated by an upload batch dump), expected an array of item objects`, "array");
      } else if (JAVA_ARRAY_IDENTITY.test(p.rawValue)) {
        one("not_checkable", p.name, `${p.name} was logged as a Java array identity: the items themselves were not logged`);
      } else {
        one(
          "not_checkable",
          p.name,
          `${p.name} is only available as logged text; its structure is not parsed because no verified log format for nested items exists (docs/technical-spike.md §2.5)`,
        );
      }
      continue;
    }

    const items = p.value as unknown[];
    const before = out.length;
    if (ir.minItems !== undefined && items.length < ir.minItems) {
      one("fail", p.name, `${p.name} has ${items.length} item${items.length === 1 ? "" : "s"}, fewer than ${ir.minItems}`, `at least ${ir.minItems}`);
    }
    for (const [k, item] of items.entries()) {
      const path = `${p.name}[${k}]`;
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        one("fail", path, `${path} is ${jsonTypeOf(item)}, expected an object`, "object");
        continue;
      }
      const obj = item as Record<string, unknown>;
      const has = (key: string) => Object.hasOwn(obj, key);
      for (const key of ir.requiredKeys ?? []) if (!has(key)) one("fail", `${path}.${key}`, `${path} has no ${key}`, "present");
      for (const group of ir.requireOneOf ?? []) {
        if (!group.some(has)) one("fail", path, `${path} has none of ${group.join(", ")}`, `one of ${group.join(", ")}`);
      }
      for (const [key, expected] of Object.entries(ir.keyTypes ?? {})) {
        if (!has(key)) continue;
        const actual = jsonTypeOf(obj[key]);
        if (!typeAccepts(expected, actual)) one("fail", `${path}.${key}`, `${path}.${key} is ${actual}, expected ${expected}`, expected);
      }
    }
    if (out.length === before) one("pass", p.name, `${items.length} item${items.length === 1 ? "" : "s"} checked; structure matches the rule`);
  }
  return out;
}

const patternCache = new Map<string, RegExp>();
function cachedPattern(p: string): RegExp {
  let re = patternCache.get(p);
  if (!re) {
    re = compileNamePattern(p);
    if (patternCache.size > 100) patternCache.clear();
    patternCache.set(p, re);
  }
  return re;
}

function nameCheck(e: NormalizedEvent, c: RuleSet["eventNameConvention"]): QaResult[] {
  if (!c.enabled) return [];
  if (e.origin === "auto" && !c.checkAutoEvents) return [];
  const rulePath = "eventNameConvention";
  const ruleLabel = `event name convention (${c.preset})`;
  const problems: string[] = [];
  let checkable = true;
  if (c.maxLength !== undefined && e.eventName.length > c.maxLength) problems.push(`is ${e.eventName.length} characters, more than ${c.maxLength}`);
  const pattern = c.preset === "custom" ? (c.pattern ?? "") : NAMING_PRESETS[c.preset];
  if (e.eventName.length > RULE_LIMITS.patternInputChars) {
    checkable = problems.length > 0;
    if (!checkable) {
      return [
        result(e, {
          check: "event_name",
          status: "not_checkable",
          rulePath,
          ruleLabel,
          target: { kind: "event" },
          message: `name is longer than ${RULE_LIMITS.patternInputChars} characters; not tested against the pattern`,
          expected: pattern,
        }),
      ];
    }
  } else if (!cachedPattern(pattern).test(e.eventName)) {
    problems.push(`does not match ${c.preset === "custom" ? "the custom pattern" : "snake_case"}`);
  }
  return [
    result(e, {
      check: "event_name",
      status: problems.length > 0 ? "fail" : "pass",
      rulePath,
      ruleLabel,
      target: { kind: "event" },
      message: problems.length > 0 ? `event name ${problems.join(" and ")}` : `event name matches ${c.preset === "custom" ? "the custom pattern" : "snake_case"}`,
      expected: c.maxLength !== undefined ? `${pattern} (at most ${c.maxLength} characters)` : pattern,
    }),
  ];
}

/** Checks of one event that do not depend on other events. */
export function evaluateEvent(e: NormalizedEvent, rules: RuleSet): QaResult[] {
  const out = nameCheck(e, rules.eventNameConvention);
  const er = findEventRule(e, rules);
  if (er) {
    for (const pr of er.parameters ?? []) out.push(...parameterChecks(e, er, pr));
    if (er.items) out.push(...itemsChecks(e, er, er.items));
  }
  return out;
}

// --- duplicate heuristic ------------------------------------------------------

/**
 * The parameter signature the heuristic compares: (name, exact logged text)
 * pairs, sorted (Android logs Bundle hash order), minus ignored parameters.
 */
export function duplicateSignature(e: NormalizedEvent, ignore: readonly string[]): string {
  const pairs = e.parameters.filter((p) => !ignore.some((n) => paramMatches(p, n))).map((p) => [p.name, p.rawValue] as const);
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return JSON.stringify(pairs);
}

/**
 * Heuristic: events of the same session, device, app, name and record kind,
 * with the same parameters (exact logged text), whose device times are within
 * `windowMs` of the previous match. Chains: A~B and B~C put A, B and C together.
 * Every event gets one result: `warning` when it matched, `pass` when not,
 * `not_checkable` without a device time.
 */
export function findDuplicates(events: readonly NormalizedEvent[], cfg: DuplicateRule): QaResult[] {
  if (!cfg.enabled) return [];
  const rulePath = "duplicates";
  const ruleLabel = `possible duplicate (heuristic, ${cfg.windowMs} ms)`;
  const expected = `no other event with the same name and parameters within ${cfg.windowMs} ms${cfg.ignoreParameters.length > 0 ? ` (ignoring ${cfg.ignoreParameters.join(", ")})` : ""}`;
  const groups = new Map<string, NormalizedEvent[]>();
  const byId = new Map<string, QaResult>();
  for (const e of events) {
    if (e.timestamps.deviceEpochMs === null) {
      byId.set(
        e.id,
        result(e, { check: "duplicate", status: "not_checkable", heuristic: true, rulePath, ruleLabel, target: { kind: "event" }, message: "no device time was logged, so the time window cannot be applied", expected }),
      );
      continue;
    }
    const key = JSON.stringify([e.sessionId, e.device.id, e.app.packageName, e.eventName, e.capture.recordKind, duplicateSignature(e, cfg.ignoreParameters)]);
    const g = groups.get(key);
    if (g) g.push(e);
    else groups.set(key, [e]);
  }
  for (const g of groups.values()) {
    g.sort((a, b) => (a.timestamps.deviceEpochMs as number) - (b.timestamps.deviceEpochMs as number) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let cluster: NormalizedEvent[] = [];
    const flush = () => {
      for (const e of cluster) {
        if (cluster.length === 1) {
          byId.set(
            e.id,
            result(e, { check: "duplicate", status: "pass", heuristic: true, rulePath, ruleLabel, target: { kind: "event" }, message: `no other ${e.eventName} event with the same parameters within ${cfg.windowMs} ms`, expected }),
          );
        } else {
          const others = cluster.filter((o) => o.id !== e.id);
          byId.set(
            e.id,
            result(e, {
              check: "duplicate",
              status: "warning",
              heuristic: true,
              rulePath,
              ruleLabel,
              target: { kind: "event" },
              message: `possible duplicate (heuristic): ${others.length} other ${e.eventName} event${others.length === 1 ? "" : "s"} with identical parameters (exact logged text) within ${cfg.windowMs} ms of each other. The app may have logged it twice on purpose; this does not prove a duplicate`,
              expected,
              relatedEventIds: others.map((o) => o.id),
            }),
          );
        }
      }
    };
    for (const e of g) {
      const prev = cluster.at(-1);
      if (prev && (e.timestamps.deviceEpochMs as number) - (prev.timestamps.deviceEpochMs as number) > cfg.windowMs) {
        flush();
        cluster = [];
      }
      cluster.push(e);
    }
    flush();
  }
  // In input order.
  return events.flatMap((e) => {
    const r = byId.get(e.id);
    return r ? [r] : [];
  });
}

// --- whole session ------------------------------------------------------------

/**
 * All results for a list of events (one session), in event order: per event,
 * the naming check, parameter checks (rule order), items, then the duplicate
 * heuristic.
 */
export function evaluateEvents(events: readonly NormalizedEvent[], rules: RuleSet): QaResult[] {
  const dup = new Map(findDuplicates(events, rules.duplicates).map((r) => [r.eventId, r]));
  return events.flatMap((e) => {
    const out = evaluateEvent(e, rules);
    const d = dup.get(e.id);
    if (d) out.push(d);
    return out;
  });
}

export function groupByEvent(results: readonly QaResult[]): Map<string, QaResult[]> {
  const m = new Map<string, QaResult[]>();
  for (const r of results) {
    const list = m.get(r.eventId);
    if (list) list.push(r);
    else m.set(r.eventId, [r]);
  }
  return m;
}

export function summarize(results: readonly QaResult[], eventCount: number): QaSummary {
  const s: QaSummary = { events: eventCount, eventsWithFindings: 0, pass: 0, fail: 0, warning: 0, not_checkable: 0 };
  const withFindings = new Set<string>();
  for (const r of results) {
    s[r.status]++;
    if (r.status === "fail" || r.status === "warning") withFindings.add(r.eventId);
  }
  s.eventsWithFindings = withFindings.size;
  return s;
}

/** Counts per status for one event's results. */
export function countStatuses(results: readonly QaResult[]): Record<QaStatus, number> {
  const c: Record<QaStatus, number> = { pass: 0, fail: 0, warning: 0, not_checkable: 0 };
  for (const r of results) c[r.status]++;
  return c;
}
