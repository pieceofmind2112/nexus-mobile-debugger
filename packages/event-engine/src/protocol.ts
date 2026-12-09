/**
 * Wire contract between the capture agent and the browser UI (spec §9):
 * REST response shapes the UI reads, and the typed, versioned WebSocket
 * messages. Browser-safe: imports nothing from Node.
 *
 * The UI imports this module as `@nexus-mobile/event-engine/protocol` and validates
 * every message and response with these schemas before using it.
 */
import { z } from "zod";
import { EvidenceLineSchema, QaResultSchema, QaSummarySchema } from "./export-format.ts";
import { SessionsDeletedSchema } from "./data-management.ts";
import { RuleSetSchema } from "./qa/rules.ts";
import { SavedRunSchema, SessionRunRefSchema } from "./saved.ts";
import { SequencesChangedSchema } from "./sequences.ts";
import { DeviceInfoSchema, DiagnosticSeveritySchema, NormalizedEventSchema } from "./schemas.ts";

/** The UI imports only this module; these come along so it never needs the parser entry point. */
export { NormalizedEventSchema, AppIdentifierSchema, AndroidPackageSchema, IosBundleIdSchema, EVENT_MODEL_VERSION, JsonValueSchema, jsonDepth } from "./schemas.ts";
export type { DeviceInfo, JsonValue, NormalizedEvent, Parameter, ParamType, Platform } from "./schemas.ts";
export * from "./export-format.ts";
export * from "./redact.ts";
export * from "./data-management.ts";
export * from "./qa/rules.ts";
export * from "./qa/evaluate.ts";
export * from "./compare.ts";
export * from "./saved.ts";
export * from "./sequences.ts";

/** Bump on any incompatible change to AgentMessage. The UI refuses versions it does not know. */
export const PROTOCOL_VERSION = 1;
export const WS_PATH = "/api/ws";
/** Subprotocol the browser offers and the agent echoes. */
export const WS_SUBPROTOCOL = `nexus-mobile.v${PROTOCOL_VERSION}`;
/**
 * Browsers cannot set an Authorization header on a WebSocket, so the token
 * travels as a second offered subprotocol, `nexus-mobile.token.<token>`. The
 * agent never echoes it back.
 */
export const WS_TOKEN_PROTOCOL_PREFIX = "nexus-mobile.token.";

/**
 * The agent's choice among the offered subprotocols: WS_SUBPROTOCOL and the
 * token offered with it, or null when either is missing.
 */
export function pickWsProtocol(offered: Iterable<string>): { protocol: string; token: string } | null {
  const list = [...offered].map((p) => p.trim());
  const token = list.find((p) => p.startsWith(WS_TOKEN_PROTOCOL_PREFIX))?.slice(WS_TOKEN_PROTOCOL_PREFIX.length);
  return list.includes(WS_SUBPROTOCOL) && token !== undefined ? { protocol: WS_SUBPROTOCOL, token } : null;
}

/** The name `GET /api/health` answers with. */
export const AGENT_HEALTH_NAME = "nexus-mobile-agent";
export { TOKEN_META_NAME, injectTokenMeta } from "./token-meta.ts";

/** `GET /api/health` (no token needed). */
export const HealthSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  protocolVersion: z.number().int(),
  parserVersions: z.object({ android: z.string(), ios: z.string() }),
  startedAt: z.string(),
});
export type Health = z.infer<typeof HealthSchema>;

// --- capture lifecycle --------------------------------------------------------

export const SessionStatusSchema = z.enum([
  "starting",
  "running",
  "device_disconnected",
  "restarting",
  /** Milestone 7: the user paused the capture. The collector is stopped; the session stays open until resumed or stopped. */
  "paused",
  "stopping",
  "stopped",
  "failed",
  "aborted",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;
export const ACTIVE_SESSION_STATUSES: readonly SessionStatus[] = ["starting", "running", "device_disconnected", "restarting", "paused", "stopping"];

/**
 * One pause of a capture (Milestone 7), on the host clock. Nothing the device
 * logged between `startedAt` and `endedAt` is in the session. `endedAt` is
 * null while the capture is still paused.
 *  resumed: the user resumed the capture;
 *  stopped: the capture was stopped while paused;
 *  agent_exited_without_stopping: the agent crashed or was killed while paused
 *  (restart recovery closed it at the session's recovered end time).
 */
export const PauseIntervalSchema = z.object({
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  endReason: z.enum(["resumed", "stopped", "agent_exited_without_stopping"]).nullable(),
});
export type PauseInterval = z.infer<typeof PauseIntervalSchema>;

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
  /** iOS: parsed events whose pid is not resolved to an app yet (held, not stored). */
  pendingAttribution: z.number().int().optional(),
  /** iOS: stored events whose app could not be resolved (attribution `ambiguous`). */
  ambiguousEvents: z.number().int().optional(),
});
export type IngestCounts = z.infer<typeof IngestCountsSchema>;

/** One app process (pid) seen in an iOS capture, and what the agent knows about it. */
export const IosProcessInfoSchema = z.object({
  pid: z.number().int(),
  processName: z.string(),
  /** Bundle id the pid resolved to; null while pending, ambiguous or unresolvable. */
  bundleId: z.string().nullable(),
  executable: z.string().nullable(),
  /**
   * launch_pid: the agent launched it with devicectl. pid_process_list: resolved
   * via devicectl. pending: not resolved yet. ambiguous: could not be resolved
   * (devicectl unavailable, or the process exited first).
   */
  attribution: z.enum(["launch_pid", "pid_process_list", "pending", "ambiguous"]),
  isTarget: z.boolean().nullable(),
  /** Saw the SDK start in this pid (I-ACS023007). */
  started: z.boolean(),
  /** From I-ACS023008 / I-ACS023009; null when the SDK has not said. */
  debugLogging: z.boolean().nullable(),
  /** Events were marked debug + real-time (I-ACS023073). */
  debugModeMarked: z.boolean(),
  sdkVersion: z.string(),
  firstSeenAt: z.string(),
});
export type IosProcessInfo = z.infer<typeof IosProcessInfoSchema>;

export const IosCaptureModeSchema = z.enum(["stream", "launch_debug"]);
export type IosCaptureMode = z.infer<typeof IosCaptureModeSchema>;

/**
 * What the log says about Firebase debug mode for the target app. iOS has no
 * device setting to read: this is only ever what the SDK printed.
 *  on: the target's latest launch logged debug logging on or marked events debug.
 *  off: the target's latest launch said debug logging is off (no events will appear).
 *  unknown: no launch of the target has been seen in this capture yet.
 */
export const IosObservedDebugSchema = z.object({
  state: z.enum(["on", "off", "unknown"]),
  pid: z.number().int().nullable(),
  detail: z.string(),
  /** When this was observed (host time). */
  at: z.string().nullable(),
});
export type IosObservedDebug = z.infer<typeof IosObservedDebugSchema>;

export const IosCaptureInfoSchema = z.object({
  mode: IosCaptureModeSchema,
  processes: z.array(IosProcessInfoSchema),
  debug: IosObservedDebugSchema,
  /** devicectl could be used for attribution (otherwise every event is `ambiguous`). */
  devicectlAvailable: z.boolean(),
  /** Times the relay connection was lost and re-opened; records logged in between are not recoverable. */
  gaps: z.number().int(),
  /** pid devicectl launched (launch_debug), if any. */
  launchedPid: z.number().int().nullable(),
});
export type IosCaptureInfo = z.infer<typeof IosCaptureInfoSchema>;

export const CaptureStatusInfoSchema = z.object({
  /** Absent from older agents: android. */
  platform: z.enum(["android", "ios"]).optional(),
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
  /** iOS captures only. */
  ios: IosCaptureInfoSchema.optional(),
  /** Milestone 7: every pause of this capture, oldest first. Absent from older agents. */
  pauses: z.array(PauseIntervalSchema).optional(),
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
  /**
   * Android: the log tag restore. iOS: `notApplicable: true` (with restored
   * false, after null): an iOS capture sets nothing on the device.
   */
  logTags: z.object({
    restored: z.boolean(),
    after: z.record(z.string(), z.string()).nullable(),
    cleanupPending: z.boolean(),
    manualCommands: z.array(z.string()).optional(),
    notApplicable: z.literal(true).optional(),
    /**
     * Milestone 15, Android: the tags were already VERBOSE when this capture
     * started (another capture may be using the phone), so Stop left them on.
     * `restored` and `cleanupPending` are false; `manualCommands` empty them by hand.
     */
    keptVerbose: z.boolean().optional(),
  }),
  /**
   * Android: the debug.firebase.analytics.app property. iOS: `value` is null and
   * `enabled` is what the log last showed for the target app (it persists in the app).
   */
  debugMode: z.object({ value: z.string().nullable(), enabled: z.boolean(), warning: z.string().optional() }),
  ios: z.object({ debug: IosObservedDebugSchema, collectorStillRunning: z.boolean() }).optional(),
  counts: IngestCountsSchema,
});
export type StopReport = z.infer<typeof StopReportSchema>;

/** `POST /api/devices/:id/capture/start` (201). */
export const StartCaptureResponseSchema = z.object({ capture: CaptureStatusInfoSchema });
/** `POST /api/devices/:id/capture/stop`. */
export const StopCaptureResponseSchema = z.object({ stopped: StopReportSchema });
/** `POST /api/devices/:id/capture/pause` and `/resume` (Milestone 7): the capture after the change. */
export const PauseCaptureResponseSchema = z.object({ capture: CaptureStatusInfoSchema });

// --- devices ------------------------------------------------------------------

export const DeviceListStatusSchema = z.enum(["adb_missing", "adb_error", "no_device", "ok"]);

/** How the agent runs devicectl (never by changing xcode-select). */
export const DevicectlAvailabilitySchema = z.object({
  available: z.boolean(),
  /** DEVELOPER_DIR the agent sets for devicectl only; null when xcrun finds it without one. */
  developerDir: z.string().nullable(),
  /** env: NEXUS_MOBILE_DEVELOPER_DIR / DEVELOPER_DIR; xcode_select: the active developer directory works; fallback: /Applications/Xcode.app because xcode-select points at the Command Line Tools. */
  how: z.enum(["env", "xcode_select", "fallback", "none"]),
  xcodeSelectPath: z.string().nullable(),
  version: z.string().nullable(),
  explanation: z.string(),
});
export type DevicectlAvailability = z.infer<typeof DevicectlAvailabilitySchema>;

export const IosToolsSchema = z.object({
  /** libimobiledevice tools: path, or null when not found. */
  idevicesyslog: z.string().nullable(),
  ideviceId: z.string().nullable(),
  idevicepair: z.string().nullable(),
  ideviceinfo: z.string().nullable(),
  version: z.string().nullable(),
});
export type IosTools = z.infer<typeof IosToolsSchema>;

export const IosListingSchema = z.object({
  status: z.enum(["tools_missing", "error", "no_device", "ok"]),
  tools: IosToolsSchema,
  devicectl: DevicectlAvailabilitySchema,
  message: z.string().optional(),
});
export type IosListing = z.infer<typeof IosListingSchema>;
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
  /** iOS tooling and its status (devices are in `devices`, with platform "ios"). Absent from older agents. */
  ios: IosListingSchema.optional(),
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

/**
 * `GET /api/devices/:id/debug-mode?bundleId=` for an iOS device. There is no
 * device setting to read: `observed` is what the SDK printed in the latest
 * capture of that app on this device.
 */
export const IosDebugModeStatusSchema = z.object({
  platform: z.literal("ios"),
  bundleId: z.string().nullable(),
  observed: IosObservedDebugSchema,
  /** Relaunching needs devicectl and Developer Mode. */
  canLaunch: z.boolean(),
  cannotLaunchReason: z.string().nullable(),
  description: z.string(),
  /** The exact commands the agent runs (shown to the user). */
  commands: z.object({ enable: z.array(z.string()), disableOnce: z.array(z.string()) }),
});
export type IosDebugModeStatus = z.infer<typeof IosDebugModeStatusSchema>;
/** What `GET /api/devices/:id/debug-mode` returns for either platform. */
export const AnyDebugModeStatusSchema = z.union([IosDebugModeStatusSchema, DebugModeStatusSchema]);
export type AnyDebugModeStatus = z.infer<typeof AnyDebugModeStatusSchema>;
export const isIosDebugStatus = (s: AnyDebugModeStatus | null | undefined): s is IosDebugModeStatus => !!s && "platform" in s && s.platform === "ios";

/**
 * `POST /api/devices/:id/debug-mode/enable` (relaunch with -FIRDebugEnabled) and
 * `/disable` (relaunch once with -FIRDebugDisabled) on iOS.
 */
export const IosLaunchResultSchema = z.object({
  launch: z.object({
    bundleId: z.string(),
    argument: z.enum(["-FIRDebugEnabled", "-FIRDebugDisabled"]),
    pid: z.number().int().nullable(),
    executable: z.string().nullable(),
    command: z.array(z.string()),
    output: z.string(),
  }),
  debugMode: IosDebugModeStatusSchema,
});
export type IosLaunchResult = z.infer<typeof IosLaunchResultSchema>;

// --- sessions and events --------------------------------------------------------

/** A `/api/sessions` entry. The agent sends the full session row; these are the fields the UI relies on. */
export const SessionSummarySchema = z
  .object({
    id: z.string(),
    device_id: z.string(),
    platform: z.string(),
    app_identifier: z.string(),
    app_version: z.string().nullable(),
    app_version_code: z.string().nullable(),
    started_at: z.string(),
    ended_at: z.string().nullable(),
    status: SessionStatusSchema,
    end_reason: z.string().nullable(),
    parser_version: z.string(),
    collector_command: z.array(z.string()),
    /** From the agent's `devices` table; null when it never recorded them. */
    device_model: z.string().nullable(),
    device_os_version: z.string().nullable(),
    event_count: z.number().int(),
    rejected_count: z.number().int(),
    raw_count: z.number().int(),
    diagnostic_count: z.number().int(),
    /** Set when the session was reopened from an export file. */
    imported_at: z.string().nullable(),
    /** iOS (Milestone 5): "stream" or "launch_debug"; null for Android. Optional for older agents. */
    capture_mode: IosCaptureModeSchema.nullable().optional(),
    /** iOS: tool versions, devicectl id, Developer Mode, clock used for year/zone inference. */
    platform_details: z.record(z.string(), z.unknown()).nullable().optional(),
    /** Milestone 7: the session's pauses, oldest first. Absent from older agents. */
    pauses: z.array(PauseIntervalSchema).optional(),
    /** Milestone 12: the saved run this session is (null: not a run), and how many of its events are saved. */
    saved_run: SessionRunRefSchema.nullable().optional(),
    saved_event_count: z.number().int().optional(),
  })
  .loose();
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

/** `GET /api/sessions?limit&offset`: newest first. `total` counts every stored session. */
export const SessionListSchema = z.object({
  sessions: z.array(SessionSummarySchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type SessionList = z.infer<typeof SessionListSchema>;

/** `GET /api/saved-runs` (Milestone 12): newest saved first, each with its session's listing row. */
export const SavedRunListSchema = z.object({ runs: z.array(SavedRunSchema.extend({ session: SessionSummarySchema })) });
export type SavedRunWithSession = z.infer<typeof SavedRunListSchema>["runs"][number];

/** `GET /api/sessions/:id`. */
export const SessionDetailSchema = z.object({
  session: SessionSummarySchema.extend({ rawRecordStatus: z.record(z.string(), z.number().int()), eventCount: z.number().int() }),
});
export type SessionDetail = z.infer<typeof SessionDetailSchema>["session"];

/** `GET /api/events/:id`: the stored event and the raw log lines it was read from. */
export const EventDetailSchema = z.object({
  event: NormalizedEventSchema,
  evidence: z.array(EvidenceLineSchema),
  /** Milestone 12: when the event was saved (bookmarked); null when not. Absent from older agents. */
  savedAt: z.string().nullable().optional(),
});
export type EventDetail = z.infer<typeof EventDetailSchema>;

/** An event the SDK itself refused (e.g. an invalid name), with its raw lines. */
export const RejectedEventSchema = z.object({
  id: z.string(),
  capture_session_id: z.string(),
  event_name: z.string(),
  reason: z.string(),
  app_identifier: z.string(),
  device_timestamp: z.string().nullable(),
  device_epoch_ms: z.number().nullable(),
  received_timestamp: z.string(),
  parser_version: z.string(),
  evidence: z.array(z.object({ rawRecordId: z.number().int(), rawText: z.string() })),
});
export type RejectedEvent = z.infer<typeof RejectedEventSchema>;
/** `GET /api/sessions/:id/rejected-events`. */
export const RejectedEventListSchema = z.object({ rejectedEvents: z.array(RejectedEventSchema) });

/** A stored parser or agent diagnostic, any severity. */
export const SessionDiagnosticSchema = z.object({
  id: z.string(),
  capture_session_id: z.string(),
  source: z.enum(["parser", "agent"]),
  code: z.string(),
  severity: DiagnosticSeveritySchema,
  message: z.string(),
  created_at: z.string(),
  rawRecordIds: z.array(z.number().int()),
});
export type SessionDiagnostic = z.infer<typeof SessionDiagnosticSchema>;
/** `GET /api/sessions/:id/diagnostics`. */
export const SessionDiagnosticListSchema = z.object({ diagnostics: z.array(SessionDiagnosticSchema) });

/** `POST /api/sessions/import` (201). */
export const ImportResultSchema = z.object({
  session: SessionSummarySchema,
  imported: z.object({ rawRecords: z.number().int(), events: z.number().int(), rejectedEvents: z.number().int(), diagnostics: z.number().int() }),
  /** `?as=copy`: the session, events, rejected events and diagnostics got new ids. */
  copy: z.boolean(),
  /** Raw record ids in the file were taken, so all of them got new ids and every reference was rewritten. */
  rawIdsRemapped: z.boolean(),
  /** The file held a capture that was still running when exported; it is stored as ended. */
  statusChanged: z.object({ from: z.string(), to: z.string() }).nullable(),
  /** Whether the file says it was redacted. */
  redacted: z.boolean(),
  /**
   * The file's QA section (formatVersion 2), if any. It was validated but not
   * stored: findings are always recomputed with this machine's rules.
   */
  qaInFile: z.object({ findings: z.number().int(), engineVersion: z.string(), ruleSetRevision: z.number().int().nullable() }).nullable(),
});
export type ImportResult = z.infer<typeof ImportResultSchema>;

/** `GET /api/sessions/:id/events`. `total` counts every stored event matching the same name filter. */
export const EventPageSchema = z.object({
  events: z.array(NormalizedEventSchema),
  limit: z.number().int(),
  offset: z.number().int(),
  order: z.enum(["asc", "desc"]),
  total: z.number().int(),
});
export type EventPage = z.infer<typeof EventPageSchema>;

// --- QA rules (Milestone 4) -------------------------------------------------------

/**
 * `GET /api/rules/:app` and the `PUT` answer. `stored: false` with
 * `revision: null`: the app has no saved rules and these are the defaults.
 */
export const StoredRuleSetSchema = z.object({
  ruleSet: RuleSetSchema,
  stored: z.boolean(),
  revision: z.number().int().min(1).nullable(),
  updatedAt: z.string().nullable(),
});
export type StoredRuleSet = z.infer<typeof StoredRuleSetSchema>;

/** `GET /api/rules`: apps that have saved rules. */
export const RuleSetListSchema = z.object({
  ruleSets: z.array(
    z.object({ appIdentifier: z.string(), revision: z.number().int(), updatedAt: z.string(), eventRules: z.number().int() }),
  ),
});
export type RuleSetList = z.infer<typeof RuleSetListSchema>;

/**
 * `PUT /api/rules/:app` body. `baseRevision`: the revision being replaced
 * (null when the app has no saved rules yet). A stale one gets 409
 * `rules_changed`, so two editors cannot silently overwrite each other.
 */
export const PutRuleSetBodySchema = z.object({ ruleSet: z.unknown(), baseRevision: z.number().int().min(1).nullable() }).strict();

/** `GET /api/sessions/:id/findings`: every result (passes included), computed now with the app's current rules. */
export const FindingsResponseSchema = z.object({
  sessionId: z.string(),
  appIdentifier: z.string(),
  engineVersion: z.string(),
  ruleSetStored: z.boolean(),
  ruleSetRevision: z.number().int().nullable(),
  /** Events the results were computed over (the whole session). */
  eventCount: z.number().int(),
  summary: QaSummarySchema,
  results: z.array(QaResultSchema),
});
export type FindingsResponse = z.infer<typeof FindingsResponseSchema>;

export const RulesUpdatedSchema = z.object({
  appIdentifier: z.string(),
  /** null after a delete (the app is back on the defaults). */
  revision: z.number().int().nullable(),
  updatedAt: z.string(),
  deleted: z.boolean(),
});
export type RulesUpdated = z.infer<typeof RulesUpdatedSchema>;

/** Milestone 15: what is saved after a change (the totals, not the change itself). */
export const SavedChangedSchema = z.object({
  /** Saved events, all apps. */
  events: z.number().int().nonnegative(),
  /** Saved runs, all apps. */
  runs: z.number().int().nonnegative(),
});
export type SavedChanged = z.infer<typeof SavedChangedSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorSchema>;

// --- WebSocket messages ---------------------------------------------------------------

/** A session the agent closed at start because a previous agent process left it active (crash or kill -9). */
export const RecoveredSessionSchema = z.object({
  sessionId: z.string(),
  deviceId: z.string(),
  platform: z.string(),
  previousStatus: z.string(),
  endedAt: z.string(),
  endReason: z.string(),
});
export type RecoveredSession = z.infer<typeof RecoveredSessionSchema>;

export const HelloSchema = z.object({
  protocolVersion: z.number().int(),
  agentVersion: z.string(),
  agentStartedAt: z.string(),
  /** Sessions closed when this agent started (Milestone 6). Absent from older agents. */
  recoveredSessions: z.array(RecoveredSessionSchema).optional(),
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
  /** Sessions were deleted (one, several, by retention, or all). Pages drop them and re-read their lists. */
  message("sessions.deleted", SessionsDeletedSchema),
  /** A rule set was saved or deleted. Clients re-read it and recompute findings. */
  message("rules.updated", RulesUpdatedSchema),
  /**
   * Milestone 15: something saved changed (an event saved or unsaved; a run saved,
   * renamed, made or unmade the baseline, or removed; sessions deleted with saved
   * items in them). One per request. Pages re-read their saved state.
   */
  message("saved.changed", SavedChangedSchema),
  /** Milestone 17: a sequence of this app was created, changed or deleted (one per request). Pages re-read. */
  message("sequences.changed", SequencesChangedSchema),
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
