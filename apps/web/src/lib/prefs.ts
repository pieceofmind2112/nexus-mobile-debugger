/** UI preferences kept between visits. Never captured data, never the token. */
import { PREFS_KEY } from "./storage-keys.ts";
import { parseTheme, type Theme } from "./theme.ts";

const KEY = PREFS_KEY;
export const MAX_DEVICE_PACKAGES = 20;

function devicePackages(v: unknown): Record<string, string> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const ok = Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string");
  return Object.fromEntries(ok.slice(-MAX_DEVICE_PACKAGES));
}

export interface Prefs {
  packageName?: string;
  deviceId?: string | null;
  recentPackages?: string[];
  /** The app last started on each device (device id -> package or bundle id); at most MAX_DEVICE_PACKAGES. */
  packageByDevice?: Record<string, string>;
  /** Milestone 7. Missing or unknown: light. */
  theme?: Theme;
}

export function loadPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (typeof v !== "object" || v === null) return { theme: parseTheme(undefined) };
    const p = v as Record<string, unknown>;
    return {
      packageName: typeof p.packageName === "string" ? p.packageName : undefined,
      deviceId: typeof p.deviceId === "string" ? p.deviceId : null,
      recentPackages: Array.isArray(p.recentPackages) ? p.recentPackages.filter((x): x is string => typeof x === "string").slice(0, 10) : [],
      packageByDevice: devicePackages(p.packageByDevice),
      theme: parseTheme(p.theme),
    };
  } catch {
    return { theme: parseTheme(undefined) };
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p.packageByDevice ? { ...p, packageByDevice: devicePackages(p.packageByDevice) } : p));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}
