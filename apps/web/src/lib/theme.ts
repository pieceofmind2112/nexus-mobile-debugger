/**
 * Themes (Milestone 7; Windows 98 added after Milestone 16). Light is the
 * default. The choice is a UI preference kept in `nexus-mobile.prefs.v1` with
 * the others.
 *
 * The Windows 98 theme has a second, independent choice: its Appearance
 * scheme (the classic Display Properties > Appearance list). It is kept in the
 * same preferences as `win98Scheme` and applied as <html data-win98-scheme>.
 * The CSS only reads it under data-theme="win98".
 *
 * Milestone 10: a one-line inline script in index.html sets <html data-theme>
 * (and the scheme) before the first paint when the stored theme is exactly
 * "dark" or "win98" (the agent's CSP allows that script by its hash). main.tsx
 * still applies the theme before React renders, from the same stored values,
 * so the two always agree.
 */
import { createStore, type Store } from "./store.ts";

export const THEMES = ["light", "dark", "win98"] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = "light";

export const THEME_LABELS: Record<Theme, string> = { light: "Light", dark: "Dark", win98: "Windows 98" };

/** A stored value is trusted only if it names a known theme; anything else falls back to light. */
export function parseTheme(v: unknown): Theme {
  return (THEMES as readonly unknown[]).includes(v) ? (v as Theme) : DEFAULT_THEME;
}

/** Appearance schemes of the Windows 98 theme. "standard" is the CSS default and has no rule of its own. */
export const WIN98_SCHEMES = ["standard", "eggplant", "rose", "storm", "teal", "maple", "desert", "lilac", "blackred"] as const;
export type Win98Scheme = (typeof WIN98_SCHEMES)[number];
export const DEFAULT_WIN98_SCHEME: Win98Scheme = "standard";

export const WIN98_SCHEME_LABELS: Record<Win98Scheme, string> = {
  standard: "Windows Standard",
  eggplant: "Eggplant",
  rose: "Rose",
  storm: "Storm",
  teal: "Teal",
  maple: "Maple",
  desert: "Desert",
  lilac: "Lilac",
  blackred: "Black & Red",
};

export function parseWin98Scheme(v: unknown): Win98Scheme {
  return (WIN98_SCHEMES as readonly unknown[]).includes(v) ? (v as Win98Scheme) : DEFAULT_WIN98_SCHEME;
}

/**
 * The data-theme of the surfaces that are dark in light and dark (masthead,
 * hero card). Under Windows 98 they carry none and follow the page (a title
 * bar and a silver window): redeclaring "win98" on them would reset the
 * Appearance scheme, which is read from <html> only.
 */
export function fixedSurfaceTheme(t: Theme): "dark" | undefined {
  return t === "win98" ? undefined : "dark";
}

export interface ThemeChoice {
  theme: Theme;
  win98Scheme: Win98Scheme;
}

export function applyTheme(root: { dataset: DOMStringMap }, c: ThemeChoice): void {
  root.dataset.theme = c.theme;
  root.dataset.win98Scheme = c.win98Scheme;
}

export type ThemeStore = Store<ThemeChoice>;
export function createThemeStore(initial: ThemeChoice): ThemeStore {
  return createStore<ThemeChoice>(initial);
}
