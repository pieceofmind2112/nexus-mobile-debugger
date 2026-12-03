/**
 * One logcat line -> structured record. Formats taken from real captures
 * (fixtures/android). The agent always uses `-v threadtime,year,zone,uid`;
 * `-v threadtime` and the documented `-v time` are kept for imported logs.
 */

export interface LogcatRecord {
  /** Raw record id (SQLite row id in the agent; line number for fixture files). */
  id: number;
  /** As printed by logcat. With `-v time` there is no year or zone. */
  timestamp: string;
  zone?: string;
  uid?: string;
  pid: number;
  tid?: number;
  level: string;
  tag: string;
  message: string;
  raw: string;
}

// 2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : Logging event: …
const THREADTIME_YEAR_ZONE_UID =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) ([+-]\d{4}) +(\S+) +(\d+) +(\d+) ([VDIWEF]) (\S+?)\s*: ?(.*)$/;
// 12-03 11:15:49.049  3712  6447 V FA-SVC  : …
const THREADTIME = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) +(\d+) +(\d+) ([VDIWEF]) (\S+?)\s*: ?(.*)$/;
// 12-03 11:15:49.049 V/FA-SVC  ( 3712): …
const TIME = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) ([VDIWEF])\/(\S+?)\s*\(\s*(\d+)\): ?(.*)$/;

export function parseLogcatLine(raw: string, id: number): LogcatRecord | null {
  let m = THREADTIME_YEAR_ZONE_UID.exec(raw);
  if (m) {
    return { id, raw, timestamp: m[1], zone: m[2], uid: m[3], pid: +m[4], tid: +m[5], level: m[6], tag: m[7], message: m[8] };
  }
  m = THREADTIME.exec(raw);
  if (m) return { id, raw, timestamp: m[1], pid: +m[2], tid: +m[3], level: m[4], tag: m[5], message: m[6] };
  m = TIME.exec(raw);
  if (m) return { id, raw, timestamp: m[1], level: m[2], tag: m[3], pid: +m[4], message: m[5] };
  return null;
}

/** `--------- beginning of main` and friends, printed by logcat itself. */
export function isLogcatMarker(raw: string): boolean {
  return raw.startsWith("--------- ");
}

/**
 * Device time as ISO 8601 and epoch ms. Only possible when the line carries
 * the year and the UTC offset (`-v …,year,zone`); otherwise both are null.
 */
export function deviceTime(timestamp: string, zone?: string): { iso: string | null; epochMs: number | null } {
  if (!zone || !/^\d{4}-/.test(timestamp)) return { iso: null, epochMs: null };
  const iso = `${timestamp.replace(" ", "T")}${zone.slice(0, 3)}:${zone.slice(3)}`;
  const epochMs = Date.parse(iso);
  return Number.isFinite(epochMs) ? { iso, epochMs } : { iso: null, epochMs: null };
}

/**
 * Android user (profile) id from the `-v uid` column. Numeric uids encode the
 * user as uid / 100000 (10248 -> 0, 1010248 -> 10). Named uids look like
 * `u0_a2` / `u10_a2`. Returns undefined when it cannot be told.
 */
export function androidUserFromUid(uid: string | undefined): number | undefined {
  if (uid === undefined) return undefined;
  if (/^\d+$/.test(uid)) return Math.floor(Number(uid) / 100000);
  const m = /^u(\d+)_/.exec(uid);
  return m ? Number(m[1]) : undefined;
}
