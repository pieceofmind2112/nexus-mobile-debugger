/**
 * Capture pause (Milestone 7), shared by the Android and iOS adapters.
 *
 * Pausing stops the collector; the session stays open with the same id and
 * the status `paused`. From the moment a pause begins, every line that still
 * reaches the agent (the collector is being stopped) is dropped, so nothing
 * from the paused window is stored. Resuming starts a new collector in the
 * same session. Each pause is a row in `capture_pauses` (migration 7).
 */
import type { SessionStatus } from "@nexus-mobile/event-engine";
import { CaptureError } from "./types.ts";

/** States a capture can be paused from: it is collecting, or waiting to collect again. */
export const PAUSABLE_STATES: readonly SessionStatus[] = ["running", "restarting", "device_disconnected"];

/** Drops lines while a pause is in effect and counts them. */
export class PauseGate {
  paused = false;
  private dropped = 0;

  /** The lines to ingest: all of them, or none while paused. */
  filter(lines: string[]): string[] {
    if (!this.paused) return lines;
    this.dropped += lines.length;
    return [];
  }

  /** Counts one line dropped for another reason (an unterminated tail, a replayed line). */
  drop(n = 1) {
    this.dropped += n;
  }

  /** Lines dropped since the last call. */
  takeDropped(): number {
    const n = this.dropped;
    this.dropped = 0;
    return n;
  }
}

/** The 409s for a pause or resume request that does not fit the capture's state. */
export function checkCanPause(serial: string, state: SessionStatus, busy: boolean) {
  if (busy) throw new CaptureError("capture_busy", 409, `a pause or resume is already in progress on ${serial}`);
  if (state === "paused") throw new CaptureError("already_paused", 409, `the capture on ${serial} is already paused`);
  if (!PAUSABLE_STATES.includes(state)) {
    throw new CaptureError("not_capturing", 409, `the capture on ${serial} is ${state}; only a running capture can be paused`, { state });
  }
}

export function checkCanResume(serial: string, state: SessionStatus, busy: boolean) {
  if (busy) throw new CaptureError("capture_busy", 409, `a pause or resume is already in progress on ${serial}`);
  if (state !== "paused") throw new CaptureError("not_paused", 409, `the capture on ${serial} is ${state}, not paused`, { state });
}
