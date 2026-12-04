/**
 * Light / dark theme (Milestone 7). Light is the default. The choice is a UI
 * preference kept in `nexus-mobile.prefs.v1` with the others.
 *
 * Milestone 10: a one-line inline script in index.html sets <html data-theme="dark">
 * before the first paint when the stored theme is exactly "dark" (the agent's
 * CSP allows that script by its hash). main.tsx still applies the theme before
 * React renders, from the same stored value, so the two always agree.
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
