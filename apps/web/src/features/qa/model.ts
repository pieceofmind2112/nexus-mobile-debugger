/**
 * QA view model (Milestone 4). Pure functions only: the Live stream, the
 * Inspector, the Session Timeline and the QA Rules page call these, and the
 * tests drive them directly. Findings are computed with the same engine the
 * agent uses (`evaluateEvents`), never stored.
 */
import {
  checkRuleSet,
  evaluateEvents,
  groupByEvent,
  QA_CHECK_LABELS,
  RULES_FORMAT,
  SESSION_EXPORT_FORMAT,
  TEXT_FORMAT_LABELS,
  type EventRule,
  type NormalizedEvent,
  type QaResult,
  type QaStatus,
  type RuleSet,
  type RuleSetCheck,
} from "@nexus-mobile/event-engine/protocol";
import { plural } from "../../lib/plural.ts";

// --- findings ------------------------------------------------------------------

/** Results per event id. No rules (still loading, or failed): no results. */
export function findingsFor(events: Iterable<NormalizedEvent>, rules: RuleSet | null): ReadonlyMap<string, QaResult[]> {
  if (!rules) return new Map();
  return groupByEvent(evaluateEvents([...events], rules));
}

export interface QaCounts {
  fail: number;
  warning: number;
  not_checkable: number;
  pass: number;
}

export function countResults(results: readonly QaResult[] | undefined): QaCounts {
  const c: QaCounts = { fail: 0, warning: 0, not_checkable: 0, pass: 0 };
  for (const r of results ?? []) c[r.status]++;
  return c;
}

/** Session-wide counts; `events` counts events with a failure or a heuristic warning. */
export function totals(byEvent: ReadonlyMap<string, QaResult[]>): QaCounts & { events: number } {
  const t = { fail: 0, warning: 0, not_checkable: 0, pass: 0, events: 0 };
  for (const rs of byEvent.values()) {
    const c = countResults(rs);
    t.fail += c.fail;
    t.warning += c.warning;
    t.not_checkable += c.not_checkable;
    t.pass += c.pass;
    if (c.fail + c.warning > 0) t.events++;
  }
  return t;
}

export const QA_FILTERS = ["any", "findings", "none", "fail", "warning", "not_checkable"] as const;
export type QaFilter = (typeof QA_FILTERS)[number];
export const QA_FILTER_LABELS: Record<QaFilter, string> = {
  any: "Any QA result",
  findings: "With QA findings",
  none: "Without QA findings",
  fail: "Rule failures",
  warning: "Possible duplicates (heuristic)",
  not_checkable: "Not checkable",
};

/** `findings`: a failure or a heuristic warning. Not-checkable results are never findings of a problem. */
export function matchesQaFilter(results: readonly QaResult[] | undefined, f: QaFilter): boolean {
  if (f === "any") return true;
  const c = countResults(results);
  switch (f) {
    case "findings":
      return c.fail + c.warning > 0;
    case "none":
      return c.fail + c.warning === 0;
    case "fail":
      return c.fail > 0;
    case "warning":
      return c.warning > 0;
    case "not_checkable":
      return c.not_checkable > 0;
  }
}

const ORDER: Record<QaStatus, number> = { fail: 0, warning: 1, not_checkable: 2, pass: 3 };

/** Failures first, then heuristic warnings, not checkable, passes. Stable within a status. */
export function sortForDisplay(results: readonly QaResult[]): QaResult[] {
  return results
    .map((r, i) => ({ r, i }))
    .sort((a, b) => ORDER[a.r.status] - ORDER[b.r.status] || a.i - b.i)
    .map((x) => x.r);
}

/** Results about parameter `index` of the event (its own checks, and items paths inside it). */
export function resultsForParam(results: readonly QaResult[] | undefined, index: number): QaResult[] {
  return (results ?? []).filter((r) => (r.target.kind === "parameter" && r.target.index === index) || (r.target.kind === "item" && r.target.index === index));
}

/** Item rows (by position) that have a failing result, from paths like `items[2].price`. */
export function failingItemRows(results: readonly QaResult[] | undefined, paramIndex: number): Set<number> {
  const rows = new Set<number>();
  for (const r of results ?? []) {
    if (r.status !== "fail" || r.target.kind !== "item" || r.target.index !== paramIndex) continue;
    const m = /^[^[]*\[(\d+)\]/.exec(r.target.path);
    if (m) rows.add(Number(m[1]));
  }
  return rows;
}

/** What a result points at, for display: `parameter state (#5)`, `missing parameter ga_screen`, `items[1].price`, `event`. */
export function targetText(r: QaResult): string {
  switch (r.target.kind) {
    case "event":
      return "event";
    case "parameter":
      return r.target.index === null ? `missing parameter ${r.target.name}` : `parameter ${r.target.name} (#${r.target.index})`;
    case "item":
      return `${r.target.path} (parameter #${r.target.index})`;
  }
}

export const checkLabel = (r: QaResult) => QA_CHECK_LABELS[r.check];

/** Case-insensitive search over a result's rule, check, target and message. */
export function resultMatches(r: QaResult, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return [r.ruleLabel, r.rulePath, checkLabel(r), r.message, targetText(r), r.status].some((s) => s.toLowerCase().includes(q));
}

/** Readable `expected`; long allowed-value lists are shortened (the full list is in the rule set). */
export function expectedText(r: QaResult, max = 200): string | null {
  if (r.expected === undefined) return null;
  return r.expected.length > max ? `${r.expected.slice(0, max)}… (${r.expected.length} characters; see the rule set)` : r.expected;
}

// --- rule sets: editing, files, starters ---------------------------------------------

export const formatRules = (rs: RuleSet) => `${JSON.stringify(rs, null, 2)}\n`;
export const rulesFileName = (app: string) => `nexus-mobile-rules-${app.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;

export type RulesTextCheck = RuleSetCheck | { ok: false; code: "not_json"; issues: string[] };

/** Validates editor text: JSON first, then the strict rule-set schema, then that it is for `app`. */
export function checkRulesText(text: string, app: string): RulesTextCheck {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, code: "not_json", issues: [`not valid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const c = checkRuleSet(data);
  if (c.ok && c.value.appIdentifier !== app) return { ok: false, code: "app_mismatch", issues: [`appIdentifier: these rules are for ${c.value.appIdentifier}, not ${app}`] };
  return c;
}

/**
 * Rules from a file the user picked: a `nexus-mobile.rules` file, or a session
 * export (formatVersion 2) whose `qa.ruleSet` is taken. The rules are only
 * loaded into the editor; nothing is saved until the user saves.
 */
export function rulesFromFile(text: string): { ok: true; ruleSet: RuleSet; source: string } | { ok: false; issues: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, issues: [`not valid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const head = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (head.format === SESSION_EXPORT_FORMAT) {
    const qa = head.qa as Record<string, unknown> | undefined;
    if (!qa || typeof qa !== "object") return { ok: false, issues: ["this session export has no qa section (it was exported before QA rules existed, formatVersion 1)"] };
    const c = checkRuleSet(qa.ruleSet);
    return c.ok ? { ok: true, ruleSet: c.value, source: `the rules a session export was made with (${String(qa.computedAt ?? "unknown time")})` } : { ok: false, issues: c.issues };
  }
  if (head.format !== RULES_FORMAT) return { ok: false, issues: [`format is ${JSON.stringify(head.format)}: expected a ${RULES_FORMAT} file or a session export`] };
  const c = checkRuleSet(data);
  return c.ok ? { ok: true, ruleSet: c.value, source: "a rules file" } : { ok: false, issues: c.issues };
}

/**
 * A starting point for a rule from a captured event: its name, and each logged
 * parameter as required. Values are not copied (no allowed values from data).
 * The user edits it before saving.
 */
export function starterRuleFor(e: NormalizedEvent): EventRule {
  const seen = new Set<string>();
  const parameters = e.parameters.filter((p) => !seen.has(p.name) && (seen.add(p.name), true)).map((p) => ({ name: p.name, required: true }));
  return { eventName: e.eventName, ...(parameters.length > 0 ? { parameters } : {}) };
}

/** Adds an event rule, or replaces the one with the same event name. */
export function withEventRule(rs: RuleSet, rule: EventRule): { ruleSet: RuleSet; replaced: boolean } {
  const i = rs.events.findIndex((r) => r.eventName === rule.eventName);
  if (i < 0) return { ruleSet: { ...rs, events: [...rs.events, rule] }, replaced: false };
  const events = [...rs.events];
  events[i] = rule;
  return { ruleSet: { ...rs, events }, replaced: true };
}

/** Adds a parameter to the app's volatile list for run comparison (Milestone 13). `added: false` when it is already listed. */
export function withVolatileParameter(rs: RuleSet, parameter: string): { ruleSet: RuleSet; added: boolean } {
  const list = rs.comparison?.volatileParameters ?? [];
  if (list.includes(parameter)) return { ruleSet: rs, added: false };
  return { ruleSet: { ...rs, comparison: { ...rs.comparison, volatileParameters: [...list, parameter] } }, added: true };
}

/** A plain-language line per rule, for the summary next to the editor. */
export function ruleSummary(rs: RuleSet): string[] {
  const out: string[] = [];
  const c = rs.eventNameConvention;
  if (c.enabled) {
    out.push(
      `Event names must match ${c.preset === "custom" ? `the pattern ${c.pattern ?? ""} (whole name)` : "snake_case"}${c.maxLength ? `, at most ${plural(c.maxLength, "character")}` : ""}${c.checkAutoEvents ? ", SDK events included" : " (SDK events with origin auto are skipped)"}.`,
    );
  } else out.push("Event name convention: off.");
  const d = rs.duplicates;
  out.push(
    d.enabled
      ? `Possible duplicates (heuristic, warning only): same name and identical parameters within ${d.windowMs} ms${d.ignoreParameters.length ? `, ignoring ${d.ignoreParameters.join(", ")}` : ""}.`
      : "Duplicate heuristic: off.",
  );
  for (const er of rs.events) {
    for (const p of er.parameters ?? []) {
      const parts: string[] = [];
      if (p.required) parts.push("required");
      if (p.type) parts.push(`type ${p.type} (checkable only when an upload batch stated the type)`);
      if (p.textFormat) parts.push(`logged text looks like ${TEXT_FORMAT_LABELS[p.textFormat]}`);
      if (p.allowedValues) parts.push(`one of ${p.allowedValues.length} allowed value${p.allowedValues.length === 1 ? "" : "s"}${p.ignoreCase ? " (any case)" : ""}`);
      out.push(`${er.eventName} › ${p.name}: ${parts.join("; ")}.`);
    }
    if (er.items) {
      const it = er.items;
      const parts: string[] = [];
      if (it.minItems !== undefined) parts.push(`at least ${it.minItems} item${it.minItems === 1 ? "" : "s"}`);
      if (it.requiredKeys?.length) parts.push(`every item has ${it.requiredKeys.join(", ")}`);
      for (const g of it.requireOneOf ?? []) parts.push(`every item has one of ${g.join(", ")}`);
      const kt = Object.entries(it.keyTypes ?? {});
      if (kt.length) parts.push(kt.map(([k, t]) => `${k} is ${t}`).join(", "));
      out.push(`${er.eventName} › ${it.parameter ?? "items"} structure: ${parts.join("; ") || "an array of objects"} (checkable only when the items were logged as a typed array).`);
    }
    if (!er.parameters?.length && !er.items) out.push(`${er.eventName}: no checks yet.`);
  }
  const vol = rs.comparison?.volatileParameters ?? [];
  out.push(
    vol.length > 0
      ? `Run comparison: ${vol.join(", ")} ${vol.length === 1 ? "differs" : "differ"} on every run, like the built-in volatile parameters; value changes are skipped unless included. No QA check uses this.`
      : "Run comparison: only the built-in volatile parameters (add comparison.volatileParameters for this app's own).",
  );
  return out;
}
