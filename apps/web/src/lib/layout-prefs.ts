/**
 * On/off layout preferences (Milestone 11), kept with the panel widths under
 * LAYOUT_KEY. UI only: never captured data, never the token.
 */
import { LAYOUT_KEY } from "./storage-keys.ts";

function readAll(): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The saved value of `name`, or `fallback` when missing, not a boolean or storage is unavailable. */
export function loadLayoutFlag(name: string, fallback: boolean): boolean {
  const v = readAll()[name];
  return typeof v === "boolean" ? v : fallback;
}

/** Saves `name`, keeping every other layout preference (panel widths included). */
export function saveLayoutFlag(name: string, value: boolean) {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...readAll(), [name]: value }));
  } catch {
    // Storage unavailable: the layout is a convenience only.
  }
}
