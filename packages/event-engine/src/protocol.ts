/**
 * Wire contract between the capture agent and the browser UI (spec §9):
 * REST response shapes the UI reads, and the typed, versioned WebSocket
 * messages. Browser-safe: imports nothing from Node.
 *
 * The UI imports this module as `@ga4md/event-engine/protocol` and validates
 * every message and response with these schemas before using it.
 */
import { z } from "zod";
import { DeviceInfoSchema, DiagnosticSeveritySchema, NormalizedEventSchema } from "./schemas.ts";

/** The UI imports only this module; these come along so it never needs the parser entry point. */
export { NormalizedEventSchema, AppIdentifierSchema } from "./schemas.ts";
export type { DeviceInfo, NormalizedEvent, Parameter, ParamType } from "./schemas.ts";

/** Bump on any incompatible change to AgentMessage. The UI refuses versions it does not know. */
export const PROTOCOL_VERSION = 1;
export const WS_PATH = "/api/ws";
/** Subprotocol the browser offers and the agent echoes. */
export const WS_SUBPROTOCOL = `ga4md.v${PROTOCOL_VERSION}`;
/**
 * Browsers cannot set an Authorization header on a WebSocket, so the token
 * travels as a second offered subprotocol, `ga4md.token.<token>`. The agent
 * never echoes it back.
 */
export const WS_TOKEN_PROTOCOL_PREFIX = "ga4md.token.";
export { TOKEN_META_NAME, injectTokenMeta } from "./token-meta.ts";

// --- capture lifecycle --------------------------------------------------------

export const SessionStatusSchema = z.enum([
  "starting",
  "running",
  "device_disconnected",
  "restarting",
  "stopping",
  "stopped",
  "failed",
  "aborted",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;
export const ACTIVE_SESSION_STATUSES: readonly SessionStatus[] = ["starting", "running", "device_disconnected", "restarting", "stopping"];

export const IngestCountsSchema = z.object({
  rawLines: z.number().int(),
  events: z.number().int(),
  rejected: z.number().int(),
  diagnostics: z.number().int(),
  /** Events the Play services process logged for other apps; kept raw only. */
  otherAppEvents: z.number().int(),
  typedUpgrades: z.number().int(),
  lastEventName: z.string().nullable(),
  lastEventAt: z.string().nullable(),
});
export type IngestCounts = z.infer<typeof IngestCountsSchema>;

export const CaptureStatusInfoSchema = z.object({
  sessionId: z.string(),
  deviceId: z.string(),
  packageName: z.string(),
  state: SessionStatusSchema,
  startedAt: z.string(),
  collectorPid: z.number().int().nullable(),
  collectorCommand: z.array(z.string()),
  restarts: z.number().int(),
  duplicatesDropped: z.number().int(),
  lastError: z.string().nullable(),
  stderrTail: z.string(),
  counts: IngestCountsSchema,
});
export type CaptureStatusInfo = z.infer<typeof CaptureStatusInfoSchema>;

export const PendingCleanupSchema = z.object({
  sessionId: z.string(),
  deviceId: z.string(),
  reason: z.string(),
  manualCommands: z.array(z.string()),
});
export type PendingCleanup = z.infer<typeof PendingCleanupSchema>;

/** `GET /api/capture/status`, and the `capture.status` message payload. */
export const CaptureStatusSchema = z.object({
  captures: z.array(CaptureStatusInfoSchema),
  /** The last capture that ended on each device since the agent started (stopped, failed or aborted). */
  ended: z.array(CaptureStatusInfoSchema),
  pendingCleanups: z.array(PendingCleanupSchema),
});
export type CaptureStatus = z.infer<typeof CaptureStatusSchema>;

export const StopReportSchema = z.object({
  sessionId: z.string(),
  status: SessionStatusSchema,
  reason: z.string(),
  logTags: z.object({
    restored: z.boolean(),
    after: z.record(z.string(), z.string()).nullable(),
    cleanupPending: z.boolean(),
    manualCommands: z.array(z.string()).optional(),
  }),
  debugMode: z.object({ value: z.string().nullable(), enabled: z.boolean(), warning: z.string().optional() }),
  counts: IngestCountsSchema,
});
export type StopReport = z.infer<typeof StopReportSchema>;

/** `POST /api/devices/:id/capture/start` (201). */
export const StartCaptureResponseSchema = z.object({ capture: CaptureStatusInfoSchema });
/** `POST /api/devices/:id/capture/stop`. */
export const StopCaptureResponseSchema = z.object({ stopped: StopReportSchema });

// --- devices ------------------------------------------------------------------

export const DeviceListStatusSchema = z.enum(["adb_missing", "adb_error", "no_device", "ok"]);
export type DeviceListStatus = z.infer<typeof DeviceListStatusSchema>;

export const AdbAvailabilitySchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(true), path: z.string(), version: z.string() }),
  z.object({ available: z.literal(false), error: z.string() }),
]);
export type AdbAvailability = z.infer<typeof AdbAvailabilitySchema>;

export const DeviceCaptureRefSchema = z.object({ sessionId: z.string(), packageName: z.string(), state: SessionStatusSchema });

export const ListedDeviceSchema = DeviceInfoSchema.extend({ capture: DeviceCaptureRefSchema.nullable() });
export type ListedDevice = z.infer<typeof ListedDeviceSchema>;

/** `GET /api/devices`, and the `devices.updated` message payload. */
export const DeviceListingSchema = z.object({
  status: DeviceListStatusSchema,
  adb: AdbAvailabilitySchema,
  devices: z.array(ListedDeviceSchema),
  message: z.string().optional(),
});
export type DeviceListing = z.infer<typeof DeviceListingSchema>;

/** `GET /api/devices/:id/debug-mode` (and the enable/disable responses' `debugMode`). */
export const DebugModeStatusSchema = z.object({
  property: z.string(),
  value: z.string(),
  /** Package the device has debug mode on for; null when it is off. */
  enabledFor: z.string().nullable(),
  description: z.string(),
});
export type DebugModeStatus = z.infer<typeof DebugModeStatusSchema>;
/** `POST /api/devices/:id/debug-mode/enable` and `/disable`. */
export const DebugModeResponseSchema = z.object({ debugMode: DebugModeStatusSchema });

// --- sessions and events --------------------------------------------------------

/** The fields of a `/api/sessions` entry the UI relies on; the agent sends more. */
export const SessionSummarySchema = z
  .object({
    id: z.string(),
    device_id: z.string(),
    platform: z.string(),
    app_identifier: z.string(),
    started_at: z.string(),
    ended_at: z.string().nullable(),
    status: SessionStatusSchema,
  })
  .loose();
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const SessionListSchema = z.object({ sessions: z.array(SessionSummarySchema) });

/** `GET /api/sessions/:id/events`. `total` counts every stored event matching the same name filter. */
export const EventPageSchema = z.object({
  events: z.array(NormalizedEventSchema),
  limit: z.number().int(),
  offset: z.number().int(),
  order: z.enum(["asc", "desc"]),
  total: z.number().int(),
});
export type EventPage = z.infer<typeof EventPageSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorSchema>;

// --- WebSocket messages ---------------------------------------------------------------

export const HelloSchema = z.object({
  protocolVersion: z.number().int(),
  agentVersion: z.string(),
  agentStartedAt: z.string(),
});

/** A parser or agent diagnostic with severity warning or error, after it was stored. */
export const AgentDiagnosticSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  source: z.enum(["parser", "agent"]),
  code: z.string(),
  severity: DiagnosticSeveritySchema,
  message: z.string(),
  rawRecordIds: z.array(z.number().int()),
  at: z.string(),
});
export type AgentDiagnostic = z.infer<typeof AgentDiagnosticSchema>;

export const AgentErrorSchema = z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() });
export type AgentError = z.infer<typeof AgentErrorSchema>;

function message<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({
    v: z.literal(PROTOCOL_VERSION),
    /** Increases by one per message on a connection; starts at 0 with `hello`. */
    seq: z.number().int().nonnegative(),
    at: z.string(),
    type: z.literal(type),
    payload,
  });
}

export const AgentMessageSchema = z.discriminatedUnion("type", [
  /** Always the first message on a connection. */
  message("hello", HelloSchema),
  /** Sent when the adb device list changes (polled only while a browser is connected). */
  message("devices.updated", DeviceListingSchema),
  /** Sent on every capture state change, and at most once a second while counts change. */
  message("capture.status", CaptureStatusSchema),
  /** Sent after the event row is committed: GET /api/events/:id can already read it. */
  message("event.created", NormalizedEventSchema),
  /** A stored event changed (upload-batch types applied). Replaces the event with the same id. */
  message("event.updated", NormalizedEventSchema),
  message("parser.warning", AgentDiagnosticSchema),
  message("agent.error", AgentErrorSchema),
]);
export type AgentMessage = z.infer<typeof AgentMessageSchema>;
export type AgentMessageType = AgentMessage["type"];
export type AgentPayload<T extends AgentMessageType> = Extract<AgentMessage, { type: T }>["payload"];
/** A message before the agent adds the envelope (`v`, `seq`, `at`). */
export type AgentNotification = { [T in AgentMessageType]: { type: T; payload: AgentPayload<T> } }[AgentMessageType];

/**
 * Checks the version before the shape, so a UI talking to a newer agent can
 * say "protocol mismatch" instead of "invalid message".
 */
export function parseAgentMessage(
  data: unknown,
): { ok: true; message: AgentMessage } | { ok: false; reason: "not_json" | "version_mismatch" | "invalid"; detail: string } {
  let obj: unknown = data;
  if (typeof data === "string") {
    try {
      obj = JSON.parse(data);
    } catch {
      return { ok: false, reason: "not_json", detail: "message is not JSON" };
    }
  }
  const v = typeof obj === "object" && obj !== null ? (obj as { v?: unknown }).v : undefined;
  if (v !== PROTOCOL_VERSION) {
    return { ok: false, reason: "version_mismatch", detail: `agent sent protocol version ${String(v)}; this UI speaks version ${PROTOCOL_VERSION}` };
  }
  const r = AgentMessageSchema.safeParse(obj);
  if (!r.success) return { ok: false, reason: "invalid", detail: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  return { ok: true, message: r.data };
}
