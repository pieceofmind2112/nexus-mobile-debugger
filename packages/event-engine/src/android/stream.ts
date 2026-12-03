/**
 * Helpers for a live logcat stream: chunk -> line splitting, and de-duplication
 * when logcat is restarted with `-T <last seen time>` after a disconnect or an
 * unexpected exit.
 */
import { deviceTime, parseLogcatLine } from "./logcat-line.ts";

/** Splits arbitrary text chunks into complete lines. Keeps the unterminated tail. */
export class LineSplitter {
  private tail = "";

  push(chunk: string): string[] {
    const text = this.tail + chunk;
    const parts = text.split("\n");
    this.tail = parts.pop() ?? "";
    return parts.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  }

  /** The unterminated tail (e.g. when the process exits mid-line); clears it. */
  takeTail(): string | null {
    const t = this.tail;
    this.tail = "";
    return t === "" ? null : t;
  }
}

/**
 * `logcat -T <t>` prints every line with time >= t, so lines at exactly the
 * last-seen millisecond are printed again. This drops exactly those repeats
 * (as a multiset of raw texts: a batch dump prints many identical lines in
 * one millisecond) and passes everything after them through.
 */
export class ResumeDeduper {
  private lastEpochMs: number | null = null;
  private atLast = new Map<string, number>();
  private replay: Map<string, number> | null = null;

  /** Record a line that was accepted into the session. */
  seen(raw: string) {
    const ms = epochOf(raw);
    if (ms === null) return;
    if (this.lastEpochMs === null || ms > this.lastEpochMs) {
      this.lastEpochMs = ms;
      this.atLast = new Map();
    }
    if (ms === this.lastEpochMs) this.atLast.set(raw, (this.atLast.get(raw) ?? 0) + 1);
  }

  /** Device epoch ms of the newest accepted line, for `logcat -T`. */
  get resumeFromEpochMs(): number | null {
    return this.lastEpochMs;
  }

  /** Call when a resumed logcat process starts. */
  beginReplay() {
    this.replay = new Map(this.atLast);
  }

  /** True if the line is a repeat that must be dropped. */
  isDuplicate(raw: string): boolean {
    if (!this.replay) return false;
    const ms = epochOf(raw);
    if (ms === null) return raw.startsWith("--------- "); // logcat's own header repeats on restart
    if (this.lastEpochMs !== null && ms < this.lastEpochMs) return true;
    if (ms === this.lastEpochMs) {
      const left = this.replay.get(raw) ?? 0;
      if (left > 0) {
        this.replay.set(raw, left - 1);
        return true;
      }
      return false;
    }
    this.replay = null; // past the boundary: everything from here is new
    return false;
  }
}

function epochOf(raw: string): number | null {
  const r = parseLogcatLine(raw, 0);
  return r ? deviceTime(r.timestamp, r.zone).epochMs : null;
}
