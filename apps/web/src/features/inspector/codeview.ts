/**
 * The Payload tab's code view (Milestone 7): the stored event JSON (exactly what
 * Copy JSON copies) split into numbered lines, with QA markers attached only
 * where an existing finding names a parameter. Nothing here infers a type or
 * changes a value; the text is the stored JSON.
 */
import type { NormalizedEvent, Parameter, QaResult } from "@nexus-mobile/event-engine/protocol";

export interface CodeLine {
  /** 1-based line number. */
  no: number;
  text: string;
  /** The parameter whose `"name"` line this is, if any. */
  paramIndex: number | null;
  /** Findings (fail / warning) about that parameter, failures first. */
  findings: QaResult[];
}

export interface AnnotatedJson {
  lines: CodeLine[];
  /** `required` failures for a parameter the event does not have: shown as dashed rows, never inserted into the JSON. */
  missing: QaResult[];
  /** Line (1-based) after which the missing rows are drawn: the end of the parameters array. */
  missingAfter: number | null;
}

const RANK = { fail: 0, warning: 1 } as const;
const isFinding = (r: QaResult): r is QaResult & { status: "fail" | "warning" } => r.status === "fail" || r.status === "warning";

/** Results about parameter `index`: its own checks and paths inside it (`items[0].price`). */
function aboutParam(results: readonly QaResult[], index: number): QaResult[] {
  return results
    .filter(isFinding)
    .filter((r) => (r.target.kind === "parameter" && r.target.index === index) || (r.target.kind === "item" && r.target.index === index))
    .sort((a, b) => RANK[a.status as "fail" | "warning"] - RANK[b.status as "fail" | "warning"]);
}

export function missingParameters(results: readonly QaResult[]): QaResult[] {
  return results.filter((r) => r.status === "fail" && r.check === "required" && r.target.kind === "parameter" && r.target.index === null);
}

// --- compact parameters (name: value) --------------------------------------
//
// A reading aid: the event with `parameters` shown as one line per parameter,
// `"name": value`. It is not the stored JSON (Copy JSON still copies
// eventJson(e)); the Full setting shows the stored JSON exactly.
//
// Only a confirmed type is written as JSON: a value a typed source gave
// (`"129"` is a string, `129` an integer). A value known only from the log
// text has no confirmed type, so it is written as the logged text, unquoted,
// and the view tags it "type unknown". Quotes therefore always mean a
// confirmed string.

const SENTINEL = "\u0000parameters";

/** The parameter's type is confirmed: a typed source gave its value. */
export const typeConfirmed = (p: Parameter): boolean => p.value !== undefined;

/** The logged text on one line: control characters (a line break, a tab) are shown as JSON escapes; nothing else changes. */
export function loggedText(raw: string): string {
  // oxlint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f]/g, (c) => JSON.stringify(c).slice(1, -1));
}

/**
 * The value shown for a parameter: the typed value as JSON (nested values on
 * one line), else the logged text unquoted. An integer too large for a
 * JavaScript number is stored as its digits in a string (batch.ts): it is shown
 * unquoted, as the integer it is.
 */
export function compactValue(p: Parameter): string {
  if (!typeConfirmed(p)) return loggedText(p.rawValue);
  if ((p.type === "integer" || p.type === "number") && typeof p.value === "string") return p.value;
  return JSON.stringify(p.value);
}

/** One compact parameter line, in parts: `key` is `    "name": `. */
export function compactParamParts(p: Parameter, last: boolean): { key: string; value: string; comma: string; confirmed: boolean } {
  return { key: `    ${JSON.stringify(p.name)}: `, value: compactValue(p), comma: last ? "" : ",", confirmed: typeConfirmed(p) };
}

/** The event as `JSON.stringify(e, null, 2)` but with parameters as `"name": value` lines (in logged order; a repeated name keeps every line). */
export function compactEventJson(e: NormalizedEvent): string {
  const base = JSON.stringify({ ...e, parameters: SENTINEL }, null, 2);
  const marker = `  "parameters": ${JSON.stringify(SENTINEL)}`;
  const at = base.indexOf(marker);
  if (at < 0) return JSON.stringify(e, null, 2);
  const after = base.slice(at + marker.length);
  const comma = after.startsWith(",") ? "," : "";
  const n = e.parameters.length;
  const lines = e.parameters.map((p, i) => {
    const x = compactParamParts(p, i === n - 1);
    return x.key + x.value + x.comma;
  });
  const body = n === 0 ? `  "parameters": {}${comma}` : ['  "parameters": {', ...lines, `  }${comma}`].join("\n");
  return base.slice(0, at) + body + after.slice(comma.length);
}

/** Like annotateEventJson, for compactEventJson's text: each parameter is the one line `    "name": value`. */
export function annotateCompactJson(json: string, results: readonly QaResult[]): AnnotatedJson {
  const texts = json.split("\n");
  const lines: CodeLine[] = texts.map((text, i) => ({ no: i + 1, text, paramIndex: null, findings: [] }));
  const start = texts.findIndex((t) => t === '  "parameters": {' || t === '  "parameters": {},' || t === '  "parameters": {}');
  let missingAfter: number | null = start >= 0 ? start + 1 : null;
  if (start >= 0 && texts[start].endsWith("{")) {
    let k = -1;
    for (let i = start + 1; i < texts.length; i++) {
      if (texts[i].startsWith("  }")) {
        missingAfter = i;
        break;
      }
      k++;
      lines[i].paramIndex = k;
      lines[i].findings = aboutParam(results, k);
    }
  }
  const missing = missingParameters(results);
  return { lines, missing, missingAfter: missing.length > 0 ? missingAfter : null };
}

/** `json` is `JSON.stringify(event, null, 2)`: parameters at indent 2, their objects at 4, fields at 6. */
export function annotateEventJson(json: string, results: readonly QaResult[]): AnnotatedJson {
  const texts = json.split("\n");
  const lines: CodeLine[] = texts.map((text, i) => ({ no: i + 1, text, paramIndex: null, findings: [] }));
  const start = texts.findIndex((t) => t === '  "parameters": [' || t === '  "parameters": [],');
  let missingAfter: number | null = start >= 0 ? start + 1 : null;
  if (start >= 0 && texts[start].endsWith("[")) {
    let k = -1;
    let anchored = true;
    for (let i = start + 1; i < texts.length; i++) {
      const t = texts[i];
      if (t.startsWith("  ]")) {
        missingAfter = i; // the line before the closing bracket (0-based i is the bracket; 1-based i is the last entry's line)
        break;
      }
      if (t === "    {") {
        k++;
        anchored = false;
      } else if (!anchored && t.startsWith('      "name": ')) {
        anchored = true;
        lines[i].paramIndex = k;
        lines[i].findings = aboutParam(results, k);
      }
    }
  }
  const missing = missingParameters(results);
  return { lines, missing, missingAfter: missing.length > 0 ? missingAfter : null };
}

export type TokenKind = "key" | "str" | "num" | "lit" | "punct";

/** Colours one line of pretty-printed JSON. Every character of the input is kept, in order. */
export function tokenizeJsonLine(line: string): Array<{ kind: TokenKind; text: string }> {
  const out: Array<{ kind: TokenKind; text: string }> = [];
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
  let last = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > last) out.push({ kind: "punct", text: line.slice(last, m.index) });
    if (m[1] !== undefined) {
      if (m[2] !== undefined) {
        out.push({ kind: "key", text: m[1] });
        out.push({ kind: "punct", text: m[2] });
      } else out.push({ kind: "str", text: m[1] });
    } else if (m[3] !== undefined) out.push({ kind: "num", text: m[3] });
    else out.push({ kind: "lit", text: m[4] });
    last = re.lastIndex;
  }
  if (last < line.length) out.push({ kind: "punct", text: line.slice(last) });
  return out;
}

// --- wrap and fold (Milestone 14) ----------------------------------------------
//
// Presentation only: the lines are the stored JSON's lines, in order and
// unchanged. Folding hides lines from view; Copy JSON copies `eventJson(e)`,
// never what is shown.

/** Leading spaces of a line: wrapped continuation rows are indented to this (a hanging indent). */
export function lineIndent(text: string): number {
  return text.length - text.trimStart().length;
}

/** Objects of the event that can be folded besides each parameter (`capture` holds the source: attribution, record kind, parser). */
export const FOLDABLE_KEYS = ["device", "app", "timestamps", "capture"] as const;

export interface FoldRange {
  /** 1-based line of the opening brace (it stays visible when folded). */
  start: number;
  /** 1-based line of the closing brace (hidden when folded, shown in the summary). */
  end: number;
  /** The object's key, or the parameter's name. */
  label: string;
  /** The parameter, for parameter objects. */
  paramIndex: number | null;
}

/** Foldable ranges of `JSON.stringify(event, null, 2)`: the top-level `device`, `app`, `timestamps`, `capture` objects and each parameter object. */
export function foldRanges(lines: readonly Pick<CodeLine, "no" | "text">[]): FoldRange[] {
  const out: FoldRange[] = [];
  const keys: readonly string[] = FOLDABLE_KEYS;
  let inParams = false;
  let k = -1;
  let open: { start: number; index: number; label: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text;
    const top = /^ {2}"([^"\\]+)": \{$/.exec(t);
    if (top && keys.includes(top[1])) {
      const j = lines.findIndex((l, x) => x > i && (l.text === "  }" || l.text === "  },"));
      if (j > i) out.push({ start: lines[i].no, end: lines[j].no, label: top[1], paramIndex: null });
      continue;
    }
    if (t === '  "parameters": [') {
      inParams = true;
      continue;
    }
    if (!inParams) continue;
    if (t.startsWith("  ]")) {
      inParams = false;
      continue;
    }
    if (t === "    {") {
      k++;
      const nameLine = lines[i + 1]?.text ?? "";
      let label = `parameter ${k}`;
      const m = /^ {6}"name": ("(?:[^"\\]|\\.)*"),?$/.exec(nameLine);
      if (m) {
        try {
          label = JSON.parse(m[1]) as string;
        } catch {
          // keep the fallback label
        }
      }
      open = { start: lines[i].no, index: k, label };
    } else if (open && (t === "    }" || t === "    },")) {
      out.push({ start: open.start, end: lines[i].no, label: open.label, paramIndex: open.index });
      open = null;
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Lines that are never folded by default: a QA finding is attached to them, or their parameter matches the search. */
export function protectedLines(lines: readonly CodeLine[], searchHits: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  for (const l of lines) if (l.findings.length > 0 || (l.paramIndex !== null && searchHits.has(l.paramIndex))) out.add(l.no);
  return out;
}

/** A fold's key: stable for one event, and known from a parameter's index alone (`p3`) or an object's key (`device`). */
export const foldKey = (r: Pick<FoldRange, "paramIndex" | "label">) => (r.paramIndex !== null ? `p${r.paramIndex}` : r.label);
export const paramFoldKey = (index: number) => `p${index}`;

const covers = (r: FoldRange, lines: ReadonlySet<number>) => {
  for (const n of lines) if (n > r.start && n <= r.end) return true;
  return false;
};

/** The default fold state: nothing folded (the JSON is exact; folding only hides lines). */
export const defaultFolded = (): Set<string> => new Set();

/** "Fold all": every range, except those that would hide a protected line (finding or search match). */
export function foldAll(ranges: readonly FoldRange[], protect: ReadonlySet<number>): Set<string> {
  return new Set(ranges.filter((r) => !covers(r, protect)).map(foldKey));
}

export interface CodeRow {
  line: CodeLine;
  /** The range this line opens, if any (its gutter has the fold control). */
  range: FoldRange | null;
  /** This range is folded: its other lines are hidden and summarised on this row. */
  folded: boolean;
  /** Lines hidden by this fold (0 when open). */
  hidden: CodeLine[];
}

/** The rows on screen for a fold state. Every line appears exactly once, as a row or among a folded row's hidden lines. */
export function visibleRows(lines: readonly CodeLine[], ranges: readonly FoldRange[], folded: ReadonlySet<string>): CodeRow[] {
  const byStart = new Map(ranges.map((r) => [r.start, r]));
  const rows: CodeRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const range = byStart.get(line.no) ?? null;
    if (range && folded.has(foldKey(range))) {
      const hidden = lines.filter((l) => l.no > range.start && l.no <= range.end);
      rows.push({ line, range, folded: true, hidden });
      i += hidden.length;
    } else rows.push({ line, range, folded: false, hidden: [] });
  }
  return rows;
}
