/**
 * Typed REST client. Paths are relative: the page is served by the agent, or
 * by Vite which proxies /api to it, so requests are always same-origin.
 * Every response is validated with the shared schemas before use.
 */
import {
  AgentInfoSchema,
  DeleteAllResultSchema,
  DeleteSessionsResultSchema,
  RetentionPreviewSchema,
  RetentionRunResponseSchema,
  RetentionStateSchema,
  type RetentionSettings,
  AnyDebugModeStatusSchema,
  ApiErrorSchema,
  CaptureStatusSchema,
  DebugModeResponseSchema,
  DeviceListingSchema,
  EventDetailSchema,
  EventPageSchema,
  FindingsResponseSchema,
  HealthSchema,
  IosLaunchResultSchema,
  ImportResultSchema,
  RejectedEventListSchema,
  RuleSetListSchema,
  StoredRuleSetSchema,
  SessionDetailSchema,
  SessionDiagnosticListSchema,
  SessionExportSchema,
  SessionListSchema,
  StartCaptureResponseSchema,
  StopCaptureResponseSchema,
  PauseCaptureResponseSchema,
  type IosCaptureMode,
  type MatchMode,
  RunComparisonResponseSchema,
  RunFindingsResponseSchema,
  SavedEventIdsSchema,
  SavedEventListSchema,
  SavedRunListSchema,
  SavedRunResponseSchema,
  SaveEventResponseSchema,
  SequenceListSchema,
  SequenceTestResponseSchema,
  StoredSequenceSchema,
} from "@nexus-mobile/event-engine/protocol";

export type StartCaptureBody =
  | { packageName: string; relaunch: boolean }
  | { platform: "ios"; packageName: string; mode: IosCaptureMode; acknowledgeProductionImpact?: true };

export class ApiError extends Error {
  /** HTTP status; 0 when the agent could not be reached at all. */
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface Parser<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } };
}

/** `token`: the token, or a getter (the page swaps in the new token after an agent restart). */
export function createApi(token: string | (() => string), fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  const currentToken = typeof token === "function" ? token : () => token;
  /** `body`: a value to JSON-encode, or `{ json: text }` to send JSON text as it is (a file the user picked). */
  /**
   * `original`: once the response validates, return it as the agent sent it
   * rather than the schema's output (which lists object keys in schema order).
   * Used where the exact stored JSON matters: the event's JSON view and exports.
   */
  async function call<T>(schema: Parser<T> | null, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, opts: { original?: boolean } = {}): Promise<T> {
    let res: Response;
    const raw = typeof body === "object" && body !== null && "json" in body && typeof (body as { json: unknown }).json === "string" ? (body as { json: string }).json : null;
    try {
      res = await fetchImpl(path, {
        method,
        headers: { authorization: `Bearer ${currentToken()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
        cache: "no-store",
      });
    } catch (e) {
      throw new ApiError(0, "agent_unreachable", `The agent is not reachable (${e instanceof Error ? e.message : String(e)}).`);
    }
    if (res.ok && schema === null) return undefined as T;
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      // Non-JSON body (e.g. a proxy error page): handled below.
    }
    if (!res.ok) {
      const err = ApiErrorSchema.safeParse(json);
      if (err.success) throw new ApiError(res.status, err.data.error.code, err.data.error.message, err.data.error.details);
      // The Vite proxy answers 502/504 when the agent is down.
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        throw new ApiError(0, "agent_unreachable", `The agent is not reachable (HTTP ${res.status}).`);
      }
      throw new ApiError(res.status, "http_error", `HTTP ${res.status} from ${path}`);
    }
    const parsed = (schema as Parser<T>).safeParse(json);
    if (!parsed.success) throw new ApiError(res.status, "invalid_response", `Unexpected response from ${path}: ${parsed.error.message}`);
    return opts.original ? (json as T) : parsed.data;
  }

  const dev = (id: string) => `/api/devices/${encodeURIComponent(id)}`;
  const ses = (id: string) => `/api/sessions/${encodeURIComponent(id)}`;
  const rules = (app: string) => `/api/rules/${encodeURIComponent(app)}`;

  return {
    devices: () => call(DeviceListingSchema, "GET", "/api/devices"),
    captureStatus: () => call(CaptureStatusSchema, "GET", "/api/capture/status"),
    health: () => call(HealthSchema, "GET", "/api/health"),
    sessions: (limit = 200, offset = 0) => call(SessionListSchema, "GET", `/api/sessions?limit=${limit}&offset=${offset}`),
    session: (id: string) => call(SessionDetailSchema, "GET", ses(id)),
    recentEvents: (sessionId: string, limit = 1000) => call(EventPageSchema, "GET", `${ses(sessionId)}/events?order=desc&limit=${limit}`),
    /** Oldest first (device time), as the Session Timeline shows them. */
    eventPage: (sessionId: string, offset: number, limit = 1000) => call(EventPageSchema, "GET", `${ses(sessionId)}/events?order=asc&limit=${limit}&offset=${offset}`),
    eventDetail: (eventId: string) => call(EventDetailSchema, "GET", `/api/events/${encodeURIComponent(eventId)}`, undefined, { original: true }),
    rejectedEvents: (sessionId: string) => call(RejectedEventListSchema, "GET", `${ses(sessionId)}/rejected-events`),
    diagnostics: (sessionId: string) => call(SessionDiagnosticListSchema, "GET", `${ses(sessionId)}/diagnostics`),
    exportSession: (sessionId: string) => call(SessionExportSchema, "GET", `${ses(sessionId)}/export`, undefined, { original: true }),
    /** `fileText`: the export file exactly as read from disk; the agent validates it. */
    importSession: (fileText: string, asCopy: boolean) => call(ImportResultSchema, "POST", `/api/sessions/import${asCopy ? "?as=copy" : ""}`, { json: fileText }),
    /** 409 session_saved (details.saved) if it is a saved run or holds saved events, unless `includeSaved`. */
    deleteSession: (sessionId: string, includeSaved = false) => call<void>(null, "DELETE", `${ses(sessionId)}${includeSaved ? "?includeSaved=true" : ""}`),
    /** All or nothing: 409 session_active (details.activeSessionIds) if one is capturing; 409 session_saved unless `includeSaved`. */
    deleteSessions: (ids: string[], includeSaved = false) => call(DeleteSessionsResultSchema, "POST", "/api/sessions/delete", { ids, includeSaved }),
    // --- saved events and runs (Milestone 12) ---
    savedEvents: (limit = 50, offset = 0) => call(SavedEventListSchema, "GET", `/api/saved-events?limit=${limit}&offset=${offset}`),
    savedEventIds: () => call(SavedEventIdsSchema, "GET", "/api/saved-events/ids"),
    saveEvent: (eventId: string) => call(SaveEventResponseSchema, "PUT", `/api/saved-events/${encodeURIComponent(eventId)}`),
    unsaveEvent: (eventId: string) => call<void>(null, "DELETE", `/api/saved-events/${encodeURIComponent(eventId)}`),
    savedRuns: () => call(SavedRunListSchema, "GET", "/api/saved-runs"),
    /** 409 session_active while capturing, 409 already_saved. */
    createRun: (sessionId: string, name: string) => call(SavedRunResponseSchema, "POST", "/api/saved-runs", { sessionId, name }),
    updateRun: (runId: string, body: { name?: string; baseline?: boolean }) => call(SavedRunResponseSchema, "PATCH", `/api/saved-runs/${encodeURIComponent(runId)}`, body),
    deleteRun: (runId: string) => call<void>(null, "DELETE", `/api/saved-runs/${encodeURIComponent(runId)}`),
    /** Milestone 18: the run's QA as frozen when it was saved. */
    runFindings: (runId: string) => call(RunFindingsResponseSchema, "GET", `/api/saved-runs/${encodeURIComponent(runId)}/findings`),
    compareRuns: (runId: string, baselineId: string, volatile: "ignore" | "include", match: MatchMode = "sequence") =>
      call(
        RunComparisonResponseSchema,
        "GET",
        `/api/saved-runs/${encodeURIComponent(runId)}/compare?against=${encodeURIComponent(baselineId)}&volatile=${volatile}&match=${match}`,
      ),
    // --- sequences (Milestone 17) ---
    /** Newest updated first; one app, or all. */
    sequences: (app?: string | null) => call(SequenceListSchema, "GET", `/api/sequences${app ? `?app=${encodeURIComponent(app)}` : ""}`),
    /** 400 with details.issues when invalid; 409 name_taken. `sequence` may be JSON text from a file (`{ json }` is not used: the agent checks the object). */
    createSequence: (sequence: unknown) => call(StoredSequenceSchema, "POST", "/api/sequences", { sequence }),
    /** 409 sequence_changed when `baseRevision` is stale; 409 name_taken; 400 app_mismatch. */
    updateSequence: (id: string, sequence: unknown, baseRevision: number) => call(StoredSequenceSchema, "PUT", `/api/sequences/${encodeURIComponent(id)}`, { sequence, baseRevision }),
    deleteSequence: (id: string) => call<void>(null, "DELETE", `/api/sequences/${encodeURIComponent(id)}`),
    /** Computed now on the session's stored events. 400 different_apps / window_event_not_found / window_reversed. */
    testSequence: (id: string, sessionId: string, window: { from?: string | null; to?: string | null } = {}) =>
      call(
        SequenceTestResponseSchema,
        "GET",
        `/api/sequences/${encodeURIComponent(id)}/test?session=${encodeURIComponent(sessionId)}${window.from ? `&from=${encodeURIComponent(window.from)}` : ""}${window.to ? `&to=${encodeURIComponent(window.to)}` : ""}`,
      ),
    /** 409 captures_running while any capture runs. */
    deleteAllData: (opts: { includeRuleSets: boolean; includeLogs: boolean }) =>
      call(DeleteAllResultSchema, "POST", "/api/data/delete-all", { confirm: "delete all local data", ...opts }),
    agentInfo: () => call(AgentInfoSchema, "GET", "/api/agent"),
    retention: () => call(RetentionStateSchema, "GET", "/api/settings/retention"),
    saveRetention: (settings: RetentionSettings) => call(RetentionStateSchema, "PUT", "/api/settings/retention", settings),
    /** What a run would delete now: with the saved settings, or with a draft. */
    retentionPreview: (settings?: RetentionSettings) => call(RetentionPreviewSchema, "POST", "/api/retention/preview", settings ? { settings } : {}),
    /** `expectedIds`: the previewed candidates; 409 retention_preview_changed (details.preview) if the plan changed. */
    runRetention: (expectedIds: string[]) => call(RetentionRunResponseSchema, "POST", "/api/retention/run", { expectedIds }),
    /** QA rules of an app; the defaults (`stored: false`) when it has none. */
    rules: (app: string) => call(StoredRuleSetSchema, "GET", rules(app)),
    ruleSets: () => call(RuleSetListSchema, "GET", "/api/rules"),
    /** `baseRevision`: the revision being replaced (null: none saved yet). 409 `rules_changed` if it is stale. */
    saveRules: (app: string, ruleSet: unknown, baseRevision: number | null) => call(StoredRuleSetSchema, "PUT", rules(app), { ruleSet, baseRevision }),
    deleteRules: (app: string) => call<void>(null, "DELETE", rules(app)),
    /** Every QA result of the session, computed by the agent with the app's current rules; `eventId` narrows to one event. */
    findings: (sessionId: string, eventId?: string) =>
      call(FindingsResponseSchema, "GET", `${ses(sessionId)}/findings${eventId ? `?eventId=${encodeURIComponent(eventId)}` : ""}`),
    /** iOS mode "launch_debug" needs acknowledgeProductionImpact, sent only after the user ticked it in the dialog. */
    startCapture: (deviceId: string, body: StartCaptureBody) => call(StartCaptureResponseSchema, "POST", `${dev(deviceId)}/capture/start`, body),
    stopCapture: (deviceId: string) => call(StopCaptureResponseSchema, "POST", `${dev(deviceId)}/capture/stop`, {}),
    /** Milestone 7. 409 not_capturing / already_paused / capture_busy; 404 no_capture. */
    pauseCapture: (deviceId: string) => call(PauseCaptureResponseSchema, "POST", `${dev(deviceId)}/capture/pause`, {}),
    /** 409 not_paused / device_not_ready (the capture stays paused) / capture_busy; 404 no_capture. */
    resumeCapture: (deviceId: string) => call(PauseCaptureResponseSchema, "POST", `${dev(deviceId)}/capture/resume`, {}),
    /** iOS: pass the bundle id to get what the log showed for that app. */
    debugMode: (deviceId: string, bundleId?: string) =>
      call(AnyDebugModeStatusSchema, "GET", `${dev(deviceId)}/debug-mode${bundleId ? `?bundleId=${encodeURIComponent(bundleId)}` : ""}`),
    /** Only call after the user confirmed the production impact in the dialog. */
    enableDebugMode: (deviceId: string, packageName: string, acknowledgeProductionImpact: true) =>
      call(DebugModeResponseSchema, "POST", `${dev(deviceId)}/debug-mode/enable`, { packageName, acknowledgeProductionImpact }),
    disableDebugMode: (deviceId: string) => call(DebugModeResponseSchema, "POST", `${dev(deviceId)}/debug-mode/disable`, {}),
    /** iOS: relaunch with -FIRDebugEnabled. Only after the user ticked both acknowledgements in the dialog. */
    iosEnableDebug: (deviceId: string, bundleId: string, acks: { acknowledgeProductionImpact: true; acknowledgeRelaunch: true }) =>
      call(IosLaunchResultSchema, "POST", `${dev(deviceId)}/debug-mode/enable`, { packageName: bundleId, ...acks }),
    /** iOS: relaunch once with -FIRDebugDisabled (off for that launch only on SDK 12.12.0). */
    iosLaunchDebugOff: (deviceId: string, bundleId: string, acks: { acknowledgeRelaunch: true }) =>
      call(IosLaunchResultSchema, "POST", `${dev(deviceId)}/debug-mode/disable`, { packageName: bundleId, ...acks }),
  };
}

export type Api = ReturnType<typeof createApi>;
