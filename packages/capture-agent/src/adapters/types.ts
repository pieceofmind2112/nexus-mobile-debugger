/**
 * The platform-neutral capture contract (spec §7). The capture manager,
 * ingest, storage, server and UI only see these shapes; adb and Apple device
 * tooling stay inside their adapters (android-capture.ts, adapters/ios/).
 */
import type { CaptureStatusInfo, Platform, SessionStatus, StopReport } from "@nexus-mobile/event-engine";

export class CaptureError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: unknown;
  constructor(code: string, httpStatus: number, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export interface CaptureTiming {
  /** Poll interval while waiting for a disconnected device. */
  reconnectPollMs: number;
  /** Base delay before restarting a collector that exited on its own. */
  restartBaseDelayMs: number;
  /** Give up after this many unexpected exits within `restartWindowMs`. */
  maxRestarts: number;
  restartWindowMs: number;
  /** SIGTERM -> SIGKILL grace period on stop. */
  killGraceMs: number;
  /**
   * Milestone 15, Android: how often a running capture re-reads the Firebase log
   * tags, to notice another process (a second agent's Stop, Android Studio, a
   * script) emptying them under it.
   */
  tagCheckMs: number;
}

export const DEFAULT_TIMING: CaptureTiming = {
  reconnectPollMs: 2_000,
  restartBaseDelayMs: 1_000,
  maxRestarts: 5,
  restartWindowMs: 60_000,
  killGraceMs: 3_000,
  tagCheckMs: 10_000,
};

/** One running capture on one device. The manager holds at most one per device id. */
export interface DeviceCapture {
  readonly platform: Platform;
  readonly sessionId: string;
  /** Device id: adb serial or iOS UDID. */
  readonly serial: string;
  /** Android package or iOS bundle id. */
  readonly packageName: string;
  state: SessionStatus;
  start(): Promise<void>;
  stop(reason?: string): Promise<StopReport>;
  /**
   * Milestone 7: stops the collector and keeps the session open as `paused`.
   * 409 already_paused / not_capturing / capture_busy.
   */
  pause(): Promise<CaptureStatusInfo>;
  /** Starts a new collector in the same session. 409 not_paused / device_not_ready / capture_busy; the capture stays paused on failure. */
  resume(): Promise<CaptureStatusInfo>;
  /** Synchronous last resort at process exit: kill the collector, nothing else. */
  killNow(): void;
  status(): CaptureStatusInfo;
}
