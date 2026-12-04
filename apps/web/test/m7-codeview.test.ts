/** Milestone 7: the inspector's code view keeps the stored JSON verbatim and only marks parameters a QA finding names. */
import { describe, expect, test } from "vitest";
import type { QaResult } from "@nexus-mobile/event-engine/protocol";
import { annotateEventJson, tokenizeJsonLine } from "../src/features/inspector/codeview.ts";
import { eventJson } from "../src/features/inspector/model.ts";
import { realEvents } from "./helpers.ts";

const r = (status: QaResult["status"], target: QaResult["target"], check: QaResult["check"] = "required", message = `${status} msg`): QaResult =>
  ({ id: `${status}-${JSON.stringify(target)}-${check}`, eventId: "e", eventName: "x", check, status, heuristic: false, rulePath: "p", ruleLabel: "rule", target, message }) as QaResult;

describe("code view", () => {
  const e = realEvents().find((x) => x.parameters.length >= 3)!;
  const json = eventJson(e);

  test("the lines are exactly the stored JSON (what Copy JSON copies)", () => {
    const a = annotateEventJson(json, []);
    expect(a.lines.map((l) => l.text).join("\n")).toBe(json);
    expect(a.lines.every((l) => l.findings.length === 0)).toBe(true);
    expect(a.missing).toEqual([]);
    expect(a.missingAfter).toBeNull();
  });

  test("markers sit on the named parameter's line, from findings only (not passes or not-checkable)", () => {
    const p2 = e.parameters[2];
    const results = [
      r("warning", { kind: "parameter", name: p2.name, index: 2 }, "type", "w"),
      r("fail", { kind: "parameter", name: p2.name, index: 2 }, "text_format", "f"),
      r("pass", { kind: "parameter", name: e.parameters[0].name, index: 0 }),
      r("not_checkable", { kind: "parameter", name: e.parameters[1].name, index: 1 }),
      r("fail", { kind: "event" }, "event_name"),
    ];
    const a = annotateEventJson(json, results);
    const marked = a.lines.filter((l) => l.findings.length > 0);
    expect(marked).toHaveLength(1);
    expect(marked[0].paramIndex).toBe(2);
    expect(marked[0].text).toBe(`      "name": ${JSON.stringify(p2.name)},`);
    expect(marked[0].findings.map((f) => f.message)).toEqual(["f", "w"]);
    expect(a.lines.filter((l) => l.paramIndex !== null).map((l) => l.paramIndex)).toEqual(e.parameters.map((_, i) => i));
  });

  test("a required failure for a missing parameter becomes a dashed row after the parameters, not JSON", () => {
    const a = annotateEventJson(json, [r("fail", { kind: "parameter", name: "item_id", index: null }), r("warning", { kind: "parameter", name: "x", index: null }, "duplicate")]);
    expect(a.missing.map((m) => (m.target.kind === "parameter" ? m.target.name : ""))).toEqual(["item_id"]);
    expect(a.lines[a.missingAfter! - 1].text).toMatch(/^ {4}\}$/);
    expect(a.lines[a.missingAfter!].text).toBe("  ],");
  });

  test("tokenizer keeps every character and tells keys from string values", () => {
    for (const line of json.split("\n")) expect(tokenizeJsonLine(line).map((t) => t.text).join("")).toBe(line);
    expect(tokenizeJsonLine('    "rawValue": "a \\"b\\": c",').filter((t) => t.kind !== "punct")).toEqual([
      { kind: "key", text: '"rawValue"' },
      { kind: "str", text: '"a \\"b\\": c"' },
    ]);
    expect(tokenizeJsonLine('  "n": -1.5e3, "t": true, "z": null').filter((t) => t.kind === "num" || t.kind === "lit").map((t) => t.text)).toEqual(["-1.5e3", "true", "null"]);
  });
});
