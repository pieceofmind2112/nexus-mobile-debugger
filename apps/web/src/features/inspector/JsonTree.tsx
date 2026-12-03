/** Expandable JSON tree. Every key and value renders as text. */
import { useMemo, useState } from "react";
import type { JsonValue } from "@ga4md/event-engine/protocol";
import { containerPaths, flattenTree, type TreeKind } from "./model.ts";

const KIND_CLASS: Record<TreeKind, string> = {
  string: "text-emerald-300",
  number: "text-sky-300",
  boolean: "text-violet-300",
  null: "text-neutral-500",
  object: "text-neutral-500",
  array: "text-neutral-500",
};

export function JsonTree({ value, rootLabel, initialDepth = 1, rootPath = "$" }: { value: JsonValue; rootLabel?: string; initialDepth?: number; rootPath?: string }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(flattenTree(value, new Set(), { rootPath, expandAllTo: initialDepth }).filter((r) => r.expanded).map((r) => r.path)));
  const rows = useMemo(() => flattenTree(value, expanded, { rootPath }), [value, expanded, rootPath]);
  const toggle = (path: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  return (
    <div className="font-mono text-[12px]">
      <div className="mb-1 flex gap-2 text-[11px]">
        <button type="button" className="text-neutral-500 hover:text-neutral-200" onClick={() => setExpanded(new Set(containerPaths(value, rootPath)))}>
          expand all
        </button>
        <button type="button" className="text-neutral-500 hover:text-neutral-200" onClick={() => setExpanded(new Set())}>
          collapse all
        </button>
      </div>
      <ul role="tree" aria-label={rootLabel ?? "JSON"}>
        {rows.map((r) => (
          <li
            key={r.path}
            role="treeitem"
            aria-expanded={r.expandable ? r.expanded : undefined}
            aria-level={r.depth + 1}
            title={r.path}
            style={{ paddingLeft: r.depth * 14 }}
            className="flex items-start gap-1 leading-5"
          >
            {r.expandable ? (
              <button type="button" onClick={() => toggle(r.path)} className="w-3 shrink-0 text-neutral-500 hover:text-neutral-200" aria-label={r.expanded ? "Collapse" : "Expand"}>
                {r.expanded ? "▾" : "▸"}
              </button>
            ) : (
              <span className="w-3 shrink-0" />
            )}
            <span className="shrink-0 text-neutral-400">{r.label ?? rootLabel ?? ""}</span>
            {(r.label !== null || rootLabel) && <span className="text-neutral-600">:</span>}
            <span className={`break-all whitespace-pre-wrap ${KIND_CLASS[r.kind]}`}>{r.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
