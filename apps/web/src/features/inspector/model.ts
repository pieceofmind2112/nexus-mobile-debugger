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
import type { EvidenceLine, JsonValue, NormalizedEvent, Parameter } from "@ga4md/event-engine/protocol";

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
};
export const roleLabel = (role: string) => ROLE_LABELS[role] ?? role;

export const ROLE_NOTES: Record<string, string> = {
  context: "A nearby line used to attribute the event to the app (e.g. the gmp_app_id it was logged under).",
  event: "The line the event and its parameters were read from.",
  typed_source: "A line of the upload batch dump that supplied parameter types.",
};

/** Evidence lines grouped for display: the event line(s) first, then context, then typed upload, each in log order. */
export function orderedEvidence(lines: readonly EvidenceLine[]): EvidenceLine[] {
  const rank = (r: string) => (r === "event" ? 0 : r === "context" ? 1 : r === "typed_source" ? 2 : 3);
  return [...lines].sort((a, b) => rank(a.role) - rank(b.role) || a.rawRecordId - b.rawRecordId);
}

export type RawCheck = "found" | "not_found" | "not_checked";

/**
 * Raw vs normalized: is `name(_short)=rawValue` present verbatim in the event
 * line? A text search only, it parses nothing. Upload-batch events are not
 * checked (their dump prints parameters in another layout).
 */
export function rawChecks(e: NormalizedEvent, evidence: readonly EvidenceLine[]): RawCheck[] {
  const lines = evidence.filter((l) => l.role === "event").map((l) => l.rawText);
  if (e.capture.recordKind !== "logging_event_line" || lines.length === 0) return e.parameters.map(() => "not_checked");
  return e.parameters.map((p) => {
    const key = p.shortName ? `${p.name}(${p.shortName})` : p.name;
    return lines.some((l) => l.includes(`${key}=${p.rawValue}`)) ? "found" : "not_found";
  });
}

/** Where the parameters sit in an event line, for highlighting: [start, end) ranges of `key=value`. */
export function highlightRanges(line: string, e: NormalizedEvent): Array<{ start: number; end: number; paramIndex: number }> {
  const out: Array<{ start: number; end: number; paramIndex: number }> = [];
  e.parameters.forEach((p, paramIndex) => {
    const needle = `${p.shortName ? `${p.name}(${p.shortName})` : p.name}=${p.rawValue}`;
    const start = line.indexOf(needle);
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

/** The event as stored, for "Copy event JSON" and the JSON view. */
export const eventJson = (e: NormalizedEvent) => JSON.stringify(e, null, 2);

export function confidenceTone(c: NormalizedEvent["capture"]["confidence"]): "ok" | "warn" | "error" {
  return c === "high" ? "ok" : c === "medium" ? "warn" : "error";
}

export const ATTRIBUTION_NOTES: Record<NormalizedEvent["capture"]["attribution"], string> = {
  service_context: "Attributed to the app from nearby service log lines (gmp_app_id / package context).",
  batch_app_id: "Attributed from the app id printed in the upload batch dump.",
  unknown: "The log did not say which app logged this event.",
};
