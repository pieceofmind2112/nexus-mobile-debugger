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
  EventPageSchema,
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
  async function call<T>(schema: Parser<T>, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
    } catch (e) {
      throw new ApiError(0, "agent_unreachable", `The agent is not reachable (${e instanceof Error ? e.message : String(e)}).`);
    }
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
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ApiError(res.status, "invalid_response", `Unexpected response from ${path}: ${parsed.error.message}`);
    return parsed.data;
  }

  const dev = (id: string) => `/api/devices/${encodeURIComponent(id)}`;

  return {
    devices: () => call(DeviceListingSchema, "GET", "/api/devices"),
    captureStatus: () => call(CaptureStatusSchema, "GET", "/api/capture/status"),
    sessions: () => call(SessionListSchema, "GET", "/api/sessions"),
    recentEvents: (sessionId: string, limit = 1000) =>
      call(EventPageSchema, "GET", `/api/sessions/${encodeURIComponent(sessionId)}/events?order=desc&limit=${limit}`),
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
