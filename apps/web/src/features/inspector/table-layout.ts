/**
 * Milestone 11: columns of the Inspector's Table view, chosen from the width
 * the table actually has, so the Raw value column always fits at least 16
 * characters of the 12 px mono font (it was down to one character at some
 * widths before).
 *
 *  - four columns (Parameter, Raw value, Stored type, QA finding) from
 *    TABLE_FOUR_COLUMNS_MIN;
 *  - three below that: the QA findings move under the raw value;
 *  - two below TABLE_THREE_COLUMNS_MIN: the stored type also moves, under the
 *    parameter name.
 *
 * Nothing is hidden: every tier shows the same values, badges, typed lines and
 * findings. In the Table view the raw log lines and the table sit side by side
 * only when the Inspector is TABLE_BESIDE_RAW_MIN_INSPECTOR wide or more (each
 * side then gets a four-column table); below that they stack, raw first. The
 * JSON and Tree views keep their own breakpoint (34rem).
 */

export const TABLE_FOUR_COLUMNS_MIN = 520;
export const TABLE_THREE_COLUMNS_MIN = 400;
/** The table's scroll box has a 1 px border on each side. */
export const TABLE_BORDER_PX = 2;
/** The narrowest table supported: the Timeline's 320 px Inspector minus its 2 × 16 px padding and the border. */
export const TABLE_MIN_SUPPORTED = 286;

/** Fixed width of the Stored type column (11 px mono: "boolean", "integer", "unknown"). */
export const TYPE_COLUMN_PX = 76;
/** px-2.5 on both sides of every cell. */
export const CELL_PADDING_PX = 20;

/** Inspector width (68rem) from which, in Table view, the raw lines and the table sit side by side. */
export const TABLE_BESIDE_RAW_MIN_INSPECTOR = 1088;
/** The Inspector payload's p-4 on both sides, and the gap between the two sides. */
export const INSPECTOR_PADDING_PX = 32;
export const PAYLOAD_GAP_PX = 12;

export type TableTier = "four" | "three" | "two";

export interface TableLayout {
  tier: TableTier;
  /** Parameter column, as a share of the table width. */
  paramPct: number;
  /** Stored type column in px, or null when the type shows under the name. */
  typePx: number | null;
  /** QA finding column, as a share of the table width, or null when findings show under the raw value. */
  qaPct: number | null;
}

export function tableLayout(width: number): TableLayout {
  if (width >= TABLE_FOUR_COLUMNS_MIN) return { tier: "four", paramPct: 24, typePx: TYPE_COLUMN_PX, qaPct: 24 };
  if (width >= TABLE_THREE_COLUMNS_MIN) return { tier: "three", paramPct: 32, typePx: TYPE_COLUMN_PX, qaPct: null };
  return { tier: "two", paramPct: 42, typePx: null, qaPct: null };
}

/** Width of the Raw value column (the auto column) for a table `width` px wide, padding included. */
export function rawColumnPx(width: number, layout = tableLayout(width)): number {
  const pct = layout.paramPct + (layout.qaPct ?? 0);
  return width - (width * pct) / 100 - (layout.typePx ?? 0);
}

/** Width the table gets in an Inspector `inspectorWidth` px wide, in the Table view. */
export function tableWidthIn(inspectorWidth: number): number {
  const inner = inspectorWidth - INSPECTOR_PADDING_PX;
  return (inspectorWidth >= TABLE_BESIDE_RAW_MIN_INSPECTOR ? (inner - PAYLOAD_GAP_PX) / 2 : inner) - TABLE_BORDER_PX;
}
