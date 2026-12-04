/**
 * Incremental parser for Firebase Analytics (iOS) records streamed with
 * `idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics` over USB.
 * Built only against real captures in fixtures/ios (docs/technical-spike.md §3).
 *
 * Record shape (one header line, optional indented continuation lines):
 *   Dec  3 11:25:23.407310 CFAPlay(UnityFramework)[38763] <Debug>: 12.12.0 - [FirebaseAnalytics][I-ACS023051] Logging event: origin, name, params: app, element_click, {
 *       build = 423;
 *       ga_event_origin (_o) = app;
 *   }
 *
 * Fed one complete line at a time (LineSplitter turns chunks into lines), so
 * the result never depends on how the stream was chunked. A record closes on
 * its `}` line, on the next header, or on flush()/reset().
 *
 * Every real event was seen as three consecutive records from the same pid:
 *   I-ACS023051 Logging event (what the app logged)
 *   I-ACS023073 Debug mode is enabled … (only in debug mode)
 *   I-ACS023072 Event logged (final params incl. _dbg / _r)
 * An event is emitted when its 023072 is linked, when the same pid starts its
 * next 023051, or on flush()/reset(). That depends on line order only.
 *
 * Values are printed unquoted and unescaped, so types are NOT recoverable and a
 * value containing ";" or a newline would be ambiguous. Keys are printed sorted
 * (NSDictionary), not in the app's order.
 */
import type { ParserDiagnostic } from "../android/parser.ts";

export const IOS_PARSER_VERSION = "1.0.0";

const HEADER =
  /^([A-Z][a-z]{2} +\d+ \d{2}:\d{2}:\d{2}\.\d+) (\S+?)(?:\(([^)]*)\))?\[(\d+)\] <(\w+)>: (\S+) - \[(Firebase\w*)\]\[(I-[A-Z]+\d+)\] (.*)$/;
/** Any syslog message header (another subsystem's message that also matched `-m`). */
const GENERIC_HEADER = /^[A-Z][a-z]{2} +\d+ \d{2}:\d{2}:\d{2}\.\d+ \S+\[\d+\] <\w+>: /;

/** A parameter block never had more than ~60 lines; anything far beyond is treated as runaway. */
const MAX_CONTINUATION_LINES = 5_000;

export interface SyslogHeader {
  timestamp: string;
  process: string;
  library?: string;
  pid: number;
  level: string;
  sdkVersion: string;
  component: string;
  messageCode: string;
  message: string;
}

export interface SyslogRecord extends SyslogHeader {
  /** Raw record id (line number in one-pass mode) of the header line. */
  lineNo: number;
  continuation: string[];
  /** Ids of the header and every continuation line. */
  rawIds: number[];
  /** False when the record ended without its closing `}`. */
  closed: boolean;
}

export interface IosParam {
  name: string;
  shortName?: string;
  raw: string;
  type: "unknown";
}

export interface IosEvent {
  eventName: string;
  shortName?: string;
  origin: string;
  params: IosParam[];
  process: string;
  library?: string;
  pid: number;
  level: string;
  sdkVersion: string;
  /** Header time exactly as printed (no year, no zone). */
  timestamp: string;
  /** Params as finally stored by the SDK (I-ACS023072), incl. _dbg / _r. */
  loggedParams?: IosParam[];
  /** The SDK printed I-ACS023073 "Debug mode is enabled. Marking event as debug and real-time." for this event. */
  debugMode: boolean;
  /** Lines of the I-ACS023051 record. */
  rawIds: number[];
  /** Lines of the I-ACS023073 record, if any. */
  debugRawIds: number[];
  /** Lines of the I-ACS023072 record, if any. */
  loggedRawIds: number[];
  confidence: "high" | "medium" | "low";
  warnings: string[];
}

export interface IosRejectedEvent {
  eventName: string;
  reason: string;
  process: string;
  pid: number;
  timestamp: string;
  rawIds: number[];
}

/**
 * What one app launch (pid) said about its own Firebase logging, from the
 * Notice-level records the SDK prints even when debug logging is off.
 * `debugLogging: false` means Debug-level records, including every
 * `Logging event`, will NOT appear for this process.
 */
export interface IosProcessState {
  pid: number;
  process: string;
  sdkVersion: string;
  /** Saw `I-ACS023007 Analytics v.… started` (the SDK started in this process). */
  started?: boolean;
  debugLogging?: boolean;
  /** The argument the SDK itself suggests to flip the state. */
  hintArgument?: string;
  /** Saw I-ACS023073 (events marked debug + real-time) for this pid. */
  debugModeMarked?: boolean;
  rawIds: number[];
}

export type IosParserOutput =
  | { kind: "event"; event: IosEvent }
  | { kind: "rejected"; rejected: IosRejectedEvent }
  /** The state of `pid` changed; `rawIds` are the lines that changed it. */
  | { kind: "process_state"; state: IosProcessState; change: "started" | "debug_logging" | "debug_marked"; rawIds: number[] }
  | { kind: "diagnostic"; diagnostic: ParserDiagnostic };

/** What a line was, as far as the parser can tell when it arrives. */
export type IosLineStatus =
  | "blank"
  | "event" // header or continuation of an I-ACS023051 record
  | "event_debug" // I-ACS023073
  | "event_logged" // I-ACS023072
  | "rejection" // I-ACS013002
  | "process_state" // I-ACS023007 / 023008 / 023009
  | "firebase_other" // another Firebase record (screen view, upload, user property, …)
  | "other_message" // a non-Firebase syslog message that matched the filter
  | "orphan"; // a line that belongs to no record

export interface IosPushResult {
  status: IosLineStatus;
  /** The header, when this line is one. */
  header: SyslogHeader | null;
  outputs: IosParserOutput[];
}

const LOGGING = /^Logging event: origin, name, params: ([^,]+), (.+), \{$/;
const DEBUG_MARK = /^Debug mode is enabled\. Marking event as debug and real-time\. Event name, parameters: (.+), \{$/;
const LOGGED = /^Event logged\. Event name, event params: (.+), \{$/;
// <Error> … [FirebaseAnalytics][I-ACS013002] Event name must contain only letters, numbers, or underscores: age-requested
const REJECTED = /^Event name must contain only letters, numbers, or underscores: (.*)$/;
// <Notice> … [I-ACS023008] To enable debug logging set the following application argument: -FIRAnalyticsDebugEnabled (…)
// <Notice> … [I-ACS023008] To disable debug logging set the following application argument: -noFIRAnalyticsDebugEnabled (…)
const DEBUG_HINT = /^To (enable|disable) debug logging set the following application argument: (\S+)/;
const STARTED = /^Analytics v\.(\S+) started$/;

export function parseSyslogHeader(line: string): SyslogHeader | null {
  const m = HEADER.exec(line);
  if (!m) return null;
  return {
    timestamp: m[1], process: m[2], ...(m[3] !== undefined ? { library: m[3] } : {}), pid: Number(m[4]), level: m[5],
    sdkVersion: m[6], component: m[7], messageCode: m[8], message: m[9],
  };
}

export function splitName(s: string): { name: string; shortName?: string } {
  const m = /^(.*) \((_[A-Za-z0-9]+)\)$/.exec(s);
  return m ? { name: m[1], shortName: m[2] } : { name: s };
}

function parseParams(rec: SyslogRecord, warnings: string[]): IosParam[] {
  const body = rec.closed ? rec.continuation.slice(0, -1) : rec.continuation;
  if (!rec.closed) warnings.push("parameter block not closed (truncated record)");
  const params: IosParam[] = [];
  for (const line of body) {
    const m = /^ {4}(\S.*?) = (.*);$/.exec(line);
    if (!m) {
      warnings.push(`unparseable parameter line: ${JSON.stringify(line)}`);
      continue;
    }
    params.push({ ...splitName(m[1]), raw: m[2], type: "unknown" });
  }
  return params;
}

function recordKind(h: SyslogHeader): IosLineStatus {
  if (h.component !== "FirebaseAnalytics") return "firebase_other";
  switch (h.messageCode) {
    case "I-ACS023051":
      return LOGGING.test(h.message) ? "event" : "firebase_other";
    case "I-ACS023073":
      return "event_debug";
    case "I-ACS023072":
      return "event_logged";
    case "I-ACS013002":
      return "rejection";
    case "I-ACS023007":
    case "I-ACS023008":
    case "I-ACS023009":
      return "process_state";
    default:
      return "firebase_other";
  }
}

interface OpenRecord {
  rec: SyslogRecord;
  kind: IosLineStatus;
}

export class IosSyslogParser {
  private open: OpenRecord | null = null;
  /** Per pid: the event whose 023072 has not arrived yet. */
  private readonly pending = new Map<number, IosEvent>();
  private readonly processes = new Map<number, IosProcessState>();

  /** Per-pid state seen so far (copies). */
  processStates(): IosProcessState[] {
    return [...this.processes.values()].map((p) => ({ ...p, rawIds: [...p.rawIds] }));
  }

  push(line: { id: number; text: string }): IosPushResult {
    const text = line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
    const outputs: IosParserOutput[] = [];
    const header = parseSyslogHeader(text);
    if (header) {
      this.closeOpen(outputs);
      const rec: SyslogRecord = { ...header, lineNo: line.id, continuation: [], rawIds: [line.id], closed: true };
      const kind = recordKind(header);
      if (header.message.endsWith("{")) {
        rec.closed = false;
        this.open = { rec, kind };
      } else {
        this.handleRecord(rec, kind, outputs);
      }
      return { status: kind, header, outputs };
    }
    if (GENERIC_HEADER.test(text)) {
      // Another subsystem's message: it ends any open Firebase record.
      this.closeOpen(outputs);
      return { status: "other_message", header: null, outputs };
    }
    if (this.open) {
      if (text === "") return { status: "blank", header: null, outputs };
      const o = this.open;
      o.rec.continuation.push(text);
      o.rec.rawIds.push(line.id);
      if (text === "}") {
        o.rec.closed = true;
        this.open = null;
        this.handleRecord(o.rec, o.kind, outputs);
      } else if (o.rec.continuation.length >= MAX_CONTINUATION_LINES) {
        this.open = null;
        outputs.push(diag("runaway_record", "warning", `record ${o.rec.messageCode} had ${MAX_CONTINUATION_LINES} lines without a closing "}"; closed as truncated`, [o.rec.lineNo]));
        this.handleRecord(o.rec, o.kind, outputs);
      }
      return { status: o.kind, header: null, outputs };
    }
    if (text === "") return { status: "blank", header: null, outputs };
    outputs.push(diag("orphan_line", "warning", "a line that belongs to no Firebase record (no header before it on this connection); kept raw", [line.id]));
    return { status: "orphan", header: null, outputs };
  }

  /** End of input: closes an open record and emits every held event. */
  flush(): IosParserOutput[] {
    const outputs: IosParserOutput[] = [];
    this.closeOpen(outputs);
    for (const [pid, ev] of this.pending) {
      this.pending.delete(pid);
      outputs.push({ kind: "event", event: finish(ev) });
    }
    return outputs;
  }

  /**
   * The collector restarted (new relay connection): nothing that follows can
   * continue an open record. Per-pid state is kept.
   */
  reset(): IosParserOutput[] {
    return this.flush();
  }

  /**
   * The capture was paused (Milestone 7): the relay connection is closed and
   * the next line comes from after the resume. A record still open (a header
   * ending in "{" without its closing "}") is cut in half: it is dropped with
   * a warning, never completed with lines logged after the resume, and its
   * lines stay stored raw. Events whose records were complete before the pause
   * are emitted as on reset(). Per-pid state is kept.
   */
  cutForPause(): IosParserOutput[] {
    const outputs: IosParserOutput[] = [];
    const o = this.open;
    if (o) {
      this.open = null;
      outputs.push(
        diag("event_cut_by_pause", "warning",
          `record ${o.rec.messageCode} from ${o.rec.process}[${o.rec.pid}] was still open when the capture was paused; it was dropped (never joined with lines logged after the resume). Its lines are kept raw.`,
          o.rec.rawIds),
      );
    }
    outputs.push(...this.flush());
    return outputs;
  }

  private closeOpen(outputs: IosParserOutput[]) {
    const o = this.open;
    if (!o) return;
    this.open = null;
    this.handleRecord(o.rec, o.kind, outputs);
  }

  private proc(rec: SyslogRecord): IosProcessState {
    let p = this.processes.get(rec.pid);
    if (!p) this.processes.set(rec.pid, (p = { pid: rec.pid, process: rec.process, sdkVersion: rec.sdkVersion, rawIds: [] }));
    return p;
  }

  private stateChange(p: IosProcessState, change: "started" | "debug_logging" | "debug_marked", rawIds: number[], outputs: IosParserOutput[]) {
    p.rawIds.push(...rawIds);
    outputs.push({ kind: "process_state", state: { ...p, rawIds: [...p.rawIds] }, change, rawIds });
  }

  private handleRecord(rec: SyslogRecord, kind: IosLineStatus, outputs: IosParserOutput[]) {
    switch (kind) {
      case "event": {
        const m = LOGGING.exec(rec.message)!;
        const held = this.pending.get(rec.pid);
        if (held) {
          this.pending.delete(rec.pid);
          outputs.push({ kind: "event", event: finish(held) });
        }
        const warnings: string[] = [];
        const { name, shortName } = splitName(m[2]);
        const ev: IosEvent = {
          eventName: name, origin: m[1], params: parseParams(rec, warnings), process: rec.process, pid: rec.pid, level: rec.level,
          sdkVersion: rec.sdkVersion, timestamp: rec.timestamp, debugMode: false, rawIds: rec.rawIds, debugRawIds: [], loggedRawIds: [],
          confidence: "high", warnings,
        };
        if (shortName !== undefined) ev.shortName = shortName;
        if (rec.library !== undefined) ev.library = rec.library;
        this.pending.set(rec.pid, ev);
        return;
      }
      case "event_debug": {
        const m = DEBUG_MARK.exec(rec.message);
        const held = this.pending.get(rec.pid);
        if (m && held && splitName(m[1]).name === held.eventName && held.debugRawIds.length === 0) {
          held.debugMode = true;
          held.debugRawIds = rec.rawIds;
        } else {
          outputs.push(diag("unlinked_debug_mark", "info", `${rec.messageCode} for pid ${rec.pid} did not follow a matching "Logging event" record`, rec.rawIds));
        }
        if (m) {
          const p = this.proc(rec);
          if (!p.debugModeMarked) {
            p.debugModeMarked = true;
            this.stateChange(p, "debug_marked", [rec.lineNo], outputs);
          }
        }
        return;
      }
      case "event_logged": {
        const m = LOGGED.exec(rec.message);
        const held = this.pending.get(rec.pid);
        if (m && held && splitName(m[1]).name === held.eventName) {
          this.pending.delete(rec.pid);
          held.loggedParams = parseParams(rec, held.warnings);
          held.loggedRawIds = rec.rawIds;
          outputs.push({ kind: "event", event: finish(held) });
        } else {
          outputs.push(diag("unlinked_event_logged", "info",
            `${rec.messageCode} "Event logged" for pid ${rec.pid} did not follow a matching "Logging event" record; kept raw only`, rec.rawIds));
        }
        return;
      }
      case "rejection": {
        const m = REJECTED.exec(rec.message);
        if (m) {
          outputs.push({ kind: "rejected", rejected: { eventName: m[1], reason: rec.message, process: rec.process, pid: rec.pid, timestamp: rec.timestamp, rawIds: rec.rawIds } });
        } else {
          outputs.push(diag("unrecognised_rejection", "warning", `the SDK reported ${rec.messageCode} in a form this parser does not know: ${rec.message.slice(0, 300)}`, rec.rawIds));
        }
        return;
      }
      case "process_state": {
        const p = this.proc(rec);
        if (rec.messageCode === "I-ACS023007" && STARTED.test(rec.message)) {
          p.started = true;
          this.stateChange(p, "started", rec.rawIds, outputs);
        } else if (rec.messageCode === "I-ACS023008") {
          const hint = DEBUG_HINT.exec(rec.message);
          if (!hint) return;
          // "To enable debug logging…" is printed when it is off, and vice versa.
          p.debugLogging = hint[1] === "disable";
          p.hintArgument = hint[2];
          this.stateChange(p, "debug_logging", rec.rawIds, outputs);
        } else if (rec.messageCode === "I-ACS023009" && rec.message === "Debug logging enabled") {
          p.debugLogging = true;
          this.stateChange(p, "debug_logging", rec.rawIds, outputs);
        }
        return;
      }
      default:
        return;
    }
  }
}

function finish(ev: IosEvent): IosEvent {
  const truncated = ev.warnings.some((w) => w.includes("not closed"));
  ev.confidence = truncated ? "low" : ev.warnings.length > 0 ? "medium" : "high";
  return ev;
}

function diag(code: string, severity: ParserDiagnostic["severity"], message: string, rawIds: number[]): IosParserOutput {
  return { kind: "diagnostic", diagnostic: { code, severity, message, rawIds } };
}

/** One-pass parse of a whole capture (line numbers are the raw ids). */
export function parseFirebaseSyslog(text: string) {
  const parser = new IosSyslogParser();
  const events: IosEvent[] = [];
  const rejected: IosRejectedEvent[] = [];
  const diagnostics: ParserDiagnostic[] = [];
  const orphanLines: number[] = [];
  let records = 0;
  const take = (outs: IosParserOutput[]) => {
    for (const o of outs) {
      if (o.kind === "event") events.push(o.event);
      else if (o.kind === "rejected") rejected.push(o.rejected);
      else if (o.kind === "diagnostic") {
        diagnostics.push(o.diagnostic);
        if (o.diagnostic.code === "orphan_line") orphanLines.push(...o.diagnostic.rawIds);
      }
    }
  };
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  lines.forEach((t, i) => {
    const r = parser.push({ id: i + 1, text: t });
    if (r.header) records++;
    take(r.outputs);
  });
  take(parser.flush());
  return { parserVersion: IOS_PARSER_VERSION, events, rejected, diagnostics, processes: parser.processStates(), records, orphanLines };
}
