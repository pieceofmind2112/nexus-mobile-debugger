/**
 * The QA report (Milestone 18): everything the report page prints, built from
 * what the agent stored. Pure, so it is tested without a page.
 *
 * - The report never computes a launch verdict or a pass rate. The only
 *   verdict is the reviewer's, labelled as theirs.
 * - "Not checkable" is counted on its own, never as passed.
 * - One redactor for the whole report, so a value is replaced the same way in
 *   the header, the comparison and the appendix. Event names, finding messages
 *   and sequence names are kept.
 * - Captured values are text: the page renders them as text, never as HTML.
 */
import {
  compareEventOrder,
  conditionText,
  createRedactor,
  DIFF_KIND_LABELS,
  orderedRules,
  QA_STATUS_LABELS,
  redactParameterValue,
  STEP_STATUS_LABELS,
  type NearMisses,
  type NormalizedEvent,
  type QaResult,
  type QaStatus,
  type RedactionRule,
  type Redactor,
  type RunComparison,
  type RunDifference,
  type SavedRun,
  type SequenceStep,
  type SequenceTestResult,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { DIFF_TONE, keyText, versionBanner, versionText } from "../saved/model.ts";
import { isCapturing, nearMissLines, nearMissText, noAttemptText, summaryText } from "../sequences/model.ts";
import { osText } from "../sessions/summary.ts";
import { captureDuration } from "../live/model.ts";
import { fileSafe } from "../export/download.ts";
import { plural } from "../../lib/plural.ts";

// --- limits -------------------------------------------------------------------------

export const MAX_REPORT_SEQUENCES = 5;
export const MAX_DIFFERENCE_ROWS = 200;
export const MAX_APPENDIX_EVENTS = 2000;
export const MAX_REVIEWER_NAME = 120;
export const MAX_REVIEWER_NOTES = 2000;

export const DISCLAIMER =
  "From local device logs only. This report does not show that Google Analytics received, accepted or processed these events.";

// --- input --------------------------------------------------------------------------

export const VERDICTS = ["approved", "changes_needed", "needs_review"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const VERDICT_LABELS: Record<Verdict, string> = { approved: "Approved", changes_needed: "Changes needed", needs_review: "Needs review" };

export interface Reviewer {
  verdict: Verdict | null;
  name: string;
  notes: string;
}

/** Where the findings come from: a run's frozen QA, or the app's current rules for any other session. */
export interface ReportQa {
  source: "frozen" | "current";
  /** Results that are not a pass (a frozen QA holds only these; current results are filtered). */
  results: readonly QaResult[];
  summary: { events: number; eventsWithFindings: number; pass: number; fail: number; warning: number; not_checkable: number };
  ruleSetRevision: number | null;
  /** When the frozen QA was computed (the run was saved). */
  computedAt?: string;
}

export interface ReportInput {
  session: SessionSummary;
  run: Pick<SavedRun, "id" | "name" | "savedAt" | "isBaseline"> | null;
  events: readonly NormalizedEvent[];
  qa: ReportQa;
  sequences: ReadonlyArray<{ sequence: StoredSequence; result: SequenceTestResult }>;
  comparison: { reference: Pick<SavedRun, "id" | "name" | "isBaseline">; comparison: RunComparison } | null;
  appendix: boolean;
  /** Empty: not redacted. */
  redactionRules: readonly RedactionRule[];
  reviewer: Reviewer;
  agentVersion: string | null;
  generatedAt: Date;
}

// --- output -------------------------------------------------------------------------

export type Tone = "error" | "warn" | "info" | "ok" | "neutral";

export interface ReportModel {
  title: string;
  subtitle: string;
  facts: Array<{ label: string; value: string }>;
  generated: string;
  qaSource: string;
  stats: Array<{ label: string; value: string; tone: Tone }>;
  /** Sequences and comparison totals, one line each. */
  statLines: string[];
  disclaimer: string;
  reviewer: { verdict: string; name: string; notes: string } | null;
  byName: NameRow[];
  sequences: SequenceBlock[];
  comparison: ComparisonBlock | null;
  appendix: AppendixBlock | null;
  redaction: { on: boolean; text: string; replacements: number; rules: RedactionRule[]; byRule: Readonly<Record<RedactionRule, number>> };
  fileName: string;
}

export interface NameRow {
  eventName: string;
  count: number;
  status: QaStatus;
  statusLabel: string;
  findings: Array<{ text: string; status: QaStatus; count: number }>;
}

export interface SequenceBlock {
  id: string;
  name: string;
  mode: string;
  steps: string[];
  summary: string;
  attempts: Array<{
    index: number;
    status: "passed" | "failed" | "in_progress";
    statusLabel: string;
    steps: Array<{ label: string; status: "matched" | "out_of_order" | "missing"; statusLabel: string; time: string | null; nearMisses: ReportNearMisses | null }>;
    findings: string[];
  }>;
  noAttempt: string | null;
  /** Milestone 19: with no attempt, the near misses of each step that never appeared. */
  noAttemptMisses: Array<{ label: string; nearMisses: ReportNearMisses }>;
}

/** Milestone 19: a step's near misses as printed: at most 3 events, values redacted. */
export interface ReportNearMisses {
  total: number;
  events: Array<{ time: string | null; eventName: string; lines: string[] }>;
}

export interface ComparisonBlock {
  against: string;
  method: string;
  volatile: string;
  banner: string | null;
  counts: Array<{ label: string; count: number; tone: Tone }>;
  rows: Array<{ kind: string; tone: Tone; event: string; parameter: string | null; before: string | null; after: string | null; version: boolean; finding: boolean }>;
  more: number;
  total: number;
}

export interface AppendixBlock {
  events: Array<{ n: number; time: string; name: string; parameters: Array<{ name: string; shortName: string | null; rawValue: string; type: string }> }>;
  total: number;
  note: string | null;
}

// --- helpers ------------------------------------------------------------------------

const STATUS_ORDER: Record<QaStatus, number> = { fail: 0, warning: 1, not_checkable: 2, pass: 3 };
const STATUS_TONE: Record<QaStatus, Tone> = { fail: "error", warning: "warn", not_checkable: "info", pass: "ok" };
export const statusTone = (s: QaStatus): Tone => STATUS_TONE[s];
const worse = (a: QaStatus, b: QaStatus): QaStatus => (STATUS_ORDER[b] < STATUS_ORDER[a] ? b : a);
const n = (x: number) => x.toLocaleString("en-US");

/** "Dec 9, 2026, 01:55:12 PM EST": local time with the zone. */
export function localWithZone(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" });
}

/** What a finding points at, without the parameter's position (which differs between events). */
function findingTarget(r: QaResult): string {
  switch (r.target.kind) {
    case "event":
      return "event";
    case "parameter":
      return r.target.index === null ? `missing parameter ${r.target.name}` : `parameter ${r.target.name}`;
    case "item":
      return r.target.path;
  }
}

/** A step as text: its label or name, and its conditions (`conditionText`). */
export function stepText(s: SequenceStep): string {
  const conds = conditionText(s);
  const head = s.label ? `${s.label} (${s.eventName})` : s.eventName;
  return conds ? `${head} · ${conds}` : head;
}

type RedactValue = (name: string, value: string) => string;

function reportNearMisses(m: NearMisses | undefined, step: SequenceStep | undefined, eventsById: ReadonlyMap<string, NormalizedEvent>, redact: RedactValue): ReportNearMisses | null {
  if (!m) return null;
  return {
    total: m.total,
    events: m.events.map((x) => {
      const e = eventsById.get(x.eventId);
      return { time: e ? deviceTimeText(e.timestamps) : null, eventName: x.eventName, lines: nearMissLines(step, x.failed, redact).map(nearMissText) };
    }),
  };
}

const stepTitle = (steps: readonly SequenceStep[], i: number) => `Step ${i + 1} (${steps[i]?.label ?? steps[i]?.eventName ?? "?"})`;

/** "12 unexpected events: activity_start ×4, appstate ×3, …" (the five most frequent names). */
function namesLine(count: number, what: string, names: readonly string[]): string {
  const by = new Map<string, number>();
  for (const x of names) by.set(x, (by.get(x) ?? 0) + 1);
  const top = [...by.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const shown = top.slice(0, 5).map(([k, v]) => `${k} ×${v}`);
  return `${plural(count, what)}: ${shown.join(", ")}${top.length > 5 ? ", …" : ""}`;
}

/** `<app>-<run or session>-qa-report-<YYYY-MM-DD>`, file-safe; the browser uses it as the PDF's default name. */
export function reportFileName(app: string, label: string, at: Date): string {
  const p = (x: number) => String(x).padStart(2, "0");
  const day = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
  return `${fileSafe(app)}-${fileSafe(label)}-qa-report-${day}`;
}

/** The session's label when it is not a run: device model and start. */
export function sessionLabel(s: Pick<SessionSummary, "device_model" | "device_id" | "started_at">): string {
  return `${s.device_model ?? s.device_id} · ${localWithZone(s.started_at)}`;
}

/** Bounds the reviewer's text (the inputs enforce the same limits). */
export function boundReviewer(r: Reviewer): Reviewer {
  return { verdict: r.verdict && (VERDICTS as readonly string[]).includes(r.verdict) ? r.verdict : null, name: r.name.slice(0, MAX_REVIEWER_NAME), notes: r.notes.slice(0, MAX_REVIEWER_NOTES) };
}

// --- sections -----------------------------------------------------------------------

/** One row per event name: count, worst status and distinct findings. Worst first, then by name. */
export function eventsByName(events: readonly NormalizedEvent[], results: readonly QaResult[]): NameRow[] {
  const byEvent = new Map<string, QaResult[]>();
  for (const r of results) {
    if (r.status === "pass") continue;
    const list = byEvent.get(r.eventId);
    if (list) list.push(r);
    else byEvent.set(r.eventId, [r]);
  }
  const rows = new Map<string, { count: number; status: QaStatus; findings: Map<string, { text: string; status: QaStatus; events: Set<string> }> }>();
  for (const e of events) {
    let row = rows.get(e.eventName);
    if (!row) {
      row = { count: 0, status: "pass", findings: new Map() };
      rows.set(e.eventName, row);
    }
    row.count++;
    for (const r of byEvent.get(e.id) ?? []) {
      row.status = worse(row.status, r.status);
      const text = `${findingTarget(r)}: ${r.message}`;
      const key = `${r.status}\u0000${text}`;
      const f = row.findings.get(key);
      if (f) f.events.add(e.id);
      else row.findings.set(key, { text, status: r.status, events: new Set([e.id]) });
    }
  }
  return [...rows.entries()]
    .map(([eventName, r]) => ({
      eventName,
      count: r.count,
      status: r.status,
      statusLabel: r.status === "pass" ? "no findings" : QA_STATUS_LABELS[r.status],
      findings: [...r.findings.values()]
        .map((f) => ({ text: f.text, status: f.status, count: f.events.size }))
        .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.count - a.count || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0)),
    }))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.eventName < b.eventName ? -1 : a.eventName > b.eventName ? 1 : 0));
}

/** A sequence's result as the report prints it: the capture has stopped, so an unreached step is missing. */
export function sequenceBlock(
  stored: StoredSequence,
  result: SequenceTestResult,
  eventsById: ReadonlyMap<string, NormalizedEvent>,
  redact: RedactValue = (_n, v) => v,
): SequenceBlock {
  const seq = stored.sequence;
  const steps = seq.steps;
  return {
    id: stored.id,
    name: seq.name,
    mode: seq.strict ? "strict" : "order only",
    steps: steps.map(stepText),
    summary: summaryText(result),
    attempts: result.attempts.map((a) => {
      const findings: string[] = [];
      const stepRows = a.steps.map((s) => {
        const status = s.status === "waiting" ? "missing" : s.status;
        if (status === "missing") findings.push(`${stepTitle(steps, s.step)} missing`);
        if (status === "out_of_order") findings.push(`${stepTitle(steps, s.step)} out of order: logged after a later step`);
        const e = s.eventId ? eventsById.get(s.eventId) : undefined;
        return {
          label: stepTitle(steps, s.step),
          status,
          statusLabel: STEP_STATUS_LABELS[status],
          time: e ? deviceTimeText(e.timestamps) : null,
          nearMisses: reportNearMisses(s.nearMisses, steps[s.step], eventsById, redact),
        };
      });
      const unexpected = a.events.filter((e) => e.mark === "unexpected").map((e) => e.eventName);
      if (seq.strict && unexpected.length > 0) findings.push(namesLine(unexpected.length, "unexpected event", unexpected));
      const dupes = a.events.filter((e) => e.mark === "duplicate").map((e) => e.eventName);
      if (seq.strict && dupes.length > 0) findings.push(namesLine(dupes.length, "duplicate", dupes));
      // A stopped capture has no attempt in progress: what is unreached is missing.
      const status = a.status === "in_progress" ? (findings.length > 0 ? "failed" : "passed") : a.status;
      return { index: a.index, status, statusLabel: status === "passed" ? "passed" : status === "failed" ? "failed" : "in progress", steps: stepRows, findings };
    }),
    noAttempt: result.attempts.length === 0 && result.stepCounts ? noAttemptText(steps, result.stepCounts) : null,
    noAttemptMisses: (result.stepNearMisses ?? []).flatMap((m, k) =>
      m ? [{ label: stepTitle(steps, k), nearMisses: reportNearMisses(m, steps[k], eventsById, redact)! }] : [],
    ),
  };
}

const PARAMETER_KINDS = new Set<RunDifference["kind"]>(["missing_parameter", "added_parameter", "changed_value"]);
const FINDING_KINDS = new Set<RunDifference["kind"]>(["finding_added", "finding_resolved"]);

/** A duration in words for print, where "8:25" could be read as a time of day: "8 min 25 s". */
export function durationWords(msTotal: number): string {
  const s = Math.max(0, Math.floor(msTotal / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} h ${String(m).padStart(2, "0")} min ${String(sec).padStart(2, "0")} s`;
  return m > 0 ? `${m} min ${String(sec).padStart(2, "0")} s` : `${sec} s`;
}

/**
 * The device time in one shape for both platforms, in the device's own offset:
 * `2026-12-08 13:16:42.542651 -0600`. iOS logs no year or zone, so its text
 * (`Dec 8 13:16:42.542651`) is replaced by the normalized time when there is one.
 * Without a normalized time the text is printed as logged.
 */
export function deviceTimeText(t: { device: string | null; deviceText: string }): string {
  const m = t.device ? /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})$/.exec(t.device) : null;
  if (!m) return t.deviceText;
  const zone = m[3] === "Z" ? "+0000" : m[3].replace(":", "");
  return `${m[1]} ${m[2]} ${zone}`;
}

function comparisonBlock(c: NonNullable<ReportInput["comparison"]>, redactValue: (name: string, v: string) => string): ComparisonBlock {
  const cmp = c.comparison;
  const word = c.reference.isBaseline ? "baseline" : "reference";
  const banner = versionBanner(cmp, word);
  const method =
    cmp.match === "occurrence"
      ? "Events matched by name and occurrence."
      : cmp.alignment.method === "names_only"
        ? "Events matched by sequence; too long to weigh tie-breaks, so paired by name only."
        : "Events matched by sequence alignment, with moved events paired.";
  const value = (d: RunDifference, v: string | null) => (v === null || !PARAMETER_KINDS.has(d.kind) || d.parameter === null ? v : redactValue(d.parameter, v));
  const rows = cmp.differences.slice(0, MAX_DIFFERENCE_ROWS).map((d) => ({
    kind: DIFF_KIND_LABELS[d.kind],
    tone: DIFF_TONE[d.kind] as Tone,
    event: keyText(d, word),
    parameter: d.parameter,
    before: value(d, d.before),
    after: value(d, d.after),
    version: d.versionLinked,
    finding: FINDING_KINDS.has(d.kind),
  }));
  const vol = cmp.volatileParameters;
  return {
    against: `${c.reference.name}${c.reference.isBaseline ? " (baseline)" : ""}`,
    method,
    volatile:
      cmp.volatile === "ignore"
        ? `${plural(cmp.volatileSkipped, "change")} of volatile parameters skipped (built in, plus ${vol.app.length === 0 ? "none of the app's own" : vol.app.join(", ")}; rules ${vol.ruleSetRevision === null ? "defaults" : `revision ${vol.ruleSetRevision}`}).`
        : "Volatile parameters included.",
    banner: banner ? [banner.title, banner.detail].filter(Boolean).join(" ") : null,
    counts: (Object.keys(DIFF_KIND_LABELS) as Array<RunDifference["kind"]>)
      .filter((k) => (cmp.counts[k] ?? 0) > 0)
      .map((k) => ({ label: DIFF_KIND_LABELS[k], count: cmp.counts[k] ?? 0, tone: DIFF_TONE[k] as Tone })),
    rows,
    more: Math.max(0, cmp.differences.length - MAX_DIFFERENCE_ROWS),
    total: cmp.differences.length,
  };
}

/**
 * The appendix's note when it stops early. M18's wording for one capture; in a
 * pass report it names the capture, and says when the pass's own cap stopped it.
 */
export function appendixNote(limit: number, total: number, captureLabel?: string): string {
  const all = "Use Export CSV for all of them.";
  if (captureLabel === undefined) return `Appendix limited to the first ${n(limit)} of ${n(total)} events. ${all}`;
  if (limit === 0) return `The appendix of “${captureLabel}” is left out: a pass report lists at most ${n(MAX_PASS_APPENDIX_EVENTS)} events in all. ${all}`;
  const why = limit < MAX_APPENDIX_EVENTS ? ` A pass report lists at most ${n(MAX_PASS_APPENDIX_EVENTS)} events in all.` : "";
  return `The appendix of “${captureLabel}” is limited to the first ${n(limit)} of ${n(total)} events.${why} ${all}`;
}

/** Milestone 20: the most appendix events in a whole pass report. */
export const MAX_PASS_APPENDIX_EVENTS = 6000;

// --- the report ----------------------------------------------------------------------

/**
 * Milestone 20: how a pass report builds each capture's section. Without
 * options, `buildReport` is the M18 report, unchanged.
 */
export interface BuildOptions {
  /** One redactor for the whole pass: the same value gets the same replacement in every section. Built with the same rules. */
  redactor?: Redactor;
  /** The appendix's cap for this capture (default MAX_APPENDIX_EVENTS); the pass lowers it near its total cap. */
  appendixLimit?: number;
  /** Names the capture in the appendix's note, when the report holds several captures. */
  captureLabel?: string;
}

export function buildReport(input: ReportInput, opts: BuildOptions = {}): ReportModel {
  const { session, run, qa } = input;
  const rules = orderedRules([...input.redactionRules]);
  const redactor = opts.redactor ?? createRedactor({ rules });
  const redacting = rules.length > 0;
  const R = (v: string, f: (x: string) => string) => (redacting ? f(v) : v);
  redactor.addSerial(session.device_id);

  const events = [...input.events].sort(compareEventOrder);
  const eventsById = new Map(events.map((e) => [e.id, e]));
  const label = run ? run.name : sessionLabel(session);

  const gmpAppId = events.find((e) => e.app.gmpAppId)?.app.gmpAppId ?? null;
  const duration = session.ended_at ? captureDuration(session.started_at, session.ended_at, session.pauses, Date.parse(session.ended_at)) : null;
  const facts: ReportModel["facts"] = [
    { label: "App", value: session.app_identifier },
    { label: "App version", value: versionText({ version: session.app_version, versionCode: session.app_version_code }) },
    ...(gmpAppId ? [{ label: "Firebase app id", value: R(gmpAppId, (v) => redactor.text(v)) }] : []),
    { label: "Platform", value: osText(session.platform, session.device_os_version) },
    { label: "Device", value: session.device_model ?? "unknown model" },
    { label: "Device id", value: R(session.device_id, (v) => redactor.serial(v)) },
    { label: "Capture start", value: localWithZone(session.started_at) },
    { label: "Capture end", value: localWithZone(session.ended_at) },
    { label: "Captured time", value: duration ? `${durationWords(duration.activeMs)}${duration.pausedMs > 0 ? ` (${durationWords(duration.pausedMs)} paused)` : ""}` : "—" },
    { label: "Events captured", value: n(events.length) },
    ...(run ? [{ label: "Saved run", value: `${run.name}${run.isBaseline ? " (baseline)" : ""}, saved ${localWithZone(run.savedAt)}` }] : []),
  ];

  const revision = qa.ruleSetRevision === null ? "default rules" : `rules revision ${qa.ruleSetRevision}`;
  const qaSource =
    qa.source === "frozen"
      ? `QA frozen when the run was saved (${revision}${qa.computedAt ? `, ${localWithZone(qa.computedAt)}` : ""}).`
      : `QA with the app's current rules (${qa.ruleSetRevision === null ? "default rules" : `revision ${qa.ruleSetRevision}`}).`;

  const byName = eventsByName(events, qa.results);
  const s = qa.summary;
  const stats: ReportModel["stats"] = [
    { label: "Events captured", value: n(events.length), tone: "neutral" },
    { label: "Event names", value: n(byName.length), tone: "neutral" },
    { label: "Events with findings", value: n(s.eventsWithFindings), tone: s.eventsWithFindings > 0 ? "error" : "ok" },
    { label: "Fail", value: n(s.fail), tone: s.fail > 0 ? "error" : "neutral" },
    { label: "Warning", value: n(s.warning), tone: s.warning > 0 ? "warn" : "neutral" },
    { label: "Not checkable", value: n(s.not_checkable), tone: s.not_checkable > 0 ? "info" : "neutral" },
  ];

  const sequences = input.sequences.slice(0, MAX_REPORT_SEQUENCES).map((x) => sequenceBlock(x.sequence, x.result, eventsById, (name, v) => R(v, (y) => redactParameterValue(name, y, redactor))));
  const comparison = input.comparison ? comparisonBlock(input.comparison, (name, v) => R(v, (x) => redactParameterValue(name, x, redactor))) : null;

  const statLines: string[] = [];
  if (sequences.length > 0) {
    const all = sequences.flatMap((b) => b.attempts);
    statLines.push(
      `${plural(sequences.length, "sequence")} · ${plural(all.length, "attempt")}: ${all.filter((a) => a.status === "passed").length} passed, ${all.filter((a) => a.status === "failed").length} failed`,
    );
  }
  if (comparison) statLines.push(`${plural(comparison.total, "difference")} against “${comparison.against}”`);

  let appendix: AppendixBlock | null = null;
  if (input.appendix) {
    const limit = Math.max(0, Math.min(MAX_APPENDIX_EVENTS, opts.appendixLimit ?? MAX_APPENDIX_EVENTS));
    const shown = events.slice(0, limit);
    appendix = {
      total: events.length,
      note: events.length > limit ? appendixNote(limit, events.length, opts.captureLabel) : null,
      events: shown.map((e, i) => ({
        n: i + 1,
        time: deviceTimeText(e.timestamps),
        name: e.eventName,
        parameters: e.parameters.map((p) => ({ name: p.name, shortName: p.shortName ?? null, rawValue: R(p.rawValue, (v) => redactParameterValue(p.name, v, redactor)), type: p.type })),
      })),
    };
  }

  const reviewer = boundReviewer(input.reviewer);
  const replacements = Object.values(redactor.counts).reduce((a, b) => a + b, 0);

  return {
    title: "Analytics QA report",
    subtitle: label,
    facts,
    generated: `Generated ${localWithZone(input.generatedAt.toISOString())} by Nexus Mobile${input.agentVersion ? ` ${input.agentVersion}` : ""}`,
    qaSource,
    stats,
    statLines,
    disclaimer: DISCLAIMER,
    reviewer: reviewer.verdict ? { verdict: VERDICT_LABELS[reviewer.verdict], name: reviewer.name.trim(), notes: reviewer.notes } : null,
    byName,
    sequences,
    comparison,
    appendix,
    redaction: redacting
      ? { on: true, text: `Redacted: ${rules.join(", ")} · ${plural(replacements, "replacement")}`, replacements, rules, byRule: { ...redactor.counts } }
      : { on: false, text: "Not redacted: contains identifiers as logged", replacements: 0, rules: [], byRule: { ...redactor.counts } },
    fileName: reportFileName(session.app_identifier, label, input.generatedAt),
  };
}

/** The QA input from a run's frozen QA, or from the session's current findings (passes dropped). */
export function frozenQa(qa: { findings: readonly QaResult[]; summary: ReportQa["summary"]; ruleSetRevision: number | null; computedAt: string }): ReportQa {
  return { source: "frozen", results: qa.findings.filter((r) => r.status !== "pass"), summary: qa.summary, ruleSetRevision: qa.ruleSetRevision, computedAt: qa.computedAt };
}

export function currentQa(f: { results: readonly QaResult[]; summary: ReportQa["summary"]; ruleSetRevision: number | null }): ReportQa {
  return { source: "current", results: f.results.filter((r) => r.status !== "pass"), summary: f.summary, ruleSetRevision: f.ruleSetRevision };
}

/** The tone of a status, for the page's pills. */
export const QA_STATUS_TONE = STATUS_TONE;

// --- the page: what it waits for, and the entry points ---------------------------------

export interface LoadPart {
  label: string;
  state: "loading" | "ok" | "error";
  message?: string;
}

/** Print is allowed only when every part loaded: a partial report is never printed. */
export function printState(parts: readonly LoadPart[]): { ready: boolean; waiting: string[]; errors: string[] } {
  const waiting = parts.filter((p) => p.state === "loading").map((p) => p.label);
  const errors = parts.filter((p) => p.state === "error").map((p) => `${p.label}: ${p.message ?? "could not be read"}`);
  return { ready: waiting.length === 0 && errors.length === 0, waiting, errors };
}

export const STOP_TO_REPORT = "Stop the capture to make a report";

/** Why a session cannot be reported now (still capturing), or null. */
export function reportBlocked(status: string): string | null {
  return isCapturing(status) ? STOP_TO_REPORT : null;
}

/** The comparison choices for a run: the app's other runs, the baseline first, then newest saved. */
export function comparisonChoices<T extends Pick<SavedRun, "id" | "isBaseline" | "savedAt" | "appIdentifier">>(run: Pick<SavedRun, "id" | "appIdentifier">, runs: readonly T[]): T[] {
  return runs
    .filter((r) => r.appIdentifier === run.appIdentifier && r.id !== run.id)
    .sort((a, b) => Number(b.isBaseline) - Number(a.isBaseline) || (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
}

/** Toggles a sequence in the report, keeping at most MAX_REPORT_SEQUENCES. */
export function toggleSequence(chosen: readonly string[], id: string): string[] {
  if (chosen.includes(id)) return chosen.filter((x) => x !== id);
  return chosen.length >= MAX_REPORT_SEQUENCES ? [...chosen] : [...chosen, id];
}
