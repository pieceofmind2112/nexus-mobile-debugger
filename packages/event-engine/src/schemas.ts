/**
 * Shared, runtime-validated contracts between the capture agent, the event
 * engine and (from Milestone 2) the browser UI.
 */
import { z } from "zod";

export const PlatformSchema = z.enum(["android", "ios"]);
export type Platform = z.infer<typeof PlatformSchema>;

/**
 * "unknown" is the default for values read from human-readable log text:
 * Firebase prints Bundle / NSDictionary text that does not carry types.
 * A type other than "unknown" is only set from a source that states it
 * (the Android upload `batch {}` dump).
 */
/**
 * Version of the NormalizedEvent shape below. Exports carry it; an import
 * refuses versions it does not know. Bump on any incompatible change.
 */
export const EVENT_MODEL_VERSION = 1;

/**
 * Any JSON value. Used for a parameter's typed value so that nested objects
 * and arrays (e.g. ecommerce `items`) stay nested instead of being flattened
 * or stringified (spec §5). No Android parser produces nested values yet: no
 * real capture has contained them (docs/technical-spike.md §2.5).
 */
export const JsonValueSchema = z.json();
export type JsonValue = z.infer<typeof JsonValueSchema>;

/** Nesting depth of a JSON value (a scalar is 0). Iterative, so hostile input cannot overflow the stack. */
export function jsonDepth(v: unknown, limit = Number.POSITIVE_INFINITY): number {
  let max = 0;
  const stack: Array<[unknown, number]> = [[v, 0]];
  while (stack.length > 0) {
    const [x, d] = stack.pop() as [unknown, number];
    if (x === null || typeof x !== "object") continue;
    const depth = d + 1;
    if (depth > max) max = depth;
    if (max > limit) return max;
    for (const c of Array.isArray(x) ? x : Object.values(x)) stack.push([c, depth]);
  }
  return max;
}

export const ParamTypeSchema = z.enum(["string", "integer", "number", "boolean", "null", "object", "array", "unknown"]);
export type ParamType = z.infer<typeof ParamTypeSchema>;

export const ParameterSchema = z.object({
  /** Display name exactly as logged, e.g. `ga_screen`. */
  name: z.string(),
  /** Internal short name when the log shows one, e.g. `_sn`. */
  shortName: z.string().optional(),
  /** The exact value text from the real-time log line. Never coerced, never replaced. */
  rawValue: z.string(),
  type: ParamTypeSchema,
  /**
   * Present only when `type` came from a typed source. Nested values stay
   * nested (objects and arrays); `rawValue` always keeps the logged text.
   */
  value: JsonValueSchema.optional(),
  /** Where `type`/`value` came from. */
  typeSource: z.enum(["log_text", "upload_batch"]),
});
export type Parameter = z.infer<typeof ParameterSchema>;

export const ConfidenceSchema = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const NormalizedEventSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  platform: PlatformSchema,
  device: z.object({ id: z.string(), model: z.string().optional(), osVersion: z.string().optional() }),
  app: z.object({
    packageName: z.string(),
    versionName: z.string().optional(),
    versionCode: z.string().optional(),
    gmpAppId: z.string().optional(),
  }),
  timestamps: z.object({
    /** ISO 8601 with the device's UTC offset, when the log line carries year + zone. */
    device: z.string().nullable(),
    /** Device time exactly as printed. */
    deviceText: z.string(),
    deviceEpochMs: z.number().nullable(),
    /** Host time the raw line was received by the agent. */
    received: z.string(),
  }),
  eventName: z.string(),
  eventShortName: z.string().optional(),
  origin: z.string().optional(),
  /** In logged order. On Android this is Bundle hash order, NOT the app's call order. */
  parameters: z.array(ParameterSchema),
  capture: z.object({
    source: z.literal("firebase_analytics_log"),
    recordKind: z.enum(["logging_event_line", "upload_batch"]),
    parserVersion: z.string(),
    confidence: ConfidenceSchema,
    attribution: z.enum(["service_context", "batch_app_id", "unknown"]),
    /** Raw records this event was parsed from (context lines + the event line). */
    rawRecordIds: z.array(z.number().int()),
    /** Raw records of an upload batch dump that supplied parameter types. */
    typedFromRawRecordIds: z.array(z.number().int()).optional(),
    /** `timestamp_millis` of the matching upload batch event, when one was matched. */
    batchTimestampMillis: z.number().optional(),
  }),
  warnings: z.array(z.string()),
});
export type NormalizedEvent = z.infer<typeof NormalizedEventSchema>;

export const DiagnosticSeveritySchema = z.enum(["info", "warning", "error"]);

export const DiagnosticSchema = z.object({
  code: z.string(),
  severity: DiagnosticSeveritySchema,
  message: z.string(),
  rawRecordIds: z.array(z.number().int()),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

export const DeviceStateSchema = z.enum(["connected", "unauthorized", "offline", "unknown"]);
export type DeviceState = z.infer<typeof DeviceStateSchema>;

export const DeviceInfoSchema = z.object({
  id: z.string(),
  platform: PlatformSchema,
  state: DeviceStateSchema,
  /** The state word exactly as the platform tool printed it (e.g. adb's `device`). */
  rawState: z.string(),
  model: z.string().optional(),
  osVersion: z.string().optional(),
});
export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;

/** Android package / iOS bundle id. Also guards every value passed to `adb shell`. */
export const AppIdentifierSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/, "must be a package name such as com.example.app");
