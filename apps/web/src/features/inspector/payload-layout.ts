/**
 * Milestone 14: Payload layout. Raw log lines and the normalized event are
 * always both on screen, side by side or stacked (raw above normalized). The
 * Side by side / Stacked toggle chooses; without a choice the width decides:
 *
 *  - JSON and Tree: side by side when each side gets at least
 *    PAYLOAD_SIDE_MIN_PX (23rem). That is the case on Live from 1366 px
 *    (each side about 384 px at 1366 px, 407 px at 1440 px); at 1280 px
 *    (about 359 px) and in the Timeline's side panel they stack.
 *  - Table: side by side only when each side gets its four-column table
 *    (table-layout.ts), i.e. an Inspector of TABLE_BESIDE_RAW_MIN_INSPECTOR
 *    (68rem) or more, as in Milestone 11.
 *
 * `width` is the payload's own width (the Inspector minus its padding).
 */
import { PAYLOAD_GAP_PX, TABLE_BORDER_PX, tableLayout } from "./table-layout.ts";

export type PayloadLayout = "side" | "stacked";
export type PayloadLayoutPref = "auto" | PayloadLayout;
export type NormalizedView = "json" | "table" | "tree";

/** Narrowest side (px) for JSON and Tree side by side: 23rem, about 50 characters of the 12 px mono font. */
export const PAYLOAD_SIDE_MIN_PX = 368;

/** Width of each side when the payload, `width` px wide, is side by side. */
export const sideWidth = (width: number) => (width - PAYLOAD_GAP_PX) / 2;

/** The layout the width gives, before any choice. 0 (not measured yet) stacks. */
export function defaultPayloadLayout(view: NormalizedView, width: number): PayloadLayout {
  if (!(width > 0)) return "stacked";
  const side = sideWidth(width);
  if (view === "table") return tableLayout(side - TABLE_BORDER_PX).tier === "four" ? "side" : "stacked";
  return side >= PAYLOAD_SIDE_MIN_PX ? "side" : "stacked";
}

/** What is shown: the user's choice, or the width's default. */
export function effectivePayloadLayout(pref: PayloadLayoutPref, view: NormalizedView, width: number): PayloadLayout {
  return pref === "auto" ? defaultPayloadLayout(view, width) : pref;
}

/**
 * The preference to store after the user picks `choice` where the width's
 * default is `def`: picking the default goes back to "auto", so the width
 * decides again (a narrow side panel stacks, a wide Live page goes side by side).
 */
export function prefAfterChoice(choice: PayloadLayout, def: PayloadLayout): PayloadLayoutPref {
  return choice === def ? "auto" : choice;
}
