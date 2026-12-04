/** UI preferences kept between visits. Never captured data, never the token. */
import { adoptLegacyKey, LEGACY_PREFS_KEY, PREFS_KEY } from "./storage-keys.ts";
import { parseTheme, type Theme } from "./theme.ts";

const KEY = PREFS_KEY;

export interface Prefs {
  packageName?: string;
  deviceId?: string | null;
  recentPackages?: string[];
  /** Milestone 7. Missing or unknown: light. */
  theme?: Theme;
}

export function loadPrefs(): Prefs {
  adoptLegacyKey(KEY, LEGACY_PREFS_KEY);
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (typeof v !== "object" || v === null) return { theme: parseTheme(undefined) };
    const p = v as Record<string, unknown>;
    return {
      packageName: typeof p.packageName === "string" ? p.packageName : undefined,
      deviceId: typeof p.deviceId === "string" ? p.deviceId : null,
      recentPackages: Array.isArray(p.recentPackages) ? p.recentPackages.filter((x): x is string => typeof x === "string").slice(0, 10) : [],
      theme: parseTheme(p.theme),
    };
  } catch {
    return { theme: parseTheme(undefined) };
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}
