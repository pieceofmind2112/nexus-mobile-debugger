/**
 * iOS syslog header times (`Dec  3 11:26:19.021656`) carry no year and no
 * zone. The agent reads the device's own clock and UTC offset through lockdown
 * (`ideviceinfo -k TimeIntervalSince1970`, `-k TimeZoneOffsetFromUTC`) when a
 * capture starts, and falls back to the host clock. Either way the year and the
 * zone are INFERRED, and the event says so. The raw header text is always kept.
 *
 * Never use these times to recognise the same record across relay connections:
 * each idevicesyslog connection stamps records itself (spike doc §3.2).
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TIME = /^([A-Z][a-z]{2}) +(\d+) (\d{2}):(\d{2}):(\d{2})\.(\d+)$/;

export interface SyslogClock {
  /** Device (or host) epoch ms at the reference moment, normally capture start. */
  referenceEpochMs: number;
  /** UTC offset of the device's (or host's) zone at the reference moment, in minutes (e.g. -360). */
  utcOffsetMinutes: number;
  source: "device_clock" | "host_clock";
}

export interface InferredTime {
  iso: string | null;
  epochMs: number | null;
}

const pad = (n: number, w = 2) => String(Math.trunc(Math.abs(n))).padStart(w, "0");

function offsetText(min: number) {
  const sign = min < 0 ? "-" : "+";
  return `${sign}${pad(Math.abs(min) / 60)}:${pad(Math.abs(min) % 60)}`;
}

/**
 * Picks the year that puts the header time closest to the reference moment,
 * so a capture running over New Year gets "Dec 31" and "Jan 1" right.
 */
export function inferSyslogTime(text: string, clock: SyslogClock): InferredTime {
  const m = TIME.exec(text);
  if (!m) return { iso: null, epochMs: null };
  const month = MONTHS.indexOf(m[1]);
  if (month < 0) return { iso: null, epochMs: null };
  const day = Number(m[2]);
  const frac = m[6];
  const ms = Number((frac + "000").slice(0, 3));
  // Local wall time of the reference moment, in the reference zone.
  const refLocal = new Date(clock.referenceEpochMs + clock.utcOffsetMinutes * 60_000);
  const refYear = refLocal.getUTCFullYear();
  let best: { year: number; epoch: number } | null = null;
  for (const year of [refYear - 1, refYear, refYear + 1]) {
    const localMs = Date.UTC(year, month, day, Number(m[3]), Number(m[4]), Number(m[5]), ms);
    const d = new Date(localMs);
    if (d.getUTCMonth() !== month || d.getUTCDate() !== day) continue; // e.g. Feb 29 in a non-leap year
    const epoch = localMs - clock.utcOffsetMinutes * 60_000;
    if (!best || Math.abs(epoch - clock.referenceEpochMs) < Math.abs(best.epoch - clock.referenceEpochMs)) best = { year, epoch };
  }
  if (!best) return { iso: null, epochMs: null };
  const iso = `${best.year}-${pad(month + 1)}-${pad(day)}T${m[3]}:${m[4]}:${m[5]}.${(frac + "000").slice(0, 3)}${offsetText(clock.utcOffsetMinutes)}`;
  return { iso, epochMs: best.epoch };
}
