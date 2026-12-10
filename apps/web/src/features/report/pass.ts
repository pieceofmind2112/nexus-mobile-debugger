/**
 * The QA pass report (Milestone 20): one report over 2–6 stopped captures,
 * possibly of different apps and builds. A summary compares the captures, then
 * each capture gets M18's report body, built by the same `buildReport`.
 *
 * - Nothing is stored: the page builds this from what the agent stored, each
 *   time it opens. The URL carries the selection.
 * - One reviewer block for the whole pass. The tool computes no verdict, no
 *   pass rate and no launch wording.
 * - One redactor for the whole report: the same value gets the same
 *   replacement in every section and in the summary. The summary shows device
 *   models, never serials.
 * - The cross-capture tables compare event names, statuses and counts, never
 *   values. Values stay in each capture's own section.
 */
import { createRedactor, orderedRules, QA_STATUS_LABELS, type QaStatus, type RedactionRule } from "@nexus-mobile/event-engine/protocol";
import { fileSafe } from "../export/download.ts";
import { versionText } from "../saved/model.ts";
import { osText } from "../sessions/summary.ts";
import { plural } from "../../lib/plural.ts";
import {
  boundReviewer,
  buildReport,
  DISCLAIMER,
  localWithZone,
  MAX_APPENDIX_EVENTS,
  MAX_PASS_APPENDIX_EVENTS,
  MAX_REPORT_SEQUENCES,
  QA_STATUS_TONE,
  sessionLabel,
  VERDICT_LABELS,
  type ReportInput,
  type ReportModel,
  type Reviewer,
  type SequenceBlock,
  type Tone,
} from "./model.ts";

// --- limits -------------------------------------------------------------------------

export const MIN_PASS_CAPTURES = 2;
export const MAX_PASS_CAPTURES = 6;
export const MAX_PASS_NAME = 120;
export const DEFAULT_PASS_NAME = "QA pass";
export { MAX_PASS_APPENDIX_EVENTS };

// --- input --------------------------------------------------------------------------

/** One capture of the pass: what M18's report takes for it, without the pass-wide options. */
export type PassCaptureInput = Pick<ReportInput, "session" | "run" | "events" | "qa" | "sequences" | "comparison" | "appendix">;

export interface PassInput {
  name: string;
  captures: readonly PassCaptureInput[];
  /** Empty: not redacted. */
  redactionRules: readonly RedactionRule[];
  reviewer: Reviewer;
  agentVersion: string | null;
  generatedAt: Date;
}

// --- output -------------------------------------------------------------------------

export interface PassCaptureRow {
  anchor: string;
  label: string;
  device: string;
  app: string;
  version: string;
  events: number;
  fail: number;
  warning: number;
  notCheckable: number;
  sequences: string;
  differences: string;
  qaSource: string;
}

export interface CoverageCell {
  count: number;
  status: QaStatus | null;
  /** "3 · fail", or "not logged". */
  text: string;
  tone: Tone;
  /** Not logged here, though another capture of the same app logged it. */
  gap: boolean;
}

export interface CoverageRow {
  eventName: string;
  /**
   * The row's place in the order. gap: not logged in a capture whose app
   * logged it in another capture; differs: no gap, and the worst statuses of
   * the captures that logged it differ; same: neither.
   */
  kind: "gap" | "differs" | "same";
  /** The worst statuses of the captures that logged it differ (a gap row too). */
  differs: boolean;
  cells: CoverageCell[];
}

export interface RecurringFinding {
  eventName: string;
  status: QaStatus;
  statusLabel: string;
  text: string;
  captures: number;
  events: number;
}

export interface SequenceAcrossRow {
  name: string;
  cells: Array<{ text: string; tone: Tone }>;
}

export interface PassReportModel {
  title: string;
  name: string;
  /** "com.chickfila.play 2026.6.1 (422) · Android · com.tactic.cfaplaypilot 2027.0.0 · iOS" */
  covers: string;
  span: { start: string; end: string };
  generated: string;
  disclaimer: string;
  reviewer: { verdict: string; name: string; notes: string } | null;
  /** Short column titles for the cross-capture tables: "1. S21 A". */
  columns: string[];
  captures: PassCaptureRow[];
  coverage: { rows: CoverageRow[]; crossAppNote: string | null; gaps: number; differs: number };
  recurring: { rows: RecurringFinding[]; singleCapture: number; text: string };
  /** Null when no two captures are tested against a sequence of the same name. */
  sequencesAcross: { note: string; rows: SequenceAcrossRow[] } | null;
  sections: Array<{ anchor: string; label: string; report: ReportModel }>;
  redaction: ReportModel["redaction"];
  fileName: string;
}

// --- helpers ------------------------------------------------------------------------

const STATUS_ORDER: Record<QaStatus, number> = { fail: 0, warning: 1, not_checkable: 2, pass: 3 };
const statusWord = (s: QaStatus) => (s === "pass" ? "no findings" : QA_STATUS_LABELS[s]);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const n = (x: number) => x.toLocaleString("en-US");

export const platformName = (p: string) => (p === "ios" ? "iOS" : p === "android" ? "Android" : p);

/** The pass's name: trimmed, at most MAX_PASS_NAME characters, "QA pass" when empty. */
export function passName(name: string): string {
  return name.trim().slice(0, MAX_PASS_NAME).trim() || DEFAULT_PASS_NAME;
}

/** `<pass name>-<YYYY-MM-DD>`, lower case and file-safe: `qa-pass-2026-12-10`. */
export function passFileName(name: string, at: Date): string {
  const p = (x: number) => String(x).padStart(2, "0");
  return `${fileSafe(passName(name).toLowerCase().replace(/\s+/g, "-"))}-${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

/** Why these captures cannot make a pass report, or null. */
export function passInputError(sessionIds: readonly string[]): string | null {
  if (sessionIds.length < MIN_PASS_CAPTURES) return `A pass report needs at least ${MIN_PASS_CAPTURES} captures. One capture is a QA report.`;
  if (sessionIds.length > MAX_PASS_CAPTURES) return `A pass report holds at most ${MAX_PASS_CAPTURES} captures.`;
  const seen = new Set<string>();
  for (const id of sessionIds) {
    if (seen.has(id)) return "A capture is listed twice.";
    seen.add(id);
  }
  return null;
}

/** The section's anchor id: stable per position, safe as an element id. */
export const captureAnchor = (i: number) => `nx-pass-capture-${i + 1}`;

const captureLabel = (c: PassCaptureInput) => (c.run ? c.run.name : sessionLabel(c.session));

/** "frozen, rules rev 3", "current rules rev 4", "current default rules". */
function qaSourceShort(qa: ReportInput["qa"]): string {
  const rev = qa.ruleSetRevision === null ? "default rules" : `rules rev ${qa.ruleSetRevision}`;
  return qa.source === "frozen" ? `frozen, ${rev}` : `current ${rev}`;
}

/** "attempts passed 2 · failed 1" across the capture's sequences; "—" with none. */
function sequencesShort(blocks: readonly SequenceBlock[]): string {
  if (blocks.length === 0) return "—";
  const all = blocks.flatMap((b) => b.attempts);
  if (all.length === 0) return `${plural(blocks.length, "sequence")} · no attempt`;
  return `attempts passed ${all.filter((a) => a.status === "passed").length} · failed ${all.filter((a) => a.status === "failed").length}`;
}

/** One cell of the sequences table: "passed", "failed (step 3 missing)", "no attempt". */
export function sequenceCell(b: SequenceBlock): { text: string; tone: Tone } {
  if (b.attempts.length === 0) return { text: "no attempt", tone: "error" };
  const passed = b.attempts.filter((a) => a.status === "passed").length;
  const failed = b.attempts.filter((a) => a.status === "failed");
  if (failed.length === 0) return { text: passed > 1 ? `passed ×${passed}` : "passed", tone: "ok" };
  const first = failed[0];
  const step = first.steps.findIndex((s) => s.status !== "matched");
  const reason =
    step >= 0
      ? `step ${step + 1} ${first.steps[step].status === "missing" ? "missing" : "out of order"}`
      : first.findings.some((f) => /unexpected event/.test(f))
        ? "unexpected events"
        : "duplicates";
  const head = passed > 0 ? `${passed} passed · ` : "";
  return { text: `${head}failed${failed.length > 1 ? ` ×${failed.length}` : ""} (${reason})`, tone: "error" };
}

// --- the cross-capture parts ---------------------------------------------------------

/** A capture's differences for the captures table: "8 against capture 1" when the reference run is in the pass. */
function differencesShort(captures: readonly PassCaptureInput[], i: number, r: ReportModel): string {
  if (!r.comparison) return "—";
  const ref = captures[i].comparison?.reference.id;
  const j = ref ? captures.findIndex((c) => c.run?.id === ref) : -1;
  return `${n(r.comparison.total)} against ${j >= 0 ? `capture ${j + 1}` : `“${r.comparison.against}”`}`;
}

/**
 * One row per event name logged in any capture: gaps first, then differing
 * worst statuses, then the rest, by name. A name is missing (a gap) only from a
 * capture whose app logged it in another capture: across apps, an event one app
 * never logs is not a gap, so the gaps and differences that matter stay visible.
 */
export function eventCoverage(reports: readonly ReportModel[], apps: readonly string[]): PassReportModel["coverage"] {
  const names = new Map<string, Array<{ count: number; status: QaStatus } | null>>();
  reports.forEach((r, i) => {
    for (const row of r.byName) {
      let cells = names.get(row.eventName);
      if (!cells) {
        cells = reports.map(() => null);
        names.set(row.eventName, cells);
      }
      cells[i] = { count: row.count, status: row.status };
    }
  });
  const rank = { gap: 0, differs: 1, same: 2 } as const;
  const rows: CoverageRow[] = [...names.entries()].map(([eventName, cells]) => {
    const logged = cells.filter((c) => c !== null);
    const gapAt = cells.map((c, i) => c === null && cells.some((o, j) => o !== null && apps[j] === apps[i]));
    const differs = new Set(logged.map((c) => c.status)).size > 1;
    const kind: CoverageRow["kind"] = gapAt.some(Boolean) ? "gap" : differs ? "differs" : "same";
    return {
      eventName,
      kind,
      differs,
      cells: cells.map((c, i) =>
        c === null
          ? { count: 0, status: null, text: "not logged", tone: "neutral", gap: gapAt[i] }
          : { count: c.count, status: c.status, text: `${n(c.count)} · ${statusWord(c.status)}`, tone: QA_STATUS_TONE[c.status], gap: false },
      ),
    };
  });
  rows.sort((a, b) => rank[a.kind] - rank[b.kind] || byText(a.eventName, b.eventName));
  return {
    rows,
    crossAppNote:
      new Set(apps).size > 1
        ? "These captures come from more than one app: event names are compared across apps exactly as each app logged them, and a name is missing only from a capture of an app that logged it in another capture."
        : null,
    gaps: rows.filter((r) => r.kind === "gap").length,
    differs: rows.filter((r) => r.differs).length,
  };
}

/**
 * Each distinct finding (event name, status, path and message, as M18 groups
 * them) found in 2 or more captures. Those in one capture only are counted and
 * left to that capture's section.
 */
export function recurringFindings(reports: readonly ReportModel[]): PassReportModel["recurring"] {
  const all = new Map<string, RecurringFinding>();
  for (const r of reports) {
    for (const row of r.byName) {
      for (const f of row.findings) {
        const key = `${row.eventName}\u0000${f.status}\u0000${f.text}`;
        const x = all.get(key);
        if (x) {
          x.captures++;
          x.events += f.count;
        } else all.set(key, { eventName: row.eventName, status: f.status, statusLabel: statusWord(f.status), text: f.text, captures: 1, events: f.count });
      }
    }
  }
  const rows = [...all.values()]
    .filter((f) => f.captures >= 2)
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.captures - a.captures || byText(a.eventName, b.eventName) || byText(a.text, b.text));
  const singleCapture = all.size - rows.length;
  const text =
    singleCapture === 0
      ? "No finding occurs in one capture only."
      : `${plural(singleCapture, "other finding")} ${singleCapture === 1 ? "occurs" : "occur"} in one capture only: see that capture's section.`;
  return { rows, singleCapture, text };
}

/** One row per sequence name tested in two or more captures (matched by name: each app has its own copy). */
export function sequencesAcross(reports: readonly ReportModel[]): PassReportModel["sequencesAcross"] {
  const names = new Map<string, Array<SequenceBlock | null>>();
  reports.forEach((r, i) => {
    for (const b of r.sequences) {
      let cells = names.get(b.name);
      if (!cells) {
        cells = reports.map(() => null);
        names.set(b.name, cells);
      }
      // A capture tested against two sequences of one name: the first chosen is shown.
      cells[i] ??= b;
    }
  });
  const rows = [...names.entries()]
    .filter(([, cells]) => cells.filter((c) => c !== null).length >= 2)
    .sort(([a], [b]) => byText(a, b))
    .map(([name, cells]) => ({ name, cells: cells.map((c) => (c ? sequenceCell(c) : { text: "not tested", tone: "neutral" as Tone })) }));
  if (rows.length === 0) return null;
  return { note: "Sequences are matched by name: each app has its own copy of a sequence.", rows };
}

// --- the pass report -----------------------------------------------------------------

export function buildPassReport(input: PassInput): PassReportModel {
  const error = passInputError(input.captures.map((c) => c.session.id));
  if (error) throw new Error(error);

  const rules = orderedRules([...input.redactionRules]);
  const redacting = rules.length > 0;
  const redactor = createRedactor({ rules });
  // Every capture's serial first, so a serial logged in another capture's values is replaced too.
  for (const c of input.captures) redactor.addSerial(c.session.device_id);

  let appendixLeft = MAX_PASS_APPENDIX_EVENTS;
  const sections = input.captures.map((c, i) => {
    const label = captureLabel(c);
    const report = buildReport(
      {
        ...c,
        sequences: c.sequences.slice(0, MAX_REPORT_SEQUENCES),
        redactionRules: rules,
        reviewer: { verdict: null, name: "", notes: "" },
        agentVersion: input.agentVersion,
        generatedAt: input.generatedAt,
      },
      { redactor, appendixLimit: Math.min(MAX_APPENDIX_EVENTS, appendixLeft), captureLabel: label },
    );
    if (report.appendix) appendixLeft -= report.appendix.events.length;
    return { anchor: captureAnchor(i), label, report };
  });
  const reports = sections.map((s) => s.report);

  const columns = sections.map((s, i) => `${i + 1}. ${s.label}`);
  const captures: PassCaptureRow[] = input.captures.map((c, i) => {
    const r = reports[i];
    const s = c.session;
    return {
      anchor: sections[i].anchor,
      label: sections[i].label,
      // The model, never the serial: the summary carries no device identifier.
      device: `${s.device_model ?? "unknown model"} · ${osText(platformName(s.platform), s.device_os_version)}`,
      app: s.app_identifier,
      version: versionText({ version: s.app_version, versionCode: s.app_version_code }),
      events: c.events.length,
      fail: c.qa.summary.fail,
      warning: c.qa.summary.warning,
      notCheckable: c.qa.summary.not_checkable,
      sequences: sequencesShort(r.sequences),
      differences: differencesShort(input.captures, i, r),
      qaSource: qaSourceShort(c.qa),
    };
  });

  const seen = new Set<string>();
  const covers: string[] = [];
  for (const c of input.captures) {
    const s = c.session;
    const v = versionText({ version: s.app_version, versionCode: s.app_version_code });
    const text = `${s.app_identifier} ${v} · ${platformName(s.platform)}`;
    if (!seen.has(text)) {
      seen.add(text);
      covers.push(text);
    }
  }

  const starts = input.captures.map((c) => c.session.started_at).sort();
  const ends = input.captures.map((c) => c.session.ended_at).filter((x): x is string => !!x).sort();
  const reviewer = boundReviewer(input.reviewer);
  const replacements = Object.values(redactor.counts).reduce((a, b) => a + b, 0);
  const name = passName(input.name);

  return {
    title: "QA pass report",
    name,
    covers: covers.join(" · "),
    span: { start: localWithZone(starts[0] ?? null), end: localWithZone(ends.at(-1) ?? null) },
    generated: `Generated ${localWithZone(input.generatedAt.toISOString())} by Nexus Mobile${input.agentVersion ? ` ${input.agentVersion}` : ""}`,
    disclaimer: DISCLAIMER,
    reviewer: reviewer.verdict ? { verdict: VERDICT_LABELS[reviewer.verdict], name: reviewer.name.trim(), notes: reviewer.notes } : null,
    columns,
    captures,
    coverage: eventCoverage(
      reports,
      input.captures.map((c) => c.session.app_identifier),
    ),
    recurring: recurringFindings(reports),
    sequencesAcross: sequencesAcross(reports),
    sections,
    redaction: redacting
      ? { on: true, text: `Redacted: ${rules.join(", ")} · ${plural(replacements, "replacement")} across ${plural(sections.length, "capture")}`, replacements, rules, byRule: { ...redactor.counts } }
      : { on: false, text: "Not redacted: contains identifiers as logged", replacements: 0, rules: [], byRule: { ...redactor.counts } },
    fileName: passFileName(name, input.generatedAt),
  };
}

// --- the page: selection, loading -----------------------------------------------------

/** The Pass report… button on Saved runs and Sessions: enabled with 2–6 captures checked. */
export function passButtonState(count: number): { disabled: boolean; title: string } {
  if (count < MIN_PASS_CAPTURES) return { disabled: true, title: `Check at least ${MIN_PASS_CAPTURES} captures to make a pass report` };
  if (count > MAX_PASS_CAPTURES) return { disabled: true, title: `A pass report holds at most ${MAX_PASS_CAPTURES} captures: ${count} are checked` };
  return { disabled: false, title: `A QA pass report over the ${count} checked captures, to save as a PDF` };
}

/** Moves the capture at `i` up (-1) or down (+1); out of range changes nothing. */
export function moveCapture<T>(list: readonly T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Adds a capture at the end, unless it is already there or the pass is full. */
export function addCapture(list: readonly string[], id: string): string[] {
  return list.includes(id) || list.length >= MAX_PASS_CAPTURES ? [...list] : [...list, id];
}

/**
 * Runs at most `max` tasks at a time, in the order they were queued: a
 * 6-capture pass does not flood the agent with reads. A task must not wait on
 * another task of the same limiter, or both can wait for ever.
 */
export function createLimiter(max: number) {
  let running = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (running >= max) return;
    const start = queue.shift();
    if (!start) return;
    running++;
    start();
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        task()
          .then(resolve, reject)
          .finally(() => {
            running--;
            next();
          });
      });
      next();
    });
}
