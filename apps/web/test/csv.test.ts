/** CSV export: quoting, commas, quotes, newlines, nested values, events without parameters. */
import { describe, expect, test } from "vitest";
import type { NormalizedEvent } from "@nexus-mobile/event-engine/protocol";
import { CSV_COLUMNS, eventsToCsv } from "../src/features/export/csv.ts";
import { realEvents, syntheticPurchase } from "./helpers.ts";

/** A strict RFC 4180 reader, so the tests check what a spreadsheet would read back. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '"') throw new Error(`unquoted field at ${i}`);
    let v = "";
    i++;
    for (;;) {
      if (text[i] === '"' && text[i + 1] === '"') {
        v += '"';
        i += 2;
      } else if (text[i] === '"') {
        i++;
        break;
      } else if (i >= text.length) throw new Error("unterminated field");
      else v += text[i++];
    }
    row.push(v);
    if (text[i] === ",") i++;
    else if (text.startsWith("\r\n", i)) {
      rows.push(row);
      row = [];
      i += 2;
    } else throw new Error(`unexpected ${JSON.stringify(text[i])} at ${i}`);
  }
  return rows;
}

const read = (events: NormalizedEvent[]) => {
  const csv = eventsToCsv(events);
  expect(csv.startsWith("﻿")).toBe(true);
  const [header, ...rows] = parseCsv(csv.slice(1));
  expect(header).toEqual([...CSV_COLUMNS]);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
};

const events = realEvents();

describe("CSV", () => {
  test("one row per (event, parameter) for real events; raw values exact; types stay unknown", () => {
    const rows = read(events);
    expect(rows).toHaveLength(events.reduce((n, e) => n + Math.max(1, e.parameters.length), 0));
    type Row = { e: NormalizedEvent; p: NormalizedEvent["parameters"][number] | null };
    const flat = events.flatMap<Row>((e) => (e.parameters.length === 0 ? [{ e, p: null }] : e.parameters.map((p) => ({ e, p }))));
    flat.forEach(({ e, p }, i) => {
      expect(rows[i].event_id).toBe(e.id);
      expect(rows[i].event_name).toBe(e.eventName);
      expect(rows[i].device_time_text).toBe(e.timestamps.deviceText);
      expect(rows[i].raw_value).toBe(p ? p.rawValue : "");
      expect(rows[i].type).toBe(p ? "unknown" : "");
      expect(rows[i].value_json).toBe("");
    });
  });

  test("commas, quotes, CR/LF, leading formula characters and Unicode survive unchanged", () => {
    const tricky = ['a,b', 'say "hi"', "line1\nline2", "cr\r\nlf", "=SUM(A1:A2)", "+1", "-1", "@x", "café ☕ 日本", ""];
    const base = events.find((e) => e.parameters.length > 0)!;
    const e: NormalizedEvent = { ...base, parameters: tricky.map((v, i) => ({ name: `p${i}`, rawValue: v, type: "unknown", typeSource: "log_text" })) };
    expect(read([e]).map((r) => r.raw_value)).toEqual(tricky);
  });

  test("nested values are one JSON cell; the logged text stays in raw_value (SYNTHETIC data)", () => {
    const rows = read([syntheticPurchase(events[0])]);
    const items = rows.find((r) => r.param_name === "items")!;
    expect(items.raw_value).toBe("[SYNTHETIC]");
    expect(items.type).toBe("array");
    expect(JSON.parse(items.value_json)).toEqual(syntheticPurchase(events[0]).parameters[3].value);
    expect(rows.find((r) => r.param_name === "value")).toMatchObject({ raw_value: "129.990", value_json: "129.99", type: "number" });
    expect(rows).toHaveLength(4);
  });

  test("an event without parameters gets one row; warnings are a JSON list", () => {
    const e: NormalizedEvent = { ...events[0], parameters: [], warnings: ['value of "x" contains ", "'] };
    const [row] = read([e]);
    expect(row).toMatchObject({ param_index: "", param_name: "", raw_value: "" });
    expect(JSON.parse(row.warnings_json)).toEqual(e.warnings);
  });

  test("empty list: header only; BOM can be turned off", () => {
    expect(read([])).toEqual([]);
    expect(eventsToCsv([], { bom: false }).startsWith('"session_id"')).toBe(true);
  });
});
