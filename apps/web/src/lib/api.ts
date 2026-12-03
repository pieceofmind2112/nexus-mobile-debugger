/**
 * Typed REST client. Paths are relative: the page is served by the agent, or
 * by Vite which proxies /api to it, so requests are always same-origin.
 * Every response is validated with the shared schemas before use.
 */
import {
  ApiErrorSchema,
  CaptureStatusSchema,
  DebugModeResponseSchema,
  DebugModeStatusSchema,
  DeviceListingSchema,
  EventDetailSchema,
  EventPageSchema,
  FindingsResponseSchema,
  HealthSchema,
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
} from "@ga4md/event-engine/protocol";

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

export function createApi(token: string, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  /** `body`: a value to JSON-encode, or `{ json: text }` to send JSON text as it is (a file the user picked). */
  /**
   * `original`: once the response validates, return it as the agent sent it
   * rather than the schema's output (which lists object keys in schema order).
   * Used where the exact stored JSON matters: the event's JSON view and exports.
   */
  async function call<T>(schema: Parser<T> | null, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, opts: { original?: boolean } = {}): Promise<T> {
    let res: Response;
    const raw = typeof body === "object" && body !== null && "json" in body && typeof (body as { json: unknown }).json === "string" ? (body as { json: string }).json : null;
    try {
      res = await fetchImpl(path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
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
    deleteSession: (sessionId: string) => call<void>(null, "DELETE", ses(sessionId)),
    /** QA rules of an app; the defaults (`stored: false`) when it has none. */
    rules: (app: string) => call(StoredRuleSetSchema, "GET", rules(app)),
    ruleSets: () => call(RuleSetListSchema, "GET", "/api/rules"),
    /** `baseRevision`: the revision being replaced (null: none saved yet). 409 `rules_changed` if it is stale. */
    saveRules: (app: string, ruleSet: unknown, baseRevision: number | null) => call(StoredRuleSetSchema, "PUT", rules(app), { ruleSet, baseRevision }),
    deleteRules: (app: string) => call<void>(null, "DELETE", rules(app)),
    /** Every QA result of the session, computed by the agent with the app's current rules; `eventId` narrows to one event. */
    findings: (sessionId: string, eventId?: string) =>
      call(FindingsResponseSchema, "GET", `${ses(sessionId)}/findings${eventId ? `?eventId=${encodeURIComponent(eventId)}` : ""}`),
    startCapture: (deviceId: string, packageName: string, relaunch: boolean) =>
      call(StartCaptureResponseSchema, "POST", `${dev(deviceId)}/capture/start`, { packageName, relaunch }),
    stopCapture: (deviceId: string) => call(StopCaptureResponseSchema, "POST", `${dev(deviceId)}/capture/stop`, {}),
    debugMode: (deviceId: string) => call(DebugModeStatusSchema, "GET", `${dev(deviceId)}/debug-mode`),
    /** Only call after the user confirmed the production impact in the dialog. */
    enableDebugMode: (deviceId: string, packageName: string, acknowledgeProductionImpact: true) =>
      call(DebugModeResponseSchema, "POST", `${dev(deviceId)}/debug-mode/enable`, { packageName, acknowledgeProductionImpact }),
    disableDebugMode: (deviceId: string) => call(DebugModeResponseSchema, "POST", `${dev(deviceId)}/debug-mode/disable`, {}),
  };
}

export type Api = ReturnType<typeof createApi>;
