/** UI preferences kept between visits. Never captured data, never the token. */
import { PREFS_KEY } from "./storage-keys.ts";
import { parseTheme, parseWin98Scheme, type Theme, type Win98Scheme } from "./theme.ts";

const KEY = PREFS_KEY;
export const MAX_DEVICE_PACKAGES = 20;
/** Milestone 17: apps whose Live sequence choice is remembered. */
export const MAX_SEQUENCE_APPS = 20;

function devicePackages(v: unknown): Record<string, string> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const ok = Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string");
  return Object.fromEntries(ok.slice(-MAX_DEVICE_PACKAGES));
}

/**
 * Milestone 14: the Inspector's Payload preferences. `payloadLayout` "auto"
 * follows the width (payload-layout.ts); "side" / "stacked" is a choice the
 * user made that differs from the width's default.
 */
export interface InspectorPrefs {
  payloadLayout: "auto" | "side" | "stacked";
  view: "json" | "table" | "tree";
  /** JSON view: soft-wrap long lines. */
  wrap: boolean;
  /** JSON view: parameters as one `"name": value` line each (compact) or as stored (full). */
  params: "compact" | "full";
  /** Raw log lines: show the log prefix in full (false: collapsed to an ellipsis). */
  showPrefix: boolean;
}

export const DEFAULT_INSPECTOR_PREFS: InspectorPrefs = { payloadLayout: "auto", view: "json", wrap: true, params: "compact", showPrefix: true };

/** Reads stored Inspector preferences; anything missing or invalid falls back to the default, field by field. */
export function parseInspectorPrefs(v: unknown): InspectorPrefs {
  const d = DEFAULT_INSPECTOR_PREFS;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ...d };
  const p = v as Record<string, unknown>;
  return {
    payloadLayout: p.payloadLayout === "side" || p.payloadLayout === "stacked" || p.payloadLayout === "auto" ? p.payloadLayout : d.payloadLayout,
    view: p.view === "json" || p.view === "table" || p.view === "tree" ? p.view : d.view,
    wrap: typeof p.wrap === "boolean" ? p.wrap : d.wrap,
    params: p.params === "compact" || p.params === "full" ? p.params : d.params,
    showPrefix: typeof p.showPrefix === "boolean" ? p.showPrefix : d.showPrefix,
  };
}

function readStored(): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Milestone 17: the Live tab's sequence per app (app -> sequence id); invalid entries dropped, newest 20 kept. */
export function parseSequenceByApp(v: unknown): Record<string, string> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const ok = Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[0].length > 0 && e[0].length <= 200 && e[1].length <= 128);
  return Object.fromEntries(ok.slice(-MAX_SEQUENCE_APPS));
}

export function loadSequenceChoice(app: string): string | null {
  return parseSequenceByApp(readStored().sequenceByApp)[app] ?? null;
}

/** Remembers (or with null, forgets) the Live tab's sequence for an app; the app moves to the newest place. */
export function saveSequenceChoice(app: string, sequenceId: string | null) {
  try {
    const stored = readStored();
    const { [app]: _old, ...rest } = parseSequenceByApp(stored.sequenceByApp);
    const next = parseSequenceByApp(sequenceId === null ? rest : { ...rest, [app]: sequenceId });
    localStorage.setItem(KEY, JSON.stringify({ ...stored, sequenceByApp: next }));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}

/** Milestone 18: the QA report's reviewer name (the verdict and notes are never stored). */
export const MAX_REPORT_REVIEWER = 120;

export function parseReportReviewer(v: unknown): string {
  return typeof v === "string" ? v.slice(0, MAX_REPORT_REVIEWER) : "";
}

export function loadReportReviewer(): string {
  return parseReportReviewer(readStored().reportReviewer);
}

export function saveReportReviewer(name: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readStored(), reportReviewer: parseReportReviewer(name) }));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}

export function loadInspectorPrefs(): InspectorPrefs {
  return parseInspectorPrefs(readStored().inspector);
}

/** Saves the Inspector preferences, keeping every other stored preference. */
export function saveInspectorPrefs(p: InspectorPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readStored(), inspector: parseInspectorPrefs(p) }));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}

export interface Prefs {
  packageName?: string;
  deviceId?: string | null;
  recentPackages?: string[];
  /** The app last started on each device (device id -> package or bundle id); at most MAX_DEVICE_PACKAGES. */
  packageByDevice?: Record<string, string>;
  /** Milestone 7. Missing or unknown: light. */
  theme?: Theme;
  /** The Windows 98 theme's Appearance scheme. Missing or unknown: "standard". */
  win98Scheme?: Win98Scheme;
}

export function loadPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (typeof v !== "object" || v === null) return { theme: parseTheme(undefined), win98Scheme: parseWin98Scheme(undefined) };
    const p = v as Record<string, unknown>;
    return {
      packageName: typeof p.packageName === "string" ? p.packageName : undefined,
      deviceId: typeof p.deviceId === "string" ? p.deviceId : null,
      recentPackages: Array.isArray(p.recentPackages) ? p.recentPackages.filter((x): x is string => typeof x === "string").slice(0, 10) : [],
      packageByDevice: devicePackages(p.packageByDevice),
      theme: parseTheme(p.theme),
      win98Scheme: parseWin98Scheme(p.win98Scheme),
    };
  } catch {
    return { theme: parseTheme(undefined), win98Scheme: parseWin98Scheme(undefined) };
  }
}

export function savePrefs(p: Prefs) {
  try {
    // The Inspector's preferences and (Milestone 17) the Live sequence choices are saved on their own: keep them.
    const { inspector, sequenceByApp, reportReviewer } = readStored();
    const next: Record<string, unknown> = p.packageByDevice ? { ...p, packageByDevice: devicePackages(p.packageByDevice) } : { ...p };
    if (inspector !== undefined) next.inspector = inspector;
    if (sequenceByApp !== undefined) next.sequenceByApp = sequenceByApp;
    if (reportReviewer !== undefined) next.reportReviewer = reportReviewer;
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}
