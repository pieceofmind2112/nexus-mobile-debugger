/**
 * The multi-line protobuf-text `batch { … } // End-of-batch` dump the
 * measurement service prints at upload time. Unlike the real-time
 * `Logging event:` line it carries typed values.
 */
import { splitLoggedName, type ParsedParam } from "./bundle.ts";

export interface ProtoNode {
  name: string;
  fields: Array<[string, string]>;
  children: ProtoNode[];
  /** Raw record id of the line that opened this node. */
  id: number;
  /** Raw record ids of every line of this node, its children included. */
  ids: number[];
  fieldIds: Map<string, number>;
}

/** Raw record id of the line that printed field `k` of `n`. */
export const protoFieldId = (n: ProtoNode, k: string) => n.fieldIds.get(k);

/** `lines` are the message parts of the dump, from `batch {` to `} // End-of-batch`. */
export function parseBatchBlock(lines: Array<{ id: number; message: string }>): ProtoNode {
  const root: ProtoNode = { name: "batch", fields: [], fieldIds: new Map(), children: [], id: lines[0].id, ids: [lines[0].id] };
  const stack: ProtoNode[] = [root];
  for (const rec of lines.slice(1)) {
    const text = rec.message.trim();
    for (const n of stack) n.ids.push(rec.id);
    if (text.startsWith("}")) {
      stack.pop();
      continue;
    }
    const open = /^(\w+) \{$/.exec(text);
    if (open) {
      const node: ProtoNode = { name: open[1], fields: [], fieldIds: new Map(), children: [], id: rec.id, ids: [rec.id] };
      stack[stack.length - 1]?.children.push(node);
      stack.push(node);
      continue;
    }
    const f = /^(\w+): ?(.*)$/.exec(text);
    const top = stack[stack.length - 1];
    if (f && top) {
      top.fields.push([f[1], f[2]]);
      top.fieldIds.set(f[1], rec.id);
    }
  }
  return root;
}

export const protoField = (n: ProtoNode, k: string) => n.fields.find(([f]) => f === k)?.[1];

export function typedParam(p: ProtoNode): ParsedParam {
  const { name, shortName } = splitLoggedName(protoField(p, "name") ?? "");
  // Nested structure (e.g. ecommerce items) has never been captured: keep it raw.
  if (p.children.length > 0) return { name, shortName, raw: JSON.stringify(p.children.map((c) => c.name)), type: "unknown" };
  // The Firebase dump prints an empty string_value next to int_value, so the
  // numeric fields win when present.
  const i = protoField(p, "int_value");
  if (i !== undefined) return { name, shortName, raw: i, type: "integer", value: Number.isSafeInteger(Number(i)) ? Number(i) : i };
  const d = protoField(p, "double_value");
  if (d !== undefined) return { name, shortName, raw: d, type: "number", value: Number(d) };
  const s = protoField(p, "string_value");
  if (s !== undefined) return { name, shortName, raw: s, type: "string", value: s };
  return { name, shortName, raw: JSON.stringify(p.fields), type: "unknown" };
}
