import type { CaptureStatus, CaptureStatusInfo, DeviceListing } from "@nexus-mobile/event-engine/protocol";
import { PKG } from "./helpers.ts";

export const SERIAL = "R5CR206FTHB";

export function listing(state: "connected" | "unauthorized" | "offline" | null = "connected"): DeviceListing {
  return {
    status: state === null ? "no_device" : "ok",
    adb: { available: true, path: "/opt/homebrew/bin/adb", version: "1.0.41" },
    devices:
      state === null
        ? []
        : [{ id: SERIAL, platform: "android", state, rawState: state === "connected" ? "device" : state, model: "SM-G991U1", osVersion: "Android 15", capture: null }],
  };
}

export function captureInfo(over: Partial<CaptureStatusInfo> = {}): CaptureStatusInfo {
  return {
    sessionId: "ses_a",
    deviceId: SERIAL,
    packageName: PKG,
    state: "running",
    startedAt: "2026-12-03T17:15:39.000Z",
    collectorPid: 4242,
    collectorCommand: ["adb", "-s", SERIAL, "logcat"],
    restarts: 0,
    duplicatesDropped: 0,
    lastError: null,
    stderrTail: "",
    counts: { rawLines: 0, events: 0, rejected: 0, diagnostics: 0, otherAppEvents: 0, typedUpgrades: 0, lastEventName: null, lastEventAt: null },
    ...over,
  };
}

export function status(captures: CaptureStatusInfo[] = [], ended: CaptureStatusInfo[] = [], pendingCleanups: CaptureStatus["pendingCleanups"] = []): CaptureStatus {
  return { captures, ended, pendingCleanups };
}
