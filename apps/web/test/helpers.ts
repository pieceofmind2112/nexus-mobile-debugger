/**
 * Test data: real events from the redacted Galaxy S21 capture, parsed and
 * normalized by the same event-engine code the agent uses.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeAndroidEvent, NormalizedEventSchema, parseFirebaseLogcat, type NormalizedEvent } from "@ga4md/event-engine";
import type { AgentMessage, AgentNotification } from "@ga4md/event-engine/protocol";

export const PKG = "com.chickfila.play";
const FIXTURE = fileURLToPath(new URL("../../../fixtures/android/cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log", import.meta.url));

export function realEvents(sessionId = "ses_a", idPrefix = "evt_a"): NormalizedEvent[] {
  const parsed = parseFirebaseLogcat(readFileSync(FIXTURE, "utf8"));
  return parsed.events
    .filter((e) => e.appId === PKG && e.source === "logging_event_line")
    .map((e, i) =>
      NormalizedEventSchema.parse(
        normalizeAndroidEvent(e, {
          id: `${idPrefix}_${String(i).padStart(3, "0")}`,
          sessionId,
          device: { id: "R5CR206FTHB", model: "SM-G991U1", osVersion: "Android 15" },
          app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
          receivedAt: new Date(Date.UTC(2026, 11, 3, 17, 15, 40) + i).toISOString(),
          parserVersion: "test",
        }),
      ),
    );
}

let seq = 0;
export function msg(n: AgentNotification): AgentMessage {
  return { v: 1, seq: seq++, at: "2026-12-03T17:20:00.000Z", ...n } as AgentMessage;
}

/** The same event after an upload batch dump supplied parameter types. */
export function typedVersion(e: NormalizedEvent): NormalizedEvent {
  return {
    ...e,
    parameters: e.parameters.map((p) => ({ ...p, typeSource: "upload_batch" as const, type: "string" as const, value: p.rawValue })),
    capture: { ...e.capture, typedFromRawRecordIds: [9999] },
  };
}
