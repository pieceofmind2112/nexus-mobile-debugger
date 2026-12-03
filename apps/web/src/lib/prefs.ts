/** UI preferences kept between visits. Never captured data, never the token. */
const KEY = "ga4md.prefs.v1";

export interface Prefs {
  packageName?: string;
  deviceId?: string | null;
  recentPackages?: string[];
}

export function loadPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (typeof v !== "object" || v === null) return {};
    const p = v as Record<string, unknown>;
    return {
      packageName: typeof p.packageName === "string" ? p.packageName : undefined,
      deviceId: typeof p.deviceId === "string" ? p.deviceId : null,
      recentPackages: Array.isArray(p.recentPackages) ? p.recentPackages.filter((x): x is string => typeof x === "string").slice(0, 10) : [],
    };
  } catch {
    return {};
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}
