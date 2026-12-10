/**
 * Milestone 14: the Live stream card's tabs (Stream | Needs attention) and the
 * narrow layout's tabs, as module stores: they outlive the page component
 * (moving around the app keeps them) and reset on reload.
 */
import { createStore } from "../../lib/store.ts";
import type { AttentionItem } from "./model.ts";

/** From 1024 px: which list the stream card shows. */
export type StreamTab = "stream" | "attention" | "sequence";
export const streamTabStore = createStore<StreamTab>("stream");

/** Below 1024 px: which panel the tabs show (unchanged from Milestone 7). */
export type NarrowTab = "stream" | "inspector" | "attention" | "sequence";
export const narrowTabStore = createStore<NarrowTab>("stream");

/** The element the hero's Need attention button controls, in either layout (the stream card's or the narrow tab panel). */
export const WORKBENCH_PANEL_ID = "nx-live-workbench-panel";
/** The Needs attention tab, which gets focus when the hero button opens it. */
export const ATTENTION_TAB_ID = "nx-live-attention-tab";
/** Milestone 17: the Sequence tab. */
export const SEQUENCE_TAB_ID = "nx-live-sequence-tab";

/**
 * Opens the Needs attention tab: the stream card's tab from 1024 px, the
 * narrow layout's tab below. Only the hero button calls this; new findings
 * never switch the tab on their own.
 */
export function openNeedsAttention(narrow: boolean) {
  if (narrow) narrowTabStore.set("attention");
  else streamTabStore.set("attention");
}

export interface AttentionBadge {
  count: number;
  /** Highlight of the count: the worst finding among the items, or none when there are none. */
  tone: "error" | "warn" | null;
}

/** The Needs attention tab's count and its highlight (error when any item has a rule failure, warning otherwise). */
export function attentionBadge(items: readonly AttentionItem[]): AttentionBadge {
  if (items.length === 0) return { count: 0, tone: null };
  return { count: items.length, tone: items.some((x) => x.worst === "fail") ? "error" : "warn" };
}

/** ↑ ↓ Home End in a list of ids: the id to select next, or null when the key does nothing. */
export function stepSelection(ids: readonly string[], selectedId: string | null, key: string): string | null {
  if (ids.length === 0) return null;
  const cur = selectedId ? ids.indexOf(selectedId) : -1;
  switch (key) {
    case "Home":
      return ids[0];
    case "End":
      return ids[ids.length - 1];
    case "ArrowDown":
      return ids[Math.min(ids.length - 1, cur + 1)];
    case "ArrowUp":
      return ids[Math.max(0, cur < 0 ? 0 : cur - 1)];
    default:
      return null;
  }
}

/**
 * Milestone 20: a stream-card tab's text. The visible label stays short
 * ("Sequence 6/7"); the explanation goes to the title (hover) and to a visually
 * hidden span, so the accessible name is "Sequence 6/7 (steps done in the
 * latest attempt)". The visible label truncates before it can reach the
 * Freeze view button.
 */
export function streamTabText(label: string, count: number | string, note?: string): { visible: string; accessible: string; title: string } {
  const visible = `${label} ${count}`;
  return { visible, accessible: note ? `${visible} (${note})` : visible, title: note ? `${visible}: ${note}` : visible };
}

/** The Sequence tab's explanation, from its progress label (`liveTabLabel`). */
export function sequenceTabNote(label: { text: string; tone: "error" | "ok" | null }): string | undefined {
  if (label.tone === "error") return "the latest attempt has a finding";
  return label.text ? "steps done in the latest attempt" : undefined;
}
