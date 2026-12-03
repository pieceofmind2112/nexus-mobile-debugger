import type { NormalizedEvent, Parameter } from "../schemas.ts";
import type { ParsedParam } from "./bundle.ts";
import type { AndroidParsedEvent } from "./parser.ts";

export interface NormalizeContext {
  id: string;
  sessionId: string;
  device: NormalizedEvent["device"];
  app: { packageName: string; versionName?: string; versionCode?: string };
  receivedAt: string;
  parserVersion: string;
}

export function toParameter(p: ParsedParam, typeSource: Parameter["typeSource"]): Parameter {
  const out: Parameter = { name: p.name, rawValue: p.raw, type: p.type, typeSource };
  if (p.shortName !== undefined) out.shortName = p.shortName;
  if (p.value !== undefined) out.value = p.value;
  return out;
}

/** Maps a parsed Android event to the canonical model (spec §5). */
export function normalizeAndroidEvent(e: AndroidParsedEvent, ctx: NormalizeContext): NormalizedEvent {
  const typeSource = e.source === "upload_batch" ? "upload_batch" : "log_text";
  const ev: NormalizedEvent = {
    id: ctx.id,
    sessionId: ctx.sessionId,
    platform: "android",
    device: ctx.device,
    app: { ...ctx.app, ...(e.gmpAppId ? { gmpAppId: e.gmpAppId } : {}) },
    timestamps: {
      device: e.deviceIso,
      deviceText: e.zone ? `${e.timestamp} ${e.zone}` : e.timestamp,
      deviceEpochMs: e.deviceEpochMs,
      received: ctx.receivedAt,
    },
    eventName: e.eventName,
    parameters: e.params.map((p) => toParameter(p, typeSource)),
    capture: {
      source: "firebase_analytics_log",
      recordKind: e.source,
      parserVersion: ctx.parserVersion,
      confidence: e.confidence,
      attribution: e.attribution,
      rawRecordIds: e.rawIds,
    },
    warnings: [...e.warnings],
  };
  if (e.shortName !== undefined) ev.eventShortName = e.shortName;
  if (e.origin !== undefined) ev.origin = e.origin;
  if (e.timestampMillis !== undefined) ev.capture.batchTimestampMillis = e.timestampMillis;
  return ev;
}
