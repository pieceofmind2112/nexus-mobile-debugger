/**
 * Test data: real iOS events from the redacted TestFlight build 423 capture
 * (idevicesyslog -m FirebaseAnalytics, pid 1005), parsed and normalized by the
 * same event-engine code the agent uses.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeIosEvent, NormalizedEventSchema, parseFirebaseSyslog, type NormalizedEvent } from "@nexus-mobile/event-engine";
import type { DeviceListing, EvidenceLine } from "@nexus-mobile/event-engine/protocol";

export const BUNDLE = "com.tactic.cfaplaypilot";
export const UDID = "00008140-000A11B22C33D44E";
const FIXTURE = fileURLToPath(new URL("../../../fixtures/ios/cfa-play-testflight-build423_idevicesyslog-m-FirebaseAnalytics.log", import.meta.url));
const LINES = readFileSync(FIXTURE, "utf8").split("\n");

export function realIosEvents(): NormalizedEvent[] {
  return parseFirebaseSyslog(LINES.join("\n")).events.map((e, i) =>
    NormalizedEventSchema.parse(
      normalizeIosEvent(e, {
        id: `evt_i_${String(i).padStart(3, "0")}`,
        sessionId: "ses_i",
        device: { id: UDID, model: "iPhone 16 Pro (iPhone17,1)", osVersion: "iOS 27.2.1" },
        app: { packageName: BUNDLE, versionName: "2026.6.1", versionCode: "423" },
        receivedAt: new Date(Date.UTC(2026, 11, 3, 18, 23, 2) + i).toISOString(),
        parserVersion: "test",
        clock: { referenceEpochMs: Date.parse("2026-12-03T12:22:00-06:00"), utcOffsetMinutes: -360, source: "device_clock" },
        attribution: "pid_process_list",
        resolved: { bundleId: BUNDLE, executable: "file:///private/var/containers/Bundle/Application/X/CFAPlay.app/CFAPlay" },
        rawIds: [...e.rawIds, ...e.debugRawIds, ...e.loggedRawIds],
      }),
    ),
  );
}

/** Evidence as the agent stores it: the event record, its debug-marked copy and the SDK's "Event logged" record. */
export function realIosEvidence(e: NormalizedEvent, ev = parseFirebaseSyslog(LINES.join("\n")).events): EvidenceLine[] {
  const src = ev.find((x) => x.rawIds[0] === e.capture.rawRecordIds[0])!;
  const line = (rawRecordId: number, role: string): EvidenceLine => ({ rawRecordId, role, rawText: LINES[rawRecordId - 1], receivedAt: e.timestamps.received, parseStatus: "event" });
  return [...src.rawIds.map((id) => line(id, "event")), ...src.debugRawIds.map((id) => line(id, "sdk_debug")), ...src.loggedRawIds.map((id) => line(id, "sdk_logged"))];
}

export function iosListing(over: { trust?: "trusted" | "not_trusted"; developerMode?: "enabled" | "disabled"; devicectl?: boolean; tools?: boolean } = {}): DeviceListing {
  const trusted = (over.trust ?? "trusted") === "trusted";
  const devicectl = over.devicectl ?? true;
  const tools = over.tools ?? true;
  return {
    status: "no_device",
    adb: { available: true, path: "/opt/homebrew/bin/adb", version: "1.0.41" },
    devices: tools
      ? [{
          id: UDID, platform: "ios", state: trusted ? "connected" : "unauthorized",
          rawState: trusted ? `SUCCESS: Validated pairing with device ${UDID}` : "ERROR: Could not validate with device because a passcode is set.",
          model: "iPhone 16 Pro (iPhone17,1)", osVersion: "iOS 27.2.1", capture: null,
          ios: {
            trust: trusted ? "trusted" : "not_trusted", trustDetail: trusted ? "SUCCESS: Validated pairing" : "ERROR: Could not validate with device because a passcode is set.",
            developerMode: devicectl ? (over.developerMode ?? "enabled") : "unknown", devicectlId: devicectl ? "D407ED50-0000-4000-8000-00000000A001" : null, pairingState: devicectl ? "paired" : null,
          },
        }]
      : [],
    ios: {
      status: tools ? "ok" : "tools_missing",
      tools: tools
        ? { idevicesyslog: "/opt/homebrew/bin/idevicesyslog", ideviceId: "/opt/homebrew/bin/idevice_id", idevicepair: "/opt/homebrew/bin/idevicepair", ideviceinfo: "/opt/homebrew/bin/ideviceinfo", version: "1.4.0" }
        : { idevicesyslog: null, ideviceId: null, idevicepair: null, ideviceinfo: null, version: null },
      devicectl: devicectl
        ? { available: true, developerDir: "/Applications/Xcode.app/Contents/Developer", how: "fallback", xcodeSelectPath: "/Library/Developer/CommandLineTools", version: "397.28", explanation: "devicectl 397.28 with DEVELOPER_DIR" }
        : { available: false, developerDir: null, how: "none", xcodeSelectPath: "/Library/Developer/CommandLineTools", version: null, explanation: "devicectl was not found (it ships with Xcode 15 or later)." },
      ...(tools ? {} : { message: "libimobiledevice was not found. Install it with: brew install libimobiledevice, or set NEXUS_MOBILE_IDEVICE_DIR." }),
    },
  };
}
