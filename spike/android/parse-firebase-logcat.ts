/**
 * SPIKE parser for Firebase Analytics (Android) logcat output.
 *
 * Built only against real captures in fixtures/android. It is deliberately
 * conservative: anything it cannot identify with confidence is surfaced as a
 * diagnostic or as an `unknown` value, never guessed.
 *
 * Three record kinds are recognised:
 *  1. "Logging event:" lines (real time, emitted when the SDK accepts an event).
 *     Parameter types are NOT recoverable here: values are Bundle.toString() text.
 *  2. "batch { … } // End-of-batch" multi-line dumps (emitted at upload time).
 *     These carry typed values (string_value / int_value / double_value).
 *  3. App-side rejection errors ("Invalid public event name …").
 */

export const PARSER_VERSION = "0.1.0-spike";

// ---------------------------------------------------------------------------
// Raw logcat records
// ---------------------------------------------------------------------------

export interface RawRecord {
  lineNo: number;
  /** As printed by logcat. With `-v time` there is no year or zone. */
  timestamp: string;
  zone?: string;
  uid?: string;
  pid: number;
  tid?: number;
  level: string;
  tag: string;
  message: string;
  raw: string;
}

// `-v threadtime,year,zone,uid`:
// 2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : Logging event: …
const THREADTIME_YEAR_ZONE_UID =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) ([+-]\d{4}) +(\S+) +(\d+) +(\d+) ([VDIWEF]) (\S+?)\s*: ?(.*)$/;
// `-v threadtime`: 12-03 11:15:49.049  3712  6447 V FA-SVC  : …
const THREADTIME = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) +(\d+) +(\d+) ([VDIWEF]) (\S+?)\s*: ?(.*)$/;
// `-v time` (the format in Firebase docs): 12-03 11:15:49.049 V/FA-SVC  ( 3712): …
const TIME = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) ([VDIWEF])\/(\S+?)\s*\(\s*(\d+)\): ?(.*)$/;

export function parseLogcatLine(raw: string, lineNo: number): RawRecord | null {
  let m = THREADTIME_YEAR_ZONE_UID.exec(raw);
  if (m) {
    return { lineNo, raw, timestamp: m[1], zone: m[2], uid: m[3], pid: +m[4], tid: +m[5], level: m[6], tag: m[7], message: m[8] };
  }
  m = THREADTIME.exec(raw);
  if (m) return { lineNo, raw, timestamp: m[1], pid: +m[2], tid: +m[3], level: m[4], tag: m[5], message: m[6] };
  m = TIME.exec(raw);
  if (m) return { lineNo, raw, timestamp: m[1], level: m[2], tag: m[3], pid: +m[4], message: m[5] };
  return null;
}

// ---------------------------------------------------------------------------
// Output model (spike shape, mapped to the canonical model in Milestone 1)
// ---------------------------------------------------------------------------

export type ValueType = "string" | "integer" | "number" | "unknown";

export interface ParsedParam {
  /** Display name as logged, e.g. `ga_screen` */
  name: string;
  /** Internal short name when logged, e.g. `_sn` */
  shortName?: string;
  /** Exact text from the log. Never coerced. */
  raw: string;
  type: ValueType;
  /** Present only for typed sources (batch dump). */
  value?: string | number;
}

export interface Diagnostic {
  code: string;
  message: string;
  lineNo: number;
}

export interface ParsedEvent {
  source: "logging_event_line" | "upload_batch";
  eventName: string;
  shortName?: string;
  origin?: string;
  params: ParsedParam[];
  appId?: string;
  gmpAppId?: string;
  attribution: "batch_app_id" | "service_context" | "unknown";
  confidence: "high" | "medium" | "low";
  timestamp: string;
  zone?: string;
  /** Epoch ms from the batch dump (device clock), when available. */
  timestampMillis?: number;
  rawLineNos: number[];
  warnings: string[];
}

export interface RejectedEvent {
  eventName: string;
  reason: string;
  appId?: string;
  pid: number;
  timestamp: string;
  rawLineNos: number[];
}

export interface ParseResult {
  parserVersion: string;
  events: ParsedEvent[];
  rejected: RejectedEvent[];
  /** gmp_app_id -> package, learned from the app-side "App measurement enabled" line. */
  appIdsByGmpAppId: Record<string, string>;
  diagnostics: Diagnostic[];
  stats: { lines: number; records: number; unrecognisedLines: number };
}

// ---------------------------------------------------------------------------
// Name helpers
// ---------------------------------------------------------------------------

/** `screen_view(_vs)` -> { name: "screen_view", shortName: "_vs" } */
export function splitLoggedName(s: string): { name: string; shortName?: string } {
  const m = /^(.*)\((_[A-Za-z0-9]+)\)$/.exec(s);
  return m ? { name: m[1], shortName: m[2] } : { name: s };
}

// ---------------------------------------------------------------------------
// Bundle[{k=v, k2=v2}] parsing
// ---------------------------------------------------------------------------

// A parameter key as Firebase prints it: name, optionally followed by (_short).
const KEY_AT_START = /^([A-Za-z][A-Za-z0-9_]*(?:\(_[A-Za-z0-9]+\))?)=/;

/**
 * Splits the inside of `Bundle[{ … }]` into key/value pairs.
 *
 * The format is not escaped: a value containing ", " is indistinguishable from
 * a separator. We only split on ", " when it is followed by something that
 * looks like `key=` and we are not inside brackets. Values that still contain
 * ", " are flagged so the UI can show the ambiguity.
 */
export function parseBundleBody(body: string): { params: ParsedParam[]; warnings: string[] } {
  const params: ParsedParam[] = [];
  const warnings: string[] = [];
  if (body.trim() === "") return { params, warnings };

  const segments: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === "," && body[i + 1] === " " && KEY_AT_START.test(body.slice(i + 2))) {
      segments.push(body.slice(start, i));
      start = i + 2;
    }
  }
  segments.push(body.slice(start));

  for (const seg of segments) {
    const m = KEY_AT_START.exec(seg);
    if (!m) {
      warnings.push(`unparseable parameter segment: ${JSON.stringify(seg)}`);
      continue;
    }
    const { name, shortName } = splitLoggedName(m[1]);
    const raw = seg.slice(m[0].length);
    if (raw.includes(", ")) warnings.push(`value of "${name}" contains ", " — separator is ambiguous in this log format`);
    if (/^\[L[\w.$]+;@[0-9a-f]+$/.test(raw)) warnings.push(`value of "${name}" is a Java array identity string; contents not logged`);
    if (raw.startsWith("Bundle[") || raw.startsWith("[")) warnings.push(`value of "${name}" is nested; nested values are kept raw until a real fixture is captured`);
    params.push({ name, shortName, raw, type: "unknown" });
  }
  return { params, warnings };
}

// Logging event: origin=app,name=startup,params=Bundle[{…}]
const LOGGING_EVENT = /^Logging event: origin=([^,]*),name=([^,]*),params=Bundle\[\{(.*)\}\]$/;

// ---------------------------------------------------------------------------
// Upload batch dumps
// ---------------------------------------------------------------------------

interface ProtoNode {
  name: string;
  fields: Array<[string, string]>;
  children: ProtoNode[];
  lineNo: number;
}

function parseBatchBlock(lines: RawRecord[]): ProtoNode {
  const root: ProtoNode = { name: "batch", fields: [], children: [], lineNo: lines[0].lineNo };
  const stack: ProtoNode[] = [root];
  for (const rec of lines.slice(1)) {
    const text = rec.message.trim();
    if (text.startsWith("}")) {
      stack.pop();
      continue;
    }
    const open = /^(\w+) \{$/.exec(text);
    if (open) {
      const node: ProtoNode = { name: open[1], fields: [], children: [], lineNo: rec.lineNo };
      stack[stack.length - 1]?.children.push(node);
      stack.push(node);
      continue;
    }
    const field = /^(\w+): ?(.*)$/.exec(text);
    if (field) stack[stack.length - 1]?.fields.push([field[1], field[2]]);
  }
  return root;
}

const field = (n: ProtoNode, k: string) => n.fields.find(([f]) => f === k)?.[1];

function typedParam(p: ProtoNode): ParsedParam {
  const { name, shortName } = splitLoggedName(field(p, "name") ?? "");
  // Proto text format prints set fields only, but the Firebase dump also prints
  // an empty string_value next to int_value, so prefer the numeric fields.
  const i = field(p, "int_value");
  if (i !== undefined) return { name, shortName, raw: i, type: "integer", value: Number.isSafeInteger(Number(i)) ? Number(i) : i };
  const d = field(p, "double_value");
  if (d !== undefined) return { name, shortName, raw: d, type: "number", value: Number(d) };
  const s = field(p, "string_value");
  if (s !== undefined) return { name, shortName, raw: s, type: "string", value: s };
  return { name, shortName, raw: JSON.stringify(p.fields), type: "unknown" };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export function parseFirebaseLogcat(text: string): ParseResult {
  const lines = text.split(/\r?\n/);
  const result: ParseResult = {
    parserVersion: PARSER_VERSION,
    events: [],
    rejected: [],
    appIdsByGmpAppId: {},
    diagnostics: [],
    stats: { lines: lines.length, records: 0, unrecognisedLines: 0 },
  };

  const records: RawRecord[] = [];
  lines.forEach((l, i) => {
    if (l === "" || l.startsWith("--------- beginning of")) return;
    const r = parseLogcatLine(l, i + 1);
    if (r) records.push(r);
    else {
      result.stats.unrecognisedLines++;
      result.diagnostics.push({ code: "unrecognised_line", message: l.slice(0, 200), lineNo: i + 1 });
    }
  });
  result.stats.records = records.length;

  // Pass 1: learn gmp_app_id -> package and pid -> package from app-side lines.
  const appIdByPid = new Map<number, string>();
  for (const r of records) {
    const m = /^App measurement enabled for app package, google app id: (\S+), (\S+)$/.exec(r.message);
    if (m) {
      result.appIdsByGmpAppId[m[2]] = m[1];
      appIdByPid.set(r.pid, m[1]);
    }
  }

  // Pass 2: walk records, tracking measurement-service context per thread.
  const ctxKey = (r: RawRecord) => `${r.pid}:${r.tid ?? "?"}`;
  const serviceCtx = new Map<string, { gmpAppId?: string; appId?: string; lineNo: number }>();
  const pendingAppId = new Map<string, string>();
  const batchLines = new Map<number, RawRecord[]>();

  for (const r of records) {
    const msg = r.message;

    // --- batch dump accumulation (multi-line, keyed by pid) -----------------
    if (msg === "batch {") {
      batchLines.set(r.pid, [r]);
      continue;
    }
    const pending = batchLines.get(r.pid);
    if (pending) {
      if (msg === "} // End-of-batch") {
        batchLines.delete(r.pid);
        pending.push(r);
        emitBatch(pending, result);
      } else {
        pending.push(r);
      }
      continue;
    }

    // --- service context lines --------------------------------------------
    // Observed order per event on the service thread:
    //   [Populate EES config … appId: X]   (optional, precedes)
    //   Parsed config. version, gmp_app_id: V, G
    //   [EES not loaded for: X]            (optional, follows)
    //   Logging event: …
    let m = /^Populate EES config from database on cache miss\. appId: (\S+)$/.exec(msg);
    if (m) {
      pendingAppId.set(ctxKey(r), m[1]);
      continue;
    }
    m = /^Parsed config\. version, gmp_app_id: \S+, (\S+)$/.exec(msg);
    if (m) {
      const mapped = result.appIdsByGmpAppId[m[1]];
      const pending = pendingAppId.get(ctxKey(r));
      pendingAppId.delete(ctxKey(r));
      if (mapped && pending && mapped !== pending) {
        result.diagnostics.push({ code: "attribution_conflict", message: `${mapped} vs ${pending}`, lineNo: r.lineNo });
      }
      serviceCtx.set(ctxKey(r), { gmpAppId: m[1], appId: mapped ?? pending, lineNo: r.lineNo });
      continue;
    }
    m = /^EES not loaded for: (\S+)$/.exec(msg);
    if (m) {
      const c = serviceCtx.get(ctxKey(r));
      if (c && !c.appId) c.appId = m[1];
      else if (c && c.appId !== m[1]) {
        result.diagnostics.push({ code: "attribution_conflict", message: `${c.appId} vs ${m[1]}`, lineNo: r.lineNo });
      }
      continue;
    }

    // --- real-time event line ---------------------------------------------
    m = LOGGING_EVENT.exec(msg);
    if (m) {
      const { name, shortName } = splitLoggedName(m[2]);
      const { params, warnings } = parseBundleBody(m[3]);
      const c = serviceCtx.get(ctxKey(r));
      const distance = c ? r.lineNo - c.lineNo : Infinity;
      const attributed = c?.appId;
      const confidence: ParsedEvent["confidence"] =
        warnings.length > 0 || !attributed ? (attributed ? "medium" : "low") : distance <= 3 ? "high" : "medium";
      if (!attributed) warnings.push("could not attribute event to an app package");
      result.events.push({
        source: "logging_event_line",
        eventName: name,
        shortName,
        origin: m[1],
        params,
        appId: attributed,
        gmpAppId: c?.gmpAppId,
        attribution: attributed ? "service_context" : "unknown",
        confidence,
        timestamp: r.timestamp,
        zone: r.zone,
        rawLineNos: c ? [c.lineNo, r.lineNo] : [r.lineNo],
        warnings,
      });
      continue;
    }
    if (msg.startsWith("Logging event")) {
      result.diagnostics.push({ code: "unparsed_logging_event", message: msg.slice(0, 200), lineNo: r.lineNo });
      continue;
    }

    // --- app-side rejection ------------------------------------------------
    m = /^Invalid public event name\. Event will not be logged \(FE\): (.*)$/.exec(msg);
    if (m) {
      const prev = records.find((x) => x.pid === r.pid && x.lineNo < r.lineNo && x.lineNo >= r.lineNo - 3 && x.level === "E" && x.message.startsWith("Name must"));
      result.rejected.push({
        eventName: m[1],
        reason: prev?.message ?? "Invalid public event name",
        appId: appIdByPid.get(r.pid),
        pid: r.pid,
        timestamp: r.timestamp,
        rawLineNos: prev ? [prev.lineNo, r.lineNo] : [r.lineNo],
      });
    }
  }

  for (const [pid, pending] of batchLines) {
    result.diagnostics.push({ code: "truncated_batch", message: `batch dump from pid ${pid} never closed`, lineNo: pending[0].lineNo });
  }
  return result;
}

function emitBatch(lines: RawRecord[], result: ParseResult) {
  const tree = parseBatchBlock(lines);
  for (const bundle of tree.children.filter((c) => c.name === "bundle")) {
    const appId = field(bundle, "app_id");
    const gmpAppId = field(bundle, "gmp_app_id");
    for (const ev of bundle.children.filter((c) => c.name === "event")) {
      const { name, shortName } = splitLoggedName(field(ev, "name") ?? "");
      const ts = Number(field(ev, "timestamp_millis"));
      const warnings: string[] = [];
      const params = ev.children.filter((c) => c.name === "param").map(typedParam);
      if (params.some((p) => p.type === "unknown")) warnings.push("one or more params had no recognised value field");
      result.events.push({
        source: "upload_batch",
        eventName: name,
        shortName,
        params,
        appId,
        gmpAppId,
        attribution: appId ? "batch_app_id" : "unknown",
        confidence: appId && warnings.length === 0 ? "high" : "medium",
        timestamp: lines[0].timestamp,
        zone: lines[0].zone,
        timestampMillis: Number.isFinite(ts) ? ts : undefined,
        rawLineNos: [ev.lineNo],
        warnings,
      });
    }
  }
}
