/**
 * Test data: real events from the redacted Galaxy S21 capture, parsed and
 * normalized by the same event-engine code the agent uses.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeAndroidEvent, NormalizedEventSchema, parseFirebaseLogcat, type NormalizedEvent } from "@nexus-mobile/event-engine";
import type { AgentMessage, AgentNotification, EvidenceLine } from "@nexus-mobile/event-engine/protocol";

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

const FIXTURE_LINES = readFileSync(FIXTURE, "utf8").split("\n");

/**
 * The evidence the agent would link to a real event: its raw records are the
 * fixture's line numbers (1-based); the last one is the event line, the
 * others are context lines (same roles as packages/capture-agent ingest).
 */
export function realEvidence(e: NormalizedEvent): EvidenceLine[] {
  const last = e.capture.rawRecordIds.at(-1);
  return e.capture.rawRecordIds.map((id) => ({
    rawRecordId: id,
    role: id === last ? "event" : "context",
    rawText: FIXTURE_LINES[id - 1],
    receivedAt: e.timestamps.received,
    parseStatus: id === last ? "event" : "event_context",
  }));
}

/**
 * SYNTHETIC — NOT DEVICE OUTPUT. A model-level purchase event with a nested
 * `items` array, as a typed source would supply it. No real capture has
 * contained `items` yet (docs/technical-spike.md §2.5), so the log format is
 * unknown: this only exercises the canonical model and the UI.
 */
export function syntheticPurchase(base: NormalizedEvent): NormalizedEvent {
  const { eventShortName: _short, ...rest } = base;
  return {
    ...rest,
    id: "evt_synthetic_purchase",
    eventName: "purchase",
    parameters: [
      { name: "currency", rawValue: "USD", type: "string", value: "USD", typeSource: "upload_batch" },
      { name: "value", rawValue: "129.990", type: "number", value: 129.99, typeSource: "upload_batch" },
      { name: "transaction_id", rawValue: "ORD-12345", type: "string", value: "ORD-12345", typeSource: "upload_batch" },
      {
        name: "items",
        rawValue: "[SYNTHETIC]",
        type: "array",
        typeSource: "upload_batch",
        value: [
          { item_name: "Product A", item_id: "SKU-100", price: 129.99, quantity: 1, "odd key": { nested: [true, null] } },
          { item_id: "SKU-200", coupon: "" },
        ],
      },
    ],
    warnings: [],
  };
}
