/**
 * Event Inspector view models. Pure functions: the components render what
 * these return, and the tests drive them directly.
 *
 * Rules (spec §5, §13 rule 10):
 *  - `rawValue` is the exact logged text and is always shown.
 *  - A typed value is shown next to it only when a typed source supplied one;
 *    "unknown" stays unknown.
 *  - Nested values are walked as they are; nothing is parsed out of log text.
 */
import type { EvidenceLine, JsonValue, NormalizedEvent, Parameter } from "@nexus-mobile/event-engine/protocol";
import { matchingParams } from "../live-events/search.ts";

export interface ParamRow {
  index: number;
  name: string;
  shortName: string | null;
  /** Exact logged text. */
  rawValue: string;
  type: Parameter["type"];
  typeSource: Parameter["typeSource"];
  /** The typed value as JSON text, when a typed source supplied one. */
  typedValueJson: string | null;
  /** The typed value is an object or array (open it in the tree). */
  nested: boolean;
  /** The typed value's JSON text differs from the logged text (e.g. a typed number printed differently). */
  differsFromRaw: boolean;
  /** Name appears more than once in this event. */
  duplicateName: boolean;
}

export function paramRows(e: NormalizedEvent): ParamRow[] {
  const seen = new Map<string, number>();
  for (const p of e.parameters) seen.set(p.name, (seen.get(p.name) ?? 0) + 1);
  return e.parameters.map((p, index) => {
    const has = p.value !== undefined;
    const nested = has && p.value !== null && typeof p.value === "object";
    const typedValueJson = has ? JSON.stringify(p.value) : null;
    const asText = !has ? null : typeof p.value === "string" ? p.value : typedValueJson;
    return {
      index,
      name: p.name,
      shortName: p.shortName ?? null,
      rawValue: p.rawValue,
      type: p.type,
      typeSource: p.typeSource,
      typedValueJson,
      nested,
      differsFromRaw: asText !== null && asText !== p.rawValue,
      duplicateName: (seen.get(p.name) ?? 0) > 1,
    };
  });
}

export function typeNote(p: Pick<ParamRow, "type" | "typeSource">): string {
  if (p.type === "unknown") return "The log line does not state types. Shown as unknown rather than guessed.";
  return p.typeSource === "upload_batch" ? "Type stated by the SDK's upload batch dump for this event." : "Type stated by the log text.";
}

// --- JSON tree ----------------------------------------------------------------

export type TreeKind = "object" | "array" | "string" | "number" | "boolean" | "null";

export interface TreeRow {
  /** Stable path, e.g. `$.parameters[3].value[0].item_id`. */
  path: string;
  depth: number;
  /** Key or index label; null for the root. */
  label: string | null;
  kind: TreeKind;
  expandable: boolean;
  expanded: boolean;
  /** For containers: `{3}` / `[2]`. For scalars: the value as JSON text (strings quoted, so "" and "null" stay distinguishable). */
  text: string;
}

export const kindOf = (v: JsonValue): TreeKind => (v === null ? "null" : Array.isArray(v) ? "array" : (typeof v as TreeKind));

const keyPath = (parent: string, key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`);

/**
 * Flattens a JSON value into the rows currently visible. `expanded` holds
 * paths of open containers; `expandAllTo` opens every container down to that
 * depth as well (the root is depth 0).
 */
export function flattenTree(value: JsonValue, expanded: ReadonlySet<string>, opts: { rootPath?: string; expandAllTo?: number; maxRows?: number } = {}): TreeRow[] {
  const rows: TreeRow[] = [];
  const max = opts.maxRows ?? 20_000;
  const auto = opts.expandAllTo ?? 0;
  const walk = (v: JsonValue, path: string, depth: number, label: string | null) => {
    if (rows.length >= max) return;
    const kind = kindOf(v);
    if (kind === "object" || kind === "array") {
      const entries: Array<[string, JsonValue, string]> = Array.isArray(v)
        ? v.map((x, i) => [String(i), x, `${path}[${i}]`])
        : Object.entries(v as Record<string, JsonValue>).map(([k, x]) => [k, x, keyPath(path, k)]);
      const open = entries.length > 0 && (expanded.has(path) || depth < auto);
      rows.push({ path, depth, label, kind, expandable: entries.length > 0, expanded: open, text: kind === "array" ? `[${entries.length}]` : `{${entries.length}}` });
      if (open) for (const [k, x, p] of entries) walk(x, p, depth + 1, k);
      return;
    }
    rows.push({ path, depth, label, kind, expandable: false, expanded: false, text: JSON.stringify(v) });
  };
  walk(value, opts.rootPath ?? "$", 0, null);
  return rows;
}

/** Every container path in a value (for "expand all"). */
export function containerPaths(value: JsonValue, rootPath = "$"): string[] {
  const out: string[] = [];
  const walk = (v: JsonValue, path: string) => {
    if (Array.isArray(v)) {
      out.push(path);
      v.forEach((x, i) => walk(x, `${path}[${i}]`));
    } else if (v !== null && typeof v === "object") {
      out.push(path);
      for (const [k, x] of Object.entries(v)) walk(x as JsonValue, keyPath(path, k));
    }
  };
  walk(value, rootPath);
  return out;
}

// --- ecommerce items ------------------------------------------------------------

/** GA4 item fields shown first, in this order; any others follow in the order first seen. */
const ITEM_FIELD_ORDER = [
  "item_id", "item_name", "item_brand", "item_category", "item_category2", "item_category3", "item_category4", "item_category5",
  "item_variant", "item_list_id", "item_list_name", "index", "price", "quantity", "discount", "coupon", "affiliation", "location_id",
];

export interface ItemsView {
  paramIndex: number;
  columns: string[];
  /** One cell per column: JSON text of the value, or null when the item lacks the field. */
  rows: Array<Array<{ text: string; kind: TreeKind } | null>>;
}

/**
 * The readable `items` rendering, only when the data is genuinely structured:
 * a parameter named `items` whose typed value is an array of objects. A
 * bracketed log string (type unknown) never qualifies: it is shown raw.
 */
export function itemsView(e: NormalizedEvent): ItemsView | null {
  const index = e.parameters.findIndex((p) => p.name === "items");
  if (index < 0) return null;
  const p = e.parameters[index];
  if (p.type !== "array" || !Array.isArray(p.value)) return null;
  const items = p.value;
  if (!items.every((x) => x !== null && typeof x === "object" && !Array.isArray(x))) return null;
  const seen: string[] = [];
  for (const it of items as Array<Record<string, JsonValue>>) for (const k of Object.keys(it)) if (!seen.includes(k)) seen.push(k);
  const columns = [...ITEM_FIELD_ORDER.filter((k) => seen.includes(k)), ...seen.filter((k) => !ITEM_FIELD_ORDER.includes(k))];
  return {
    paramIndex: index,
    columns,
    rows: (items as Array<Record<string, JsonValue>>).map((it) =>
      columns.map((c) => (Object.hasOwn(it, c) ? { text: typeof it[c] === "string" ? (it[c] as string) : JSON.stringify(it[c]), kind: kindOf(it[c]) } : null)),
    ),
  };
}

// --- raw evidence ----------------------------------------------------------------

export const ROLE_LABELS: Record<string, string> = {
  context: "context",
  event: "event line",
  typed_source: "typed upload",
  sdk_debug: "SDK debug mark",
  sdk_logged: "SDK event logged",
};
export const roleLabel = (role: string) => ROLE_LABELS[role] ?? role;

export const ROLE_NOTES: Record<string, string> = {
  context: "A nearby line used to attribute the event to the app (e.g. the gmp_app_id it was logged under).",
  event: "The line the event and its parameters were read from.",
  typed_source: "A line of the upload batch dump that supplied parameter types.",
  sdk_debug: "iOS: the SDK's I-ACS023073 record (\"Debug mode is enabled. Marking event as debug and real-time.\").",
  sdk_logged: "iOS: the SDK's I-ACS023072 \"Event logged\" record, with the final parameters it stored (incl. _dbg and _r).",
};

/** Evidence lines grouped for display: the event line(s) first, then context, then typed upload, each in log order. */
export function orderedEvidence(lines: readonly EvidenceLine[]): EvidenceLine[] {
  const rank = (r: string) => (r === "event" ? 0 : r === "context" ? 1 : r === "typed_source" ? 2 : r === "sdk_debug" ? 3 : r === "sdk_logged" ? 4 : 5);
  return [...lines].sort((a, b) => rank(a.role) - rank(b.role) || a.rawRecordId - b.rawRecordId);
}

export type RawCheck = "found" | "not_found" | "not_checked";

/**
 * The text a parameter has in its log record: Android Bundle text
 * `name(_short)=value`, iOS NSDictionary text `name (_short) = value`.
 */
export function paramNeedle(e: NormalizedEvent, p: NormalizedEvent["parameters"][number]): string {
  if (e.capture.recordKind === "logging_event_record") return `${p.shortName ? `${p.name} (${p.shortName})` : p.name} = ${p.rawValue}`;
  return `${p.shortName ? `${p.name}(${p.shortName})` : p.name}=${p.rawValue}`;
}

/**
 * Raw vs normalized: is the parameter's `name=value` text present verbatim in
 * the event line(s)? A text search only, it parses nothing. On iOS each
 * parameter is its own line (`    name = value;`), matched whole. Upload-batch
 * events are not checked (their dump prints parameters in another layout).
 */
export function rawChecks(e: NormalizedEvent, evidence: readonly EvidenceLine[]): RawCheck[] {
  const lines = evidence.filter((l) => l.role === "event").map((l) => l.rawText);
  if (lines.length === 0) return e.parameters.map(() => "not_checked");
  if (e.capture.recordKind === "logging_event_record") {
    return e.parameters.map((p) => (lines.includes(`    ${paramNeedle(e, p)};`) ? "found" : "not_found"));
  }
  if (e.capture.recordKind !== "logging_event_line") return e.parameters.map(() => "not_checked");
  return e.parameters.map((p) => (lines.some((l) => l.includes(paramNeedle(e, p))) ? "found" : "not_found"));
}

/**
 * Where the parameters sit in an event line, for highlighting: [start, end) ranges of `key=value`.
 * `from` (Milestone 14): search only from there, so text in the log prefix is never taken for a parameter.
 */
export function highlightRanges(line: string, e: NormalizedEvent, from = 0): Array<{ start: number; end: number; paramIndex: number }> {
  const out: Array<{ start: number; end: number; paramIndex: number }> = [];
  e.parameters.forEach((p, paramIndex) => {
    const needle = paramNeedle(e, p);
    const start = line.indexOf(needle, from);
    if (start >= 0) out.push({ start, end: start + needle.length, paramIndex });
  });
  out.sort((a, b) => a.start - b.start);
  // Drop overlaps (a value containing another parameter's text).
  return out.filter((r, i) => i === 0 || r.start >= out[i - 1].end);
}

/** Splits a line into plain and highlighted segments. */
export function segments(line: string, ranges: ReadonlyArray<{ start: number; end: number; paramIndex: number }>) {
  const out: Array<{ text: string; paramIndex: number | null }> = [];
  let at = 0;
  for (const r of ranges) {
    if (r.start > at) out.push({ text: line.slice(at, r.start), paramIndex: null });
    out.push({ text: line.slice(r.start, r.end), paramIndex: r.paramIndex });
    at = r.end;
  }
  if (at < line.length) out.push({ text: line.slice(at), paramIndex: null });
  return out;
}

// --- raw log block (Milestone 14) ----------------------------------------------

/** iOS: the I-ACS023051 record's text before the values. */
const IOS_EVENT_MARK = "Logging event: origin, name, params:";
/** Android: after the logcat header and the tag (`V FA-SVC  : ` threadtime, `V/FA-SVC  ( 3712): ` time). */
const ANDROID_EVENT_MARK = "Logging event:";

/**
 * Where the log prefix of an event line ends: after `Logging event: origin,
 * name, params:` (iOS) or after the tag and `Logging event:` (Android). Null
 * when the line has no recognisable prefix: it is then shown in full, as before.
 * A text search only; nothing is parsed and the line is never changed.
 */
export function logPrefixEnd(line: string): number | null {
  const ios = line.indexOf(IOS_EVENT_MARK);
  if (ios > 0) return ios + IOS_EVENT_MARK.length;
  const android = line.indexOf(ANDROID_EVENT_MARK);
  // The tag separator must come right before it: `FA-SVC  : Logging event:` or `( 3712): Logging event:`.
  if (android > 0 && /:\s+$/.test(line.slice(0, android))) return android + ANDROID_EVENT_MARK.length;
  return null;
}

/** [start, end) of the event name in an event line, after the prefix: `name=<event>` (Android) or `, <event>,` (iOS). */
export function eventNameRange(line: string, eventName: string, from: number): { start: number; end: number } | null {
  if (!eventName) return null;
  const android = line.indexOf(`name=${eventName}`, from);
  if (android >= 0) {
    const after = line[android + 5 + eventName.length];
    if (after === undefined || after === "(" || after === ",") return { start: android + 5, end: android + 5 + eventName.length };
  }
  // iOS: `params: app, screen_view (_vs), {` (or `, name,` when there is no short name).
  for (let i = line.indexOf(`, ${eventName}`, from); i >= 0; i = line.indexOf(`, ${eventName}`, i + 1)) {
    const rest = line.slice(i + 2 + eventName.length, i + 4 + eventName.length);
    if (rest.startsWith(",") || rest === " (") return { start: i + 2, end: i + 2 + eventName.length };
  }
  return null;
}

export type RawPartKind = "prefix" | "name" | "text";
export interface RawPart {
  text: string;
  kind: RawPartKind;
  /** The parameter this text is (`name=value`), for the hover and click pairing. */
  paramIndex: number | null;
}

/**
 * An event line cut into its log prefix (muted), the event name (semibold),
 * the parameters' `name=value` texts and the text between. Joining the parts
 * gives the line back exactly. Other lines (context, upload batch…) are one
 * plain part.
 */
export function rawLineParts(line: string, e: NormalizedEvent, isEventLine: boolean): { parts: RawPart[]; prefixEnd: number | null } {
  if (!isEventLine) return { parts: line ? [{ text: line, kind: "text", paramIndex: null }] : [], prefixEnd: null };
  const prefixEnd = logPrefixEnd(line);
  const from = prefixEnd ?? 0;
  const ranges = highlightRanges(line, e, from);
  let name = prefixEnd === null ? null : eventNameRange(line, e.eventName, from);
  if (name && ranges.some((r) => r.start < name!.end && name!.start < r.end)) name = null;
  const marks: Array<{ start: number; end: number; kind: RawPartKind; paramIndex: number | null }> = [
    ...(prefixEnd !== null ? [{ start: 0, end: prefixEnd, kind: "prefix" as const, paramIndex: null }] : []),
    ...(name ? [{ ...name, kind: "name" as const, paramIndex: null }] : []),
    ...ranges.map((r) => ({ start: r.start, end: r.end, kind: "text" as const, paramIndex: r.paramIndex })),
  ].sort((a, b) => a.start - b.start);
  const parts: RawPart[] = [];
  let at = 0;
  for (const m of marks) {
    if (m.start > at) parts.push({ text: line.slice(at, m.start), kind: "text", paramIndex: null });
    parts.push({ text: line.slice(m.start, m.end), kind: m.kind, paramIndex: m.paramIndex });
    at = m.end;
  }
  if (at < line.length) parts.push({ text: line.slice(at), kind: "text", paramIndex: null });
  return { parts, prefixEnd };
}

/** "Copy raw lines": the lines exactly as logged, one per line, in log order (a record linked twice is copied once). */
export function rawLinesText(lines: readonly EvidenceLine[]): string {
  const byRecord = new Map<number, EvidenceLine>();
  for (const l of lines) if (!byRecord.has(l.rawRecordId)) byRecord.set(l.rawRecordId, l);
  return [...byRecord.values()]
    .sort((a, b) => a.rawRecordId - b.rawRecordId)
    .map((l) => l.rawText)
    .join("\n");
}

/** The event as stored, for "Copy event JSON" and the JSON view. */
export const eventJson = (e: NormalizedEvent) => JSON.stringify(e, null, 2);

export function confidenceTone(c: NormalizedEvent["capture"]["confidence"]): "ok" | "warn" | "error" {
  return c === "high" ? "ok" : c === "medium" ? "warn" : "error";
}

export const ATTRIBUTION_NOTES: Record<NormalizedEvent["capture"]["attribution"], string> = {
  service_context: "Attributed to the app from nearby service log lines (gmp_app_id / package context).",
  batch_app_id: "Attributed from the app id printed in the upload batch dump.",
  unknown: "The log did not say which app logged this event.",
  launch_pid: "iOS: logged by the process the agent launched with devicectl (pid from devicectl's own output).",
  pid_process_list: "iOS: the pid was resolved with devicectl (pid → executable → app container → bundle ID). Never by process name.",
  ambiguous:
    "iOS: the pid could not be resolved to an app (devicectl unavailable, or the process had exited). Another app with the same executable name could have logged it.",
};

/** One line of the Inspector's iOS section: plain text only. */
export interface IosFact {
  label: string;
  value: string;
  tone?: "warn" | "info";
  note?: string;
}

/**
 * What the iOS record says about where and how the event was logged, for the
 * Inspector. Empty for Android events.
 */
export function iosFacts(e: NormalizedEvent): IosFact[] {
  const x = e.capture.ios;
  if (e.platform !== "ios" || !x) return [];
  const out: IosFact[] = [
    { label: "Process", value: `${x.processName}${x.library ? `(${x.library})` : ""}[${x.pid}]`, note: "As the syslog header printed it. The process name does not identify the app: two apps can share it." },
    { label: "Attributed to", value: x.resolvedBundleId ?? "not resolved", tone: x.resolvedBundleId ? undefined : "warn", note: ATTRIBUTION_NOTES[e.capture.attribution] },
  ];
  if (x.executable) out.push({ label: "Executable", value: x.executable });
  out.push({ label: "Firebase SDK", value: `${x.sdkVersion} · level ${x.level}` });
  out.push(
    x.debugMarked
      ? { label: "Debug mode", value: "marked debug + real-time (I-ACS023073)", tone: "warn", note: "Sent to the app's production GA4 property as a debug_mode event." }
      : { label: "Debug mode", value: "no debug mark seen for this event", note: "iOS logs events only in debug mode, so the mark is normally present; its record may have been cut by a reconnect." },
  );
  const inf = e.timestamps.deviceTimeInferred;
  if (inf) {
    const off = inf.utcOffsetMinutes;
    const zone = `UTC${off < 0 ? "-" : "+"}${String(Math.floor(Math.abs(off) / 60)).padStart(2, "0")}:${String(Math.abs(off) % 60).padStart(2, "0")}`;
    const parts = [inf.year && "year", inf.zone && "zone"].filter(Boolean).join(" and ");
    out.push({
      label: "Device time",
      value: `${parts || "nothing"} inferred (${zone}, from the ${inf.source === "device_clock" ? "iPhone's clock" : "Mac's clock: the iPhone's could not be read"})`,
      tone: "info",
      note: "The syslog header prints neither the year nor the time zone. The raw text is kept exactly as logged.",
    });
  }
  return out;
}

/**
 * Milestone 10: what the Inspector marks for the list's search: the parameters
 * the shared matcher (`matchingParams`) finds, by index, with their names for
 * the note. Empty when the query is empty or matches no parameter (the event
 * may still match by name, warning or finding).
 */
export interface SearchMarks {
  params: ReadonlySet<number>;
  names: string[];
}

export function searchMarks(e: NormalizedEvent, query: string): SearchMarks {
  const idx = matchingParams(e, query);
  return { params: new Set(idx), names: idx.map((i) => e.parameters[i].name) };
}
