/**
 * The JSON view's compact parameters: one `"name": value` line per parameter,
 * a reading aid next to the stored JSON (which Copy JSON still copies). Only a
 * confirmed type is written as JSON; logged text is unquoted ("type unknown").
 */
import { describe, expect, test } from "vitest";
import type { NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { annotateCompactJson, compactEventJson, compactParamParts, compactValue, foldRanges, loggedText, typeConfirmed, visibleRows } from "../src/features/inspector/codeview.ts";
import { eventJson } from "../src/features/inspector/model.ts";
import { realEvents, syntheticPurchase } from "./helpers.ts";

const android = realEvents();
const r = (status: QaResult["status"], target: QaResult["target"], check: QaResult["check"] = "required"): QaResult =>
  ({ id: `${status}-${JSON.stringify(target)}-${check}`, eventId: "e", eventName: "x", check, status, heuristic: false, rulePath: "p", ruleLabel: "rule", target, message: `${status} msg` }) as QaResult;

describe("compact parameters", () => {
  const e = android.find((x) => x.parameters.length >= 4)!;
  const json = compactEventJson(e);

  test("all types confirmed (typed source): valid JSON, the stored event with parameters as a name → value object", () => {
    const typed = syntheticPurchase(e);
    const parsed = JSON.parse(compactEventJson(typed)) as Record<string, unknown>;
    const stored = JSON.parse(eventJson(typed)) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(Object.keys(stored));
    expect(parsed.parameters).toEqual(Object.fromEntries(typed.parameters.map((p) => [p.name, p.value])));
    expect({ ...parsed, parameters: null }).toEqual({ ...stored, parameters: null });
    const value = typed.parameters.find((p) => p.name === "value")!;
    expect(compactValue(value)).toBe("129.99"); // a confirmed number: no quotes
    expect(compactValue(typed.parameters[0])).toBe('"USD"'); // a confirmed string: quoted
    // A real S21 batch: ga_screen_id int_value -7346279779794914684 is past Number.MAX_SAFE_INTEGER, so it is stored as its digits.
    const big = { name: "ga_screen_id", rawValue: "-7346279779794914684", type: "integer" as const, value: "-7346279779794914684", typeSource: "upload_batch" as const };
    expect(compactValue(big)).toBe("-7346279779794914684");
    const items = typed.parameters.find((p) => p.name === "items")!;
    expect(compactValue(items)).toBe(JSON.stringify(items.value)); // nested values stay on one line
  });

  test("type unknown (log text): the logged text, unquoted, so quotes only ever mean a confirmed string", () => {
    expect(e.parameters.every((p) => !typeConfirmed(p))).toBe(true);
    const lines = json.split("\n");
    const start = lines.indexOf('  "parameters": {');
    expect(lines.slice(start + 1, start + 1 + e.parameters.length)).toEqual(
      e.parameters.map((p, i) => `    ${JSON.stringify(p.name)}: ${p.rawValue}${i < e.parameters.length - 1 ? "," : ""}`),
    );
    expect(lines[start + 1 + e.parameters.length]).toMatch(/^ {2}},?$/);
    const p = { ...e.parameters[0], rawValue: '129 "x"' };
    expect(compactParamParts(p, false)).toEqual({ key: `    ${JSON.stringify(p.name)}: `, value: '129 "x"', comma: ",", confirmed: false });
    // A line break stays on one line as an escape; nothing else changes.
    expect(loggedText("a\nb\\c")).toBe("a\\nb\\c");
  });

  test("a repeated name keeps both lines; no parameters is an empty object", () => {
    const dup: NormalizedEvent = { ...e, parameters: [e.parameters[0], { ...e.parameters[0], rawValue: "other" }] };
    const lines = compactEventJson(dup).split("\n");
    expect(lines.filter((l) => l.startsWith(`    ${JSON.stringify(e.parameters[0].name)}: `))).toHaveLength(2);
    const none = compactEventJson({ ...e, parameters: [] });
    expect(none).toContain('  "parameters": {},');
  });

  test("annotation: each parameter line carries its index and findings; missing rows go after the last parameter", () => {
    const results = [r("fail", { kind: "parameter", name: e.parameters[2].name, index: 2 }), r("fail", { kind: "parameter", name: "currency", index: null })];
    const a = annotateCompactJson(json, results);
    expect(a.lines.map((l) => l.text).join("\n")).toBe(json);
    expect(a.lines.filter((l) => l.paramIndex !== null).map((l) => l.paramIndex)).toEqual(e.parameters.map((_, i) => i));
    const marked = a.lines.filter((l) => l.findings.length > 0);
    expect(marked.map((l) => l.paramIndex)).toEqual([2]);
    expect(a.missing).toHaveLength(1);
    const last = a.lines.find((l) => l.paramIndex === e.parameters.length - 1)!;
    expect(a.missingAfter).toBe(last.no);
  });

  test("folding: only the device, app, timestamps and capture objects; parameters are single lines", () => {
    const a = annotateCompactJson(json, []);
    const ranges = foldRanges(a.lines);
    expect(ranges.map((x) => x.label)).toEqual(["device", "app", "timestamps", "capture"]);
    expect(visibleRows(a.lines, ranges, new Set()).map((x) => x.line.text).join("\n")).toBe(json);
  });

  test("Copy JSON is unaffected: eventJson(e) is still the stored event", () => {
    expect(JSON.parse(eventJson(e)).parameters).toEqual(e.parameters);
  });
});
