/**
 * Local HTTP API (spec §9). Loopback only.
 *
 * Request checks, in order (they also run on the WebSocket upgrade):
 *  1. Host must be the agent's own loopback address (blocks DNS rebinding).
 *  2. Origin, when present, must be an allowed local origin (blocks other websites;
 *     browsers always send Origin on a WebSocket handshake).
 *  3. Every /api route except /api/health needs the per-launch token
 *     (`Authorization: Bearer <token>`), stored 0600 in the data directory.
 *     Browsers cannot set headers on a WebSocket, so /api/ws also accepts it as
 *     the offered subprotocol `nexus-mobile.token.<token>`.
 *  4. Bodies of state-changing requests must be JSON (no form posts), whether
 *     they are sent with Content-Length or chunked. Fastify's text/plain parser
 *     is removed, so no other body type is ever parsed.
 *
 * Every response: nosniff, no referrer, same-origin CORP, frame-ancestors
 * 'none' / X-Frame-Options DENY; /api responses are also `Cache-Control:
 * no-store`. No CORS headers are ever sent. Refused requests are logged
 * (status, code, method, path; never headers or bodies).
 *
 * Outside /api the agent serves only the built UI (GET). Its index.html carries
 * the token in a <meta> tag: the page is same-origin with the API, other origins
 * cannot read it (no CORS headers, Host check, frame-ancestors 'none').
 */
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import {
  ANDROID_PARSER_VERSION,
  DeleteAllBodySchema,
  DeleteSessionsBodySchema,
  RetentionPreviewBodySchema,
  RetentionRunBodySchema,
  RetentionSettingsSchema,
  CompareQuerySchema,
  CreateSavedRunBodySchema,
  UpdateSavedRunBodySchema,
  CreateSequenceBodySchema,
  UpdateSequenceBodySchema,
  SequenceListQuerySchema,
  SequenceTestQuerySchema,
  AndroidPackageSchema,
  AppIdentifierSchema,
  IosBundleIdSchema,
  IosCaptureModeSchema,
  IOS_PARSER_VERSION,
  PROTOCOL_VERSION,
  PutRuleSetBodySchema,
  injectTokenMeta,
  WS_PATH,
  AGENT_HEALTH_NAME,
  pickWsProtocol,
} from "@nexus-mobile/event-engine";
import { listAndroidDevices } from "../adb/devices.ts";
import { iosSignature } from "../adapters/ios/devices.ts";
import { cmd, locateAdb, type Adb } from "../adb/adb.ts";
import type { Repository, SessionListRow } from "../db/repository.ts";
import { CaptureError } from "../services/android-capture.ts";
import { SequenceService } from "../services/sequences.ts";
import { DEBUG_MODE_DESCRIPTION, type CaptureManager } from "../services/capture-manager.ts";
import { IOS_DEBUG_DESCRIPTION } from "../adapters/ios/ios-capture.ts";
import { exportSession, importSession, TransferError } from "../services/session-transfer.ts";
import { RulesError, saveRuleSet, sessionFindings, storedRuleSet } from "../services/qa.ts";
import { DataManager } from "../services/data-management.ts";
import { runView, SavedService } from "../services/saved.ts";
import { nullLogger, type Logger } from "../runtime/logger.ts";
import { indexCsp } from "./csp.ts";
import { AgentBus, WsHub } from "./ws-hub.ts";

export const AGENT_VERSION = "0.1.0";

/** Every route each server registered (the security tests walk all of them). */
export const ROUTES = new WeakMap<FastifyInstance, Array<{ method: string; url: string }>>();

export interface ServerDeps {
  manager: CaptureManager;
  repo: Repository;
  makeAdb: (path: string) => Adb;
  findAdb?: () => string | null;
  token: string;
  host: string;
  port: number;
  /** Extra allowed browser origins (e.g. the Vite dev server). */
  extraOrigins?: string[];
  /** Notifications from the CaptureManager; the WebSocket hub subscribes to it. */
  bus?: AgentBus;
  /** Directory of the built UI (apps/web/dist). Null or missing: `/` explains how to run the UI. */
  webDist?: string | null;
  /** Hub poll intervals (tests shorten them). */
  hub?: { statusIntervalMs?: number; deviceIntervalMs?: number };
  /** Deletion and retention; built from repo + manager when absent. */
  data?: DataManager;
  logger?: Logger;
  /** Shown by GET /api/agent (paths the UI tells the user about). */
  agentInfo?: { dataDir: string | null; dbPath: string | null; logPath: string | null; tokenPath: string | null; schemaVersion: number };
}

/** Device ids (adb serials, iPhone UDIDs): never starting with "-", so a tool cannot read one as an option. */
export const SerialSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, "invalid device id");
const SessionIdParam = z.string().min(1).max(128);
const StartBody = z
  .object({
    /** Android package or iOS bundle id. */
    packageName: AppIdentifierSchema,
    /** Android: force-stop and relaunch the app (default true). */
    relaunch: z.boolean().default(true),
    /** Optional; otherwise the agent looks the device up. */
    platform: z.enum(["android", "ios"]).optional(),
    /** iOS: "stream" (default, no relaunch) or "launch_debug" (relaunch with -FIRDebugEnabled; needs acknowledgeProductionImpact). */
    mode: IosCaptureModeSchema.optional(),
    acknowledgeProductionImpact: z.boolean().optional(),
  })
  .strict();
/** iOS debug-mode actions relaunch the app: both acknowledgements are required to enable it, the relaunch one to disable it once. */
const IosEnableDebugBody = z
  .object({ packageName: IosBundleIdSchema, acknowledgeProductionImpact: z.literal(true), acknowledgeRelaunch: z.literal(true) })
  .strict();
const IosDisableDebugBody = z.object({ packageName: IosBundleIdSchema, acknowledgeRelaunch: z.literal(true) }).strict();
const DebugQuery = z.object({ bundleId: IosBundleIdSchema.optional() }).strict();
const EnableDebugBody = z
  .object({
    packageName: AppIdentifierSchema,
    /** Must be literally true: the caller has shown the user DEBUG_MODE_DESCRIPTION. */
    acknowledgeProductionImpact: z.literal(true),
  })
  .strict();
/** Rule sets: 500 event rules with long allowed-value lists fit easily. */
export const RULES_BODY_LIMIT = 4 * 1024 * 1024;
/** Session export files hold every raw log line, so imports get a body limit of their own. */
export const IMPORT_BODY_LIMIT = 64 * 1024 * 1024;
const SessionPaging = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});
const ImportQuery = z.object({ as: z.enum(["copy"]).optional() }).strict();
const Paging = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
  name: z.string().max(100).optional(),
  order: z.enum(["asc", "desc"]).default("asc"),
});

function tokenFrom(req: { url: string; headers: Record<string, string | string[] | undefined> }): string | undefined {
  const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
  if (bearer !== undefined) return bearer;
  if (pathOf(req.url) !== WS_PATH || String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") return undefined;
  return pickWsProtocol(String(req.headers["sec-websocket-protocol"] ?? "").split(","))?.token;
}

const pathOf = (url: string) => url.split("?", 1)[0];
const mediaType = (v: unknown) => String(v ?? "").split(";", 1)[0].trim().toLowerCase();
const hasBody = (h: Record<string, string | string[] | undefined>) =>
  (h["content-length"] !== undefined && h["content-length"] !== "0") || h["transfer-encoding"] !== undefined;

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  // Only JSON bodies are ever parsed.
  app.removeContentTypeParser("text/plain");
  const routes: Array<{ method: string; url: string }> = [];
  ROUTES.set(app, routes);
  app.addHook("onRoute", (r) => {
    for (const m of [r.method].flat()) routes.push({ method: String(m), url: r.url });
  });
  const startedAt = new Date().toISOString();
  const log = deps.logger ?? nullLogger;
  const data =
    deps.data ??
    new DataManager({
      repo: deps.repo, isSessionActive: (id) => deps.manager.isSessionActive(id), hasActiveCaptures: () => deps.manager.hasActiveCaptures(),
      logger: log, notify: (n) => bus.publish(n),
    });
  const saved = new SavedService({ repo: deps.repo, isSessionActive: (id) => deps.manager.isSessionActive(id), logger: log, notify: (n) => bus.publish(n) });
  const sequences = new SequenceService({ repo: deps.repo, isSessionActive: (id) => deps.manager.isSessionActive(id), logger: log, notify: (n) => bus.publish(n) });
  const findAdb = deps.findAdb ?? (() => locateAdb());
  const listDevices = async () => {
    const [listing, ios] = await Promise.all([listAndroidDevices(deps.makeAdb, findAdb), deps.manager.listIos()]);
    const withCapture = <D extends { id: string }>(d: D) => {
      const c = deps.manager.get(d.id);
      return { ...d, capture: c ? { sessionId: c.sessionId, packageName: c.packageName, state: c.state } : null };
    };
    const devices = [...listing.devices.map(withCapture), ...(ios?.devices ?? []).map(withCapture)];
    // `status` and `message` describe adb; the "no Android device" hint is noise once an iPhone is listed.
    const { message, ...rest } = listing;
    return {
      ...rest,
      ...(message && !(listing.status === "no_device" && devices.length > 0) ? { message } : {}),
      devices,
      ...(ios ? { ios: ios.ios } : {}),
    };
  };
  const bus = deps.bus ?? new AgentBus();
  const hub = new WsHub({
    bus,
    agentVersion: AGENT_VERSION,
    agentStartedAt: startedAt,
    status: () => deps.manager.status(),
    deviceSignature: async () => {
      const path = findAdb();
      const tb = deps.manager.iosTools;
      const ios = tb ? `\n${await iosSignature(tb)}` : "";
      if (!path) return `adb_missing${ios}`;
      const r = await deps.makeAdb(path).run(cmd.devices(), { timeoutMs: 5_000 });
      return `${path}\n${r.code}\n${r.stdout}${ios}`;
    },
    listDevices,
    recoveredSessions: () => deps.manager.recoveredSessions,
    ...deps.hub,
  });
  app.addHook("onClose", async () => hub.close());
  const hosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`]);
  const origins = new Set([`http://127.0.0.1:${deps.port}`, `http://localhost:${deps.port}`, ...(deps.extraOrigins ?? [])]);
  const token = Buffer.from(deps.token);

  // Refused requests are logged, at most 20 per minute so a misbehaving page cannot flood the log.
  let refusedWindow = 0;
  let refusedCount = 0;
  const refuse = (req: { method: string; url: string }, reply: FastifyReply, status: number, code: string, message: string) => {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== refusedWindow) {
      refusedWindow = minute;
      refusedCount = 0;
    }
    if (++refusedCount <= 20) log.warn("security.request_refused", { status, errorCode: code, method: req.method, path: pathOf(req.url) });
    return fail(reply, status, code, message);
  };

  app.addHook("onRequest", async (req, reply) => {
    if (!hosts.has(String(req.headers.host ?? ""))) return refuse(req, reply, 403, "bad_host", "requests must be addressed to the agent's loopback address");
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return refuse(req, reply, 403, "bad_origin", `origin ${origin} is not allowed`);
    const path = pathOf(req.url);
    if (path === "/api/health") return;
    if (path !== "/api" && !path.startsWith("/api/")) {
      // UI assets: read-only, no token (the index page is how the browser gets it).
      if (req.method !== "GET" && req.method !== "HEAD") return refuse(req, reply, 405, "method_not_allowed", "only GET is served outside /api");
      return;
    }
    const given = Buffer.from(tokenFrom(req) ?? "");
    if (given.length !== token.length || !timingSafeEqual(given, token)) {
      return refuse(req, reply, 401, "unauthorized", "missing or invalid agent token (see the token file path printed at agent start)");
    }
    if (hasBody(req.headers) && mediaType(req.headers["content-type"]) !== "application/json") {
      return refuse(req, reply, 415, "json_required", "request bodies must be application/json");
    }
  });

  app.addHook("onSend", async (req, reply, payload) => {
    // A refused WebSocket upgrade: the HTTP parser has already let go of this socket, so it must not be reused.
    if (req.headers.upgrade) reply.header("connection", "close");
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("cross-origin-resource-policy", "same-origin");
    reply.header("x-frame-options", "DENY");
    // The index page sets its full CSP; everything else (API, assets, errors) may not be framed or run anything.
    if (!reply.hasHeader("content-security-policy")) reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    if (pathOf(req.url).startsWith("/api")) reply.header("cache-control", "no-store");
    return payload;
  });

  // Node's HTTP server stops managing a socket once it is handed to the upgrade handler, so a refused
  // WebSocket upgrade must end its socket itself or it lingers until the client hangs up.
  app.addHook("onResponse", async (req, reply) => {
    if (req.headers.upgrade && reply.statusCode >= 400) req.raw.socket?.end();
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof CaptureError || err instanceof TransferError || err instanceof RulesError) return fail(reply, err.httpStatus, err.code, err.message, err.details);
    if ((err as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return fail(reply, 413, "too_large", `the request body is larger than allowed (session imports: ${IMPORT_BODY_LIMIT / 1024 / 1024} MiB)`);
    }
    if (err instanceof z.ZodError) return fail(reply, 400, "invalid_request", "request validation failed", err.issues);
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode && statusCode < 500) return fail(reply, statusCode, "bad_request", err instanceof Error ? err.message : String(err));
    return fail(reply, 500, "internal_error", err instanceof Error ? err.message : String(err));
  });

  // --- health & devices --------------------------------------------------------

  app.get("/api/health", async () => ({
    ok: true,
    name: AGENT_HEALTH_NAME,
    version: AGENT_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    parserVersions: { android: ANDROID_PARSER_VERSION, ios: IOS_PARSER_VERSION },
    startedAt,
  }));

  app.get("/api/devices", async () => listDevices());

  // --- realtime ------------------------------------------------------------------

  app.register(fastifyWebsocket, {
    options: {
      maxPayload: 4 * 1024,
      // Echo only the protocol name the client offered with its token, never the token protocol.
      handleProtocols: (protocols: Set<string>) => pickWsProtocol(protocols)?.protocol ?? false,
    },
  });
  app.register(async (scoped) => {
    scoped.get(WS_PATH, { websocket: true }, (socket) => hub.add(socket));
  });

  // --- capture -------------------------------------------------------------------

  app.post("/api/devices/:id/capture/start", async (req, reply) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    const body = StartBody.parse(req.body ?? {});
    const platform = body.platform ?? (await deps.manager.platformOf(serial));
    if (platform === "ios") {
      const packageName = IosBundleIdSchema.parse(body.packageName);
      const c = await deps.manager.start({
        platform: "ios", serial, packageName, mode: body.mode ?? "stream", acknowledgeProductionImpact: body.acknowledgeProductionImpact === true,
      });
      return reply.code(201).send({ capture: c.status() });
    }
    const c = await deps.manager.start({ serial, packageName: AndroidPackageSchema.parse(body.packageName), relaunch: body.relaunch });
    return reply.code(201).send({ capture: c.status() });
  });

  app.post("/api/devices/:id/capture/stop", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    return { stopped: await deps.manager.stop(serial) };
  });

  // Milestone 7: pause keeps the session open with the collector stopped; resume starts a new collector in it.
  app.post("/api/devices/:id/capture/pause", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    return { capture: await deps.manager.pause(serial) };
  });

  app.post("/api/devices/:id/capture/resume", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    return { capture: await deps.manager.resume(serial) };
  });

  app.get("/api/capture/status", async () => deps.manager.status());

  // --- debug mode (explicit opt-in) ---------------------------------------------

  app.get("/api/devices/:id/debug-mode", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    if ((await deps.manager.platformOf(serial)) === "ios") {
      return deps.manager.iosDebugModeStatus(serial, DebugQuery.parse(req.query ?? {}).bundleId ?? null);
    }
    return deps.manager.debugModeStatus(serial);
  });

  app.post("/api/devices/:id/debug-mode/enable", async (req, reply) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    if ((await deps.manager.platformOf(serial)) === "ios") {
      const parsed = IosEnableDebugBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return fail(reply, 400, "acknowledgement_required",
          "Relaunching with debug mode is an explicit opt-in. Send { packageName, acknowledgeProductionImpact: true, acknowledgeRelaunch: true } after showing the user this description.",
          { description: IOS_DEBUG_DESCRIPTION, issues: parsed.error.issues });
      }
      return deps.manager.iosLaunch(serial, parsed.data.packageName, "-FIRDebugEnabled");
    }
    const parsed = EnableDebugBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return fail(reply, 400, "acknowledgement_required",
        "Debug mode is an explicit opt-in. Send { packageName, acknowledgeProductionImpact: true } after showing the user this description.",
        { description: DEBUG_MODE_DESCRIPTION, issues: parsed.error.issues });
    }
    return { debugMode: await deps.manager.enableDebugMode(serial, parsed.data.packageName) };
  });

  app.post("/api/devices/:id/debug-mode/disable", async (req, reply) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    if ((await deps.manager.platformOf(serial)) === "ios") {
      const parsed = IosDisableDebugBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return fail(reply, 400, "acknowledgement_required",
          "This relaunches the app once with -FIRDebugDisabled (off for that launch only). Send { packageName, acknowledgeRelaunch: true }.",
          { description: IOS_DEBUG_DESCRIPTION, issues: parsed.error.issues });
      }
      return deps.manager.iosLaunch(serial, parsed.data.packageName, "-FIRDebugDisabled");
    }
    return { debugMode: await deps.manager.disableDebugMode(serial) };
  });

  // --- sessions & events -------------------------------------------------------------

  app.get("/api/sessions", async (req) => {
    const q = SessionPaging.parse(req.query);
    return { sessions: deps.repo.listSessions(q).map(sessionView), total: deps.repo.countSessions(), limit: q.limit, offset: q.offset };
  });

  app.get("/api/sessions/:id", async (req, reply) => {
    const s = deps.repo.getSessionListRow((req.params as { id: string }).id);
    if (!s) return fail(reply, 404, "not_found", "no such session");
    return { session: { ...sessionView(s), rawRecordStatus: deps.repo.rawStatusCounts(s.id), eventCount: deps.repo.countEvents(s.id) } };
  });

  app.get("/api/sessions/:id/events", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!deps.repo.getSession(id)) return fail(reply, 404, "not_found", "no such session");
    const q = Paging.parse(req.query);
    return { events: deps.repo.listEvents(id, q), limit: q.limit, offset: q.offset, order: q.order, total: deps.repo.countEvents(id, q.name) };
  });

  app.get("/api/sessions/:id/rejected-events", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!deps.repo.getSession(id)) return fail(reply, 404, "not_found", "no such session");
    return { rejectedEvents: deps.repo.listRejected(id) };
  });

  app.get("/api/sessions/:id/diagnostics", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!deps.repo.getSession(id)) return fail(reply, 404, "not_found", "no such session");
    return { diagnostics: deps.repo.listDiagnostics(id) };
  });

  app.get("/api/sessions/:id/raw-records", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!deps.repo.getSession(id)) return fail(reply, 404, "not_found", "no such session");
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(5000).default(500), afterId: z.coerce.number().int().min(0).default(0), status: z.string().max(40).optional() })
      .parse(req.query);
    return { rawRecords: deps.repo.listRaw(id, q) };
  });

  app.get("/api/events/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const ev = deps.repo.getEvent(id);
    if (!ev) return fail(reply, 404, "not_found", "no such event");
    return { event: ev, evidence: deps.repo.eventEvidence(id), savedAt: deps.repo.eventSavedAt(id) };
  });

  app.get("/api/sessions/:id/export", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const x = exportSession(deps.repo, id, { agentVersion: AGENT_VERSION, now: new Date().toISOString() });
    if (!x) return fail(reply, 404, "not_found", "no such session");
    const safeName = id.replace(/[^A-Za-z0-9_-]/g, "_");
    return reply.header("content-disposition", `attachment; filename="nexus-mobile-session-${safeName}.json"`).send(x);
  });

  app.post("/api/sessions/import", { bodyLimit: IMPORT_BODY_LIMIT }, async (req, reply) => {
    const q = ImportQuery.parse(req.query);
    if (req.body === undefined || req.body === null) return fail(reply, 400, "empty_body", "send the session export file as the JSON request body");
    const r = importSession(deps.repo, req.body, { copy: q.as === "copy", now: new Date().toISOString() });
    const row = deps.repo.getSessionListRow(r.sessionId);
    if (!row) return fail(reply, 500, "internal_error", "imported session not found after import");
    const { sessionId: _sessionId, ...rest } = r;
    return reply.code(201).send({ session: sessionView(row), ...rest });
  });

  // --- QA rules (Milestone 4) -------------------------------------------------------

  app.get("/api/rules", async () => ({
    ruleSets: deps.repo.listRuleSetRows().map((r) => ({
      appIdentifier: r.app_identifier,
      revision: r.revision,
      updatedAt: r.updated_at,
      eventRules: (JSON.parse(r.json) as { events?: unknown[] }).events?.length ?? 0,
    })),
  }));

  app.get("/api/rules/:app", async (req) => storedRuleSet(deps.repo, AppIdentifierSchema.parse((req.params as { app: string }).app)));

  app.put("/api/rules/:app", { bodyLimit: RULES_BODY_LIMIT }, async (req) => {
    const appIdentifier = AppIdentifierSchema.parse((req.params as { app: string }).app);
    const body = PutRuleSetBodySchema.parse(req.body ?? {});
    const now = new Date().toISOString();
    const saved = saveRuleSet(deps.repo, appIdentifier, body, now);
    bus.publish({ type: "rules.updated", payload: { appIdentifier, revision: saved.revision, updatedAt: now, deleted: false } });
    return saved;
  });

  app.delete("/api/rules/:app", async (req, reply) => {
    const appIdentifier = AppIdentifierSchema.parse((req.params as { app: string }).app);
    if (!deps.repo.deleteRuleSet(appIdentifier)) return fail(reply, 404, "not_found", "this app has no saved rules");
    bus.publish({ type: "rules.updated", payload: { appIdentifier, revision: null, updatedAt: new Date().toISOString(), deleted: true } });
    return reply.code(204).send();
  });

  app.get("/api/sessions/:id/findings", async (req, reply) => {
    const q = z.object({ eventId: z.string().max(128).optional() }).strict().parse(req.query);
    const f = sessionFindings(deps.repo, (req.params as { id: string }).id);
    if (!f) return fail(reply, 404, "not_found", "no such session");
    return q.eventId ? { ...f, results: f.results.filter((r) => r.eventId === q.eventId) } : f;
  });

  app.delete("/api/sessions/:id", async (req, reply) => {
    const q = z.object({ includeSaved: z.enum(["true", "false"]).optional() }).strict().parse(req.query);
    data.deleteSessions([SessionIdParam.parse((req.params as { id: string }).id)], { includeSaved: q.includeSaved === "true" });
    return reply.code(204).send();
  });

  // --- deletion, retention, settings (Milestone 6) -------------------------------

  app.post("/api/sessions/delete", async (req) => {
    const b = DeleteSessionsBodySchema.parse(req.body ?? {});
    return data.deleteSessions(b.ids, { includeSaved: b.includeSaved });
  });

  // --- saved events and runs (Milestone 12) ----------------------------------------

  app.get("/api/saved-events", async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50), offset: z.coerce.number().int().min(0).default(0) }).strict().parse(req.query);
    return { savedEvents: deps.repo.listSavedEvents(q), total: deps.repo.countSavedEvents(), limit: q.limit, offset: q.offset };
  });

  app.get("/api/saved-events/ids", async () => ({ ids: deps.repo.savedEventIds() }));

  app.put("/api/saved-events/:eventId", async (req) => saved.saveEvent(SessionIdParam.parse((req.params as { eventId: string }).eventId)));

  app.delete("/api/saved-events/:eventId", async (req, reply) => {
    saved.unsaveEvent(SessionIdParam.parse((req.params as { eventId: string }).eventId));
    return reply.code(204).send();
  });

  app.get("/api/saved-runs", async () => ({
    // A run's session always exists: deleting the session deletes the run (foreign key).
    runs: deps.repo.listSavedRuns().flatMap((r) => {
      const s = deps.repo.getSessionListRow(r.capture_session_id);
      return s ? [{ ...runView(r), session: sessionView(s) }] : [];
    }),
  }));

  app.post("/api/saved-runs", async (req, reply) => {
    const b = CreateSavedRunBodySchema.parse(req.body ?? {});
    return reply.code(201).send({ run: saved.createRun(b.sessionId, b.name) });
  });

  app.patch("/api/saved-runs/:id", async (req) => ({
    run: saved.updateRun(SessionIdParam.parse((req.params as { id: string }).id), UpdateSavedRunBodySchema.parse(req.body ?? {})),
  }));

  app.delete("/api/saved-runs/:id", async (req, reply) => {
    saved.deleteRun(SessionIdParam.parse((req.params as { id: string }).id));
    return reply.code(204).send();
  });

  app.get("/api/saved-runs/:id/findings", async (req) => saved.findings(SessionIdParam.parse((req.params as { id: string }).id)));

  app.get("/api/saved-runs/:id/compare", async (req) => {
    const q = CompareQuerySchema.parse(req.query);
    return saved.compare(SessionIdParam.parse((req.params as { id: string }).id), q.against, { volatile: q.volatile, match: q.match });
  });

  // --- sequences (Milestone 17) -------------------------------------------------

  app.get("/api/sequences", async (req) => ({ sequences: sequences.list(SequenceListQuerySchema.parse(req.query).app) }));

  app.post("/api/sequences", { bodyLimit: RULES_BODY_LIMIT }, async (req, reply) => {
    const b = CreateSequenceBodySchema.parse(req.body ?? {});
    return reply.code(201).send(sequences.create(b.sequence));
  });

  app.put("/api/sequences/:id", { bodyLimit: RULES_BODY_LIMIT }, async (req) => {
    const b = UpdateSequenceBodySchema.parse(req.body ?? {});
    return sequences.update(SessionIdParam.parse((req.params as { id: string }).id), b.sequence, b.baseRevision);
  });

  app.delete("/api/sequences/:id", async (req, reply) => {
    sequences.delete(SessionIdParam.parse((req.params as { id: string }).id));
    return reply.code(204).send();
  });

  app.get("/api/sequences/:id/test", async (req) => sequences.test(SessionIdParam.parse((req.params as { id: string }).id), SequenceTestQuerySchema.parse(req.query)));

  app.post("/api/data/delete-all", async (req) => {
    const b = DeleteAllBodySchema.parse(req.body ?? {});
    return data.deleteAll({ includeRuleSets: b.includeRuleSets, includeLogs: b.includeLogs });
  });

  app.get("/api/settings/retention", async () => data.retentionState());

  app.put("/api/settings/retention", async (req) => data.saveRetentionSettings(RetentionSettingsSchema.parse(req.body ?? {})));

  app.post("/api/retention/preview", async (req) => data.preview(RetentionPreviewBodySchema.parse(req.body ?? {}).settings));

  app.post("/api/retention/run", async (req) => ({ run: data.run("manual", RetentionRunBodySchema.parse(req.body ?? {}).expectedIds) }));

  app.get("/api/agent", async () => ({
    version: AGENT_VERSION,
    startedAt,
    pid: process.pid,
    ...(deps.agentInfo ?? { dataDir: null, dbPath: null, logPath: null, tokenPath: null, schemaVersion: null }),
    recoveredSessions: deps.manager.recoveredSessions,
  }));

  registerUi(app, deps);
  return app;
}

/** Serves the built UI with the token in its index page. */
function registerUi(app: FastifyInstance, deps: ServerDeps) {
  const dist = deps.webDist ?? null;
  const indexPath = dist ? join(dist, "index.html") : null;
  if (!dist || !indexPath || !existsSync(indexPath)) {
    app.get("/", async (_req, reply) =>
      reply
        .code(503)
        .type("text/plain; charset=utf-8")
        .send("The web UI is not built.\nDevelopment: run `pnpm dev` and open http://127.0.0.1:5173\nSingle process: run `pnpm build:web`, then restart the agent.\n"),
    );
    return;
  }
  // Milestone 10: warned about once per agent if the page does not hold exactly one inline script.
  let warnedInline = false;
  const assets = join(dist, "assets");
  if (existsSync(assets)) app.register(fastifyStatic, { root: assets, prefix: "/assets/", index: false, list: false, dotfiles: "deny" });
  app.get("/", async (_req, reply) => {
    // Read per request so a rebuilt UI is picked up without restarting the agent.
    const html = injectTokenMeta(readFileSync(indexPath, "utf8"), deps.token);
    // Milestone 10: the CSP allows the page's one inline script (the theme) by its hash, computed from the page served.
    const { csp, hash, inlineScripts } = indexCsp(html, deps.port);
    if (!hash && !warnedInline) {
      warnedInline = true;
      (deps.logger ?? nullLogger).warn("security.inline_script_unexpected", { scriptCount: inlineScripts, expected: 1 });
    }
    return reply
      .type("text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .header("content-security-policy", csp)
      .header("x-frame-options", "DENY")
      .header("cross-origin-opener-policy", "same-origin")
      .send(html);
  });
}

function sessionView(s: SessionListRow) {
  return {
    ...s,
    collector_command: JSON.parse(s.collector_command) as string[],
    log_tags_before: s.log_tags_before ? (JSON.parse(s.log_tags_before) as Record<string, string>) : null,
    log_tags_after: s.log_tags_after ? (JSON.parse(s.log_tags_after) as Record<string, string>) : null,
    platform_details: s.platform_details ? (JSON.parse(s.platform_details) as Record<string, unknown>) : null,
  };
}

function fail(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.code(status).send({ error: { code, message, ...(details !== undefined ? { details } : {}) } });
}
