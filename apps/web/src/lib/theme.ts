/**
 * Light / dark theme (Milestone 7). Light is the default. The choice is a UI
 * preference kept in `nexus-mobile.prefs.v1` with the others; main.tsx applies it to
 * <html data-theme> before React renders (no inline script: the CSP forbids it).
 */
import { createStore, type Store } from "./store.ts";

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = "light";

/** A stored value is trusted only if it names a known theme; anything else falls back to light. */
export function parseTheme(v: unknown): Theme {
  return v === "dark" || v === "light" ? v : DEFAULT_THEME;
}

export function otherTheme(t: Theme): Theme {
  return t === "dark" ? "light" : "dark";
}

export function applyTheme(root: { dataset: DOMStringMap }, t: Theme): void {
  root.dataset.theme = t;
}

export type ThemeStore = Store<Theme>;
export function createThemeStore(initial: Theme): ThemeStore {
  return createStore<Theme>(initial);
}
