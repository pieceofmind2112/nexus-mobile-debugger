/**
 * Milestone 11: the Inspector Table view's columns (features/inspector/table-layout.ts).
 * The Raw value column keeps at least 16 characters of the 12 px mono font at
 * every table width the UI can give it, down to the Timeline's 320 px
 * Inspector minimum.
 */
import { describe, expect, test } from "vitest";
import { defaultPayloadLayout } from "../src/features/inspector/payload-layout.ts";
import {
  CELL_PADDING_PX,
  INSPECTOR_PADDING_PX,
  PAYLOAD_GAP_PX,
  rawColumnPx,
  TABLE_BESIDE_RAW_MIN_INSPECTOR,
  TABLE_BORDER_PX,
  TABLE_FOUR_COLUMNS_MIN,
  TABLE_MIN_SUPPORTED,
  TABLE_THREE_COLUMNS_MIN,
  tableLayout,
  tableWidthIn,
  TYPE_COLUMN_PX,
} from "../src/features/inspector/table-layout.ts";

/** Width of one character of the UI mono font at 12 px, measured in Chrome (16 characters = 116 px). */
const CH_12PX = 116 / 16;
/** The same font at 11 px (the Stored type column). */
const CH_11PX = (CH_12PX * 11) / 12;
const SIXTEEN_CH = 16 * CH_12PX;

describe("Raw value column", () => {
  test("at least 16 characters wide for every table width from 286 to 2,000 px", () => {
    let narrowest = Infinity;
    for (let w = TABLE_MIN_SUPPORTED; w <= 2000; w += 0.5) {
      const content = rawColumnPx(w) - CELL_PADDING_PX;
      expect(content, `table ${w}px`).toBeGreaterThanOrEqual(SIXTEEN_CH);
      narrowest = Math.min(narrowest, content / CH_12PX);
    }
    // The tightest case is the narrowest table; keep a margin of a few characters there.
    expect(narrowest).toBeGreaterThanOrEqual(18);
  });

  test("never narrower than the Parameter column in the four-column layout", () => {
    for (let w = TABLE_FOUR_COLUMNS_MIN; w <= 2000; w += 10) {
      const l = tableLayout(w);
      expect(rawColumnPx(w)).toBeGreaterThanOrEqual((w * l.paramPct) / 100);
    }
  });

  test("the Timeline's minimum Inspector (320 px) gives the narrowest supported table", () => {
    expect(tableWidthIn(320)).toBe(TABLE_MIN_SUPPORTED);
  });
});

describe("tiers", () => {
  test("four columns from 520 px, three from 400 px, two below", () => {
    expect(tableLayout(2000).tier).toBe("four");
    expect(tableLayout(TABLE_FOUR_COLUMNS_MIN).tier).toBe("four");
    expect(tableLayout(TABLE_FOUR_COLUMNS_MIN - 0.5).tier).toBe("three");
    expect(tableLayout(TABLE_THREE_COLUMNS_MIN).tier).toBe("three");
    expect(tableLayout(TABLE_THREE_COLUMNS_MIN - 0.5).tier).toBe("two");
    expect(tableLayout(TABLE_MIN_SUPPORTED).tier).toBe("two");
  });

  test("three columns fold the QA finding under the raw value; two also move the type under the name", () => {
    expect(tableLayout(600)).toMatchObject({ typePx: TYPE_COLUMN_PX, qaPct: 24 });
    expect(tableLayout(450)).toMatchObject({ typePx: TYPE_COLUMN_PX, qaPct: null });
    expect(tableLayout(300)).toMatchObject({ typePx: null, qaPct: null });
  });

  test("the Stored type column fits the longest type name (11 px mono)", () => {
    for (const t of ["boolean", "integer", "unknown", "string", "double", "object", "array"]) {
      expect(t.length * CH_11PX + CELL_PADDING_PX).toBeLessThanOrEqual(TYPE_COLUMN_PX);
    }
  });
});

describe("Inspector widths measured in the M10 build, and what the table gets now", () => {
  // Inspector widths measured in Chrome before Milestone 11 (Live page and Timeline split).
  const cases: Array<[string, number]> = [
    ["900 px window (tabs)", 842],
    ["1024 px", 523],
    ["1280 px", 656],
    ["1439 px (Needs attention open or closed)", 739],
    ["1440 px (three columns)", 575],
    ["1920 px", 702],
    ["Timeline split, default side (440 px)", 440],
    ["Timeline split, minimum side (320 px)", 320],
  ];
  test.each(cases)("%s: Raw value ≥ 16 characters", (_name, inspector) => {
    const table = tableWidthIn(inspector);
    expect(rawColumnPx(table) - CELL_PADDING_PX).toBeGreaterThanOrEqual(SIXTEEN_CH);
  });

  test("raw lines and table go side by side only when each side gets four columns", () => {
    const side = tableWidthIn(TABLE_BESIDE_RAW_MIN_INSPECTOR);
    expect(side).toBe((TABLE_BESIDE_RAW_MIN_INSPECTOR - INSPECTOR_PADDING_PX - PAYLOAD_GAP_PX) / 2 - TABLE_BORDER_PX);
    expect(tableLayout(side).tier).toBe("four");
    // Just below, the table stacks under the raw lines and takes the full width.
    expect(tableWidthIn(TABLE_BESIDE_RAW_MIN_INSPECTOR - 1)).toBe(TABLE_BESIDE_RAW_MIN_INSPECTOR - 1 - INSPECTOR_PADDING_PX - TABLE_BORDER_PX);
  });

  // Milestone 14: the Table view's side-by-side default moved from a Tailwind container breakpoint to payload-layout.ts; same 68rem.
  test("the Table view's side-by-side default (payload-layout.ts) starts at the same 68rem (1088 px)", () => {
    expect(defaultPayloadLayout("table", TABLE_BESIDE_RAW_MIN_INSPECTOR - INSPECTOR_PADDING_PX)).toBe("side");
    expect(defaultPayloadLayout("table", TABLE_BESIDE_RAW_MIN_INSPECTOR - 1 - INSPECTOR_PADDING_PX)).toBe("stacked");
    expect(68 * 16).toBe(TABLE_BESIDE_RAW_MIN_INSPECTOR);
  });
});
