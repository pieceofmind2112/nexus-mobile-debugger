/**
 * Export dialog model: which redaction rules apply, the redacted copy and
 * its preview, and the file that is saved. Pure (tested). What the agent
 * stored is never changed: redaction always works on a copy.
 */
import {
  ALL_REDACTION_RULES,
  orderedRules,
  redactEventExport,
  redactEvents,
  redactSessionExport,
  type EventExport,
  type NormalizedEvent,
  type RedactionRule,
  type RedactionSample,
  type SessionExport,
} from "@nexus-mobile/event-engine/protocol";
import { eventsToCsv } from "./csv.ts";
import { fileSafe } from "./download.ts";

export type ExportData =
  | { kind: "session"; data: SessionExport }
  | { kind: "event"; data: EventExport }
  | { kind: "csv"; sessionId: string; events: readonly NormalizedEvent[]; filtered: boolean };

export interface RedactionView {
  rules: RedactionRule[];
  byRule: Readonly<Record<RedactionRule, number>>;
  replacements: number;
  samples: RedactionSample[];
  /** The redacted copy (same kind as the input). */
  value: SessionExport | EventExport | NormalizedEvent[];
}

/** The redaction choice in the dialog: off, or a set of rules (all of them when first switched on). */
export interface RedactionChoice {
  on: boolean;
  rules: ReadonlySet<RedactionRule>;
}

export const initialChoice = (): RedactionChoice => ({ on: false, rules: new Set(ALL_REDACTION_RULES) });

export function toggleRule(c: RedactionChoice, rule: RedactionRule): RedactionChoice {
  const rules = new Set(c.rules);
  if (rules.has(rule)) rules.delete(rule);
  else rules.add(rule);
  return { ...c, rules };
}

/** The rules that will be applied: none while redaction is off. */
export const activeRules = (c: RedactionChoice): RedactionRule[] => (c.on ? orderedRules([...c.rules]) : []);

/** Null when nothing is redacted (redaction off, or every rule unticked). */
export function redact(d: ExportData, c: RedactionChoice): RedactionView | null {
  const rules = activeRules(c);
  if (rules.length === 0) return null;
  if (d.kind === "session") {
    const r = redactSessionExport(d.data, { rules });
    return { rules, byRule: r.byRule, replacements: r.replacements, samples: r.samples, value: r.value };
  }
  if (d.kind === "event") {
    const r = redactEventExport(d.data, { rules });
    return { rules, byRule: r.byRule, replacements: r.replacements, samples: r.samples, value: r.value };
  }
  const r = redactEvents(d.events, { rules });
  return { rules, byRule: r.byRule, replacements: r.replacements, samples: r.samples, value: r.value };
}

/** The file to save: name, text and type. A redacted file says so in its name and records its rules inside. */
export function exportFile(d: ExportData, red: RedactionView | null): { name: string; text: string; mime: string } {
  const suffix = red ? "-redacted" : "";
  if (d.kind === "csv") {
    const events = red ? (red.value as NormalizedEvent[]) : d.events;
    return {
      name: `nexus-mobile-events-${fileSafe(d.sessionId)}${d.filtered ? "-filtered" : ""}${suffix}.csv`,
      text: eventsToCsv(events, { redactionRules: red?.rules ?? null }),
      mime: "text/csv;charset=utf-8",
    };
  }
  if (d.kind === "session") {
    const out = (red?.value as SessionExport | undefined) ?? d.data;
    // Session files can be large: compact.
    return { name: `nexus-mobile-session-${fileSafe(out.session.id)}${suffix}.json`, text: JSON.stringify(out), mime: "application/json" };
  }
  const out = (red?.value as EventExport | undefined) ?? d.data;
  // Event files are for reading: indented.
  return { name: `nexus-mobile-event-${fileSafe(out.event.eventName)}-${fileSafe(out.event.id)}${suffix}.json`, text: JSON.stringify(out, null, 2), mime: "application/json" };
}
