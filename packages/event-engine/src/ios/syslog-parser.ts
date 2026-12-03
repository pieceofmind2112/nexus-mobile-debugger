/**
 * SPIKE parser for Firebase Analytics (iOS) records streamed with
 * `idevicesyslog` over USB. Built against fixtures/ios only.
 *
 * Record shape (one header line, optional indented continuation lines):
 *   Dec  3 11:25:23.407310 CFAPlay(UnityFramework)[38763] <Debug>: 12.12.0 - [FirebaseAnalytics][I-ACS023051] Logging event: origin, name, params: app, element_click, {
 *       build = 423;
 *       ga_event_origin (_o) = app;
 *   }
 *
 * Values are printed unquoted and unescaped, so types are NOT recoverable and a
 * value containing ";" or a newline would be ambiguous.
 */

export const IOS_PARSER_VERSION = "0.2.0";

const HEADER =
  /^([A-Z][a-z]{2} +\d+ \d{2}:\d{2}:\d{2}\.\d+) (\S+?)(?:\(([^)]*)\))?\[(\d+)\] <(\w+)>: (\S+) - \[(Firebase\w*)\]\[(I-[A-Z]+\d+)\] (.*)$/;

export interface SyslogRecord {
  lineNo: number;
  timestamp: string;
  process: string;
  library?: string;
  pid: number;
  level: string;
  sdkVersion: string;
  component: string;
  messageCode: string;
  message: string;
  continuation: string[];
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
  pid: number;
  sdkVersion: string;
  timestamp: string;
  /** Params as finally stored by the SDK (I-ACS023072), incl. _dbg / _r. */
  loggedParams?: IosParam[];
  debugMode: boolean;
  rawLineNos: number[];
  warnings: string[];
}

export function readRecords(text: string): { records: SyslogRecord[]; orphanLines: number[] } {
  const records: SyslogRecord[] = [];
  const orphanLines: number[] = [];
  let open: SyslogRecord | null = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const m = HEADER.exec(line);
    if (m) {
      open = {
        lineNo: i + 1, timestamp: m[1], process: m[2], library: m[3], pid: +m[4], level: m[5],
        sdkVersion: m[6], component: m[7], messageCode: m[8], message: m[9], continuation: [],
      };
      records.push(open);
      // A record without a trailing "{" has no continuation block.
      if (!m[9].endsWith("{")) open = null;
      return;
    }
    if (open && line !== "") {
      open.continuation.push(line);
      if (line === "}") open = null;
      return;
    }
    if (line !== "") orphanLines.push(i + 1);
  });
  return { records, orphanLines };
}

function splitName(s: string): { name: string; shortName?: string } {
  const m = /^(.*) \((_[A-Za-z0-9]+)\)$/.exec(s);
  return m ? { name: m[1], shortName: m[2] } : { name: s };
}

function parseParams(rec: SyslogRecord, warnings: string[]): IosParam[] {
  const closed = rec.continuation.at(-1) === "}";
  const body = closed ? rec.continuation.slice(0, -1) : rec.continuation;
  if (!closed) warnings.push("parameter block not closed (truncated record)");
  const params: IosParam[] = [];
  for (const line of body) {
    const m = /^ {4}(.+?) = (.*);$/.exec(line);
    if (!m) {
      warnings.push(`unparseable parameter line: ${JSON.stringify(line)}`);
      continue;
    }
    params.push({ ...splitName(m[1]), raw: m[2], type: "unknown" });
  }
  return params;
}

const LOGGING = /^Logging event: origin, name, params: ([^,]+), (.+), \{$/;
const LOGGED = /^Event logged\. Event name, event params: (.+), \{$/;
// <Error> … [FirebaseAnalytics][I-ACS013002] Event name must contain only letters, numbers, or underscores: age-requested
const REJECTED = /^Event name must contain only letters, numbers, or underscores: (.*)$/;
// <Notice> … [I-ACS023008] To enable debug logging set the following application argument: -FIRAnalyticsDebugEnabled (…)
// <Notice> … [I-ACS023008] To disable debug logging set the following application argument: -noFIRAnalyticsDebugEnabled (…)
const DEBUG_HINT = /^To (enable|disable) debug logging set the following application argument: (\S+)/;

export interface IosRejectedEvent {
  eventName: string;
  reason: string;
  process: string;
  pid: number;
  timestamp: string;
  rawLineNos: number[];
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
  debugLogging?: boolean;
  /** The argument the SDK itself suggests to flip the state. */
  hintArgument?: string;
  rawLineNos: number[];
}

export function parseFirebaseSyslog(text: string) {
  const { records, orphanLines } = readRecords(text);
  const events: IosEvent[] = [];
  const rejected: IosRejectedEvent[] = [];
  const processes = new Map<number, IosProcessState>();
  const proc = (rec: SyslogRecord) => {
    let p = processes.get(rec.pid);
    if (!p) processes.set(rec.pid, (p = { pid: rec.pid, process: rec.process, sdkVersion: rec.sdkVersion, rawLineNos: [] }));
    return p;
  };
  for (const rec of records) {
    const hint = rec.messageCode === "I-ACS023008" ? DEBUG_HINT.exec(rec.message) : null;
    if (hint) {
      const p = proc(rec);
      // "To enable debug logging…" is printed when it is off, and vice versa.
      p.debugLogging = hint[1] === "disable";
      p.hintArgument = hint[2];
      p.rawLineNos.push(rec.lineNo);
      continue;
    }
    if (rec.messageCode === "I-ACS023009" && rec.message === "Debug logging enabled") {
      const p = proc(rec);
      p.debugLogging = true;
      p.rawLineNos.push(rec.lineNo);
      continue;
    }
    const rej = rec.messageCode === "I-ACS013002" ? REJECTED.exec(rec.message) : null;
    if (rej) {
      rejected.push({ eventName: rej[1], reason: rec.message, process: rec.process, pid: rec.pid, timestamp: rec.timestamp, rawLineNos: [rec.lineNo] });
      continue;
    }
    let m = LOGGING.exec(rec.message);
    if (rec.messageCode === "I-ACS023051" && m) {
      const warnings: string[] = [];
      const { name, shortName } = splitName(m[2]);
      events.push({
        eventName: name,
        shortName,
        origin: m[1],
        params: parseParams(rec, warnings),
        process: rec.process,
        pid: rec.pid,
        sdkVersion: rec.sdkVersion,
        timestamp: rec.timestamp,
        debugMode: false,
        rawLineNos: [rec.lineNo],
        warnings,
      });
      continue;
    }
    if (rec.messageCode === "I-ACS023073") {
      const last = [...events].reverse().find((e) => e.pid === rec.pid);
      if (last) last.debugMode = true;
      continue;
    }
    m = LOGGED.exec(rec.message);
    if (rec.messageCode === "I-ACS023072" && m) {
      const name = splitName(m[1]).name;
      const target = [...events].reverse().find((e) => e.pid === rec.pid && e.eventName === name && !e.loggedParams);
      if (target) {
        target.loggedParams = parseParams(rec, target.warnings);
        target.rawLineNos.push(rec.lineNo);
      }
    }
  }
  return { parserVersion: IOS_PARSER_VERSION, events, rejected, processes: [...processes.values()], records: records.length, orphanLines };
}
