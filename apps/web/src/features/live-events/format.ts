import type { NormalizedEvent } from "@nexus-mobile/event-engine/protocol";

/**
 * Device clock time, as the device logged it (not converted to this
 * computer's time zone): HH:MM:SS.mmm from the ISO string, or the printed text.
 */
export function deviceTime(e: NormalizedEvent): string {
  const iso = e.timestamps.device;
  if (iso && iso.length >= 23) return iso.slice(11, 23);
  const m = /(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)/.exec(e.timestamps.deviceText);
  return m ? m[1] : e.timestamps.deviceText;
}
