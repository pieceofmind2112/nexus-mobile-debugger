/**
 * Event Inspector view models. Real events from the redacted Galaxy S21
 * fixture, plus clearly labelled SYNTHETIC model-level data for nested values
 * (no real capture has contained nested `items` yet).
 */
import { describe, expect, test } from "vitest";
import { NormalizedEventSchema, type JsonValue } from "@nexus-mobile/event-engine/protocol";
import {
  containerPaths,
  eventJson,
  flattenTree,
  highlightRanges,
  itemsView,
  orderedEvidence,
  paramRows,
  rawChecks,
  roleLabel,
  segments,
} from "../src/features/inspector/model.ts";
import { realEvents, realEvidence, syntheticPurchase, typedVersion } from "./helpers.ts";

const events = realEvents();

describe("parameter table (real events)", () => {
  test("shows the exact logged text, keeps unknown types unknown, invents no typed value", () => {
    for (const e of events) {
      const rows = paramRows(e);
      expect(rows.map((r) => r.rawValue)).toEqual(e.parameters.map((p) => p.rawValue));
      for (const r of rows) {
        expect(r.type).toBe("unknown");
        expect(r.typedValueJson).toBeNull();
        expect(r.differsFromRaw).toBe(false);
      }
    }
  });

  test("a typed upgrade shows its type; a typed value equal to the text is not flagged as different", () => {
    const e = typedVersion(events.find((x) => x.parameters.length > 0)!);
    const rows = paramRows(e);
    expect(rows.every((r) => r.type === "string" && r.typeSource === "upload_batch" && !r.differsFromRaw)).toBe(true);
  });

  test("duplicate parameter names are kept and marked", () => {
    const e = events.find((x) => x.parameters.length >= 2)!;
    const dup = { ...e, parameters: [...e.parameters, { ...e.parameters[0], rawValue: "second" }] };
    const rows = paramRows(dup);
    expect(rows).toHaveLength(e.parameters.length + 1);
    expect(rows[0].duplicateName).toBe(true);
    expect(rows.at(-1)!.duplicateName).toBe(true);
    expect(rows.at(-1)!.rawValue).toBe("second");
  });
});

describe("raw vs normalized (real events and their real log lines)", () => {
  test("every parameter of every real event is found verbatim in its event line", () => {
    for (const e of events) {
      const checks = rawChecks(e, realEvidence(e));
      expect(checks.every((c) => c === "found"), `${e.eventName}: ${JSON.stringify(checks)}`).toBe(true);
    }
  });

  test("a parameter whose value is not in the line is reported, not hidden", () => {
    const e = events.find((x) => x.parameters.length > 0)!;
    const changed = { ...e, parameters: e.parameters.map((p, i) => (i === 0 ? { ...p, rawValue: `${p.rawValue}-changed` } : p)) };
    expect(rawChecks(changed, realEvidence(e))[0]).toBe("not_found");
  });

  test("highlight segments rebuild the event line exactly and cover each parameter", () => {
    for (const e of events) {
      const line = realEvidence(e).find((l) => l.role === "event")!.rawText;
      const segs = segments(line, highlightRanges(line, e));
      expect(segs.map((s) => s.text).join("")).toBe(line);
      expect(new Set(segs.flatMap((s) => (s.paramIndex === null ? [] : [s.paramIndex]))).size).toBe(e.parameters.length);
    }
  });

  test("upload-batch events are not text-matched", () => {
    const e = { ...events[0], capture: { ...events[0].capture, recordKind: "upload_batch" as const } };
    expect(rawChecks(e, realEvidence(events[0])).every((c) => c === "not_checked")).toBe(true);
  });

  test("evidence is ordered event line first, then context; roles have readable labels", () => {
    const e = events.find((x) => x.capture.rawRecordIds.length > 1)!;
    const ordered = orderedEvidence(realEvidence(e));
    expect(ordered[0].role).toBe("event");
    expect(ordered.slice(1).every((l) => l.role === "context")).toBe(true);
    expect([roleLabel("event"), roleLabel("context"), roleLabel("typed_source"), roleLabel("new_role")]).toEqual(["event line", "context", "typed upload", "new_role"]);
  });

  test("event JSON is the stored event, unchanged", () => {
    expect(NormalizedEventSchema.parse(JSON.parse(eventJson(events[3])))).toEqual(events[3]);
  });
});

describe("JSON tree (SYNTHETIC nested data)", () => {
  const value: JsonValue = { a: 1, "odd key": [true, null, { s: "", n: "null" }], empty: [] };

  test("collapsed root shows one row; expanding opens one level", () => {
    expect(flattenTree(value, new Set())).toEqual([{ path: "$", depth: 0, label: null, kind: "object", expandable: true, expanded: false, text: "{3}" }]);
    const rows = flattenTree(value, new Set(["$"]));
    expect(rows.map((r) => [r.path, r.text])).toEqual([
      ["$", "{3}"],
      ["$.a", "1"],
      ['$["odd key"]', "[3]"],
      ["$.empty", "[0]"],
    ]);
    expect(rows.find((r) => r.path === "$.empty")!.expandable).toBe(false);
  });

  test("expanding everything keeps scalars distinguishable (\"\" vs \"null\" vs null)", () => {
    const rows = flattenTree(value, new Set(containerPaths(value)));
    const text = Object.fromEntries(rows.map((r) => [r.path, `${r.kind}:${r.text}`]));
    expect(text['$["odd key"][1]']).toBe("null:null");
    expect(text['$["odd key"][2].s']).toBe('string:""');
    expect(text['$["odd key"][2].n']).toBe('string:"null"');
    expect(rows.every((r) => !r.expandable || r.expanded)).toBe(true);
  });

  test("expandAllTo opens containers down to a depth; maxRows bounds huge values", () => {
    expect(flattenTree(value, new Set(), { expandAllTo: 1 }).map((r) => r.path)).toEqual(["$", "$.a", '$["odd key"]', "$.empty"]);
    const big: JsonValue = Array.from({ length: 50_000 }, (_, i) => i);
    expect(flattenTree(big, new Set(["$"]), { maxRows: 100 })).toHaveLength(100);
  });
});

describe("ecommerce items (SYNTHETIC model-level data)", () => {
  test("renders a typed array of objects, GA4 fields first, missing fields as gaps", () => {
    const v = itemsView(syntheticPurchase(events[0]))!;
    expect(v.paramIndex).toBe(3);
    expect(v.columns).toEqual(["item_id", "item_name", "price", "quantity", "coupon", "odd key"]);
    expect(v.rows[0].map((c) => c?.text ?? null)).toEqual(["SKU-100", "Product A", "129.99", "1", null, '{"nested":[true,null]}']);
    expect(v.rows[1].map((c) => c?.text ?? null)).toEqual(["SKU-200", null, null, null, "", null]);
  });

  test("never appears for untyped or non-structured items", () => {
    const p = syntheticPurchase(events[0]);
    const withItems = (items: (typeof p.parameters)[number]) => ({ ...p, parameters: [...p.parameters.slice(0, 3), items] });
    // The bracketed log text the parser keeps raw: type unknown, no value.
    expect(itemsView(withItems({ name: "items", rawValue: "[Bundle[{item_id=SKU-1}]]", type: "unknown", typeSource: "log_text" }))).toBeNull();
    expect(itemsView(withItems({ name: "items", rawValue: "x", type: "string", value: "x", typeSource: "upload_batch" }))).toBeNull();
    expect(itemsView(withItems({ name: "items", rawValue: "[1]", type: "array", value: [1], typeSource: "upload_batch" }))).toBeNull();
    expect(itemsView(events[0])).toBeNull();
  });

  test("the nested value is valid canonical model data and its row points to the tree", () => {
    const e = NormalizedEventSchema.parse(syntheticPurchase(events[0]));
    const items = paramRows(e)[3];
    expect(items).toMatchObject({ nested: true, type: "array", rawValue: "[SYNTHETIC]" });
    expect(paramRows(e)[1]).toMatchObject({ rawValue: "129.990", typedValueJson: "129.99", differsFromRaw: true });
  });
});
