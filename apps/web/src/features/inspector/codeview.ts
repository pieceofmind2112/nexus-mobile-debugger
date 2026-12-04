/**
 * The Payload tab's code view (Milestone 7): the stored event JSON (exactly what
 * Copy JSON copies) split into numbered lines, with QA markers attached only
 * where an existing finding names a parameter. Nothing here infers a type or
 * changes a value; the text is the stored JSON.
 */
import type { QaResult } from "@nexus-mobile/event-engine/protocol";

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
