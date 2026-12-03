/**
 * Local HTTP API (spec §9). Loopback only.
 *
 * Request checks, in order:
 *  1. Host must be the agent's own loopback address (blocks DNS rebinding).
 *  2. Origin, when present, must be an allowed local origin (blocks other websites).
 *  3. Every /api route except /api/health needs the per-launch token
 *     (`Authorization: Bearer <token>`), stored 0600 in the data directory.
 *  4. Bodies of state-changing requests must be JSON (no form posts).
 */
import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { ANDROID_PARSER_VERSION, AppIdentifierSchema, IOS_PARSER_VERSION } from "@ga4md/event-engine";
import { listAndroidDevices } from "../adb/devices.ts";
import { locateAdb, type Adb } from "../adb/adb.ts";
import type { Repository } from "../db/repository.ts";
import { CaptureError } from "../services/android-capture.ts";
import { DEBUG_MODE_DESCRIPTION, type CaptureManager } from "../services/capture-manager.ts";

export const AGENT_VERSION = "0.1.0";

export interface ServerDeps {
  manager: CaptureManager;
  repo: Repository;
  makeAdb: (path: string) => Adb;
  findAdb?: () => string | null;
  token: string;
  host: string;
  port: number;
  /** Extra allowed browser origins (e.g. a Vite dev server in Milestone 2). */
  extraOrigins?: string[];
}

const SerialSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/, "invalid device id");
const StartBody = z.object({ packageName: AppIdentifierSchema, relaunch: z.boolean().default(true) }).strict();
const EnableDebugBody = z
  .object({
    packageName: AppIdentifierSchema,
    /** Must be literally true: the caller has shown the user DEBUG_MODE_DESCRIPTION. */
    acknowledgeProductionImpact: z.literal(true),
  })
  .strict();
const Paging = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
  name: z.string().max(100).optional(),
});

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  const startedAt = new Date().toISOString();
  const hosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`]);
  const origins = new Set([`http://127.0.0.1:${deps.port}`, `http://localhost:${deps.port}`, ...(deps.extraOrigins ?? [])]);
  const token = Buffer.from(deps.token);

  app.addHook("onRequest", async (req, reply) => {
    if (!hosts.has(String(req.headers.host ?? ""))) return fail(reply, 403, "bad_host", "requests must be addressed to the agent's loopback address");
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return fail(reply, 403, "bad_origin", `origin ${origin} is not allowed`);
    if (req.url === "/api/health" || req.url.startsWith("/api/health?")) return;
    const auth = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    const given = Buffer.from(auth ?? "");
    if (given.length !== token.length || !timingSafeEqual(given, token)) {
      return fail(reply, 401, "unauthorized", "missing or invalid agent token (see the token file path printed at agent start)");
    }
    if ((req.method === "POST" || req.method === "DELETE") && req.headers["content-length"] && !String(req.headers["content-type"]).startsWith("application/json")) {
      return fail(reply, 415, "json_required", "request bodies must be application/json");
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof CaptureError) return fail(reply, err.httpStatus, err.code, err.message, err.details);
    if (err instanceof z.ZodError) return fail(reply, 400, "invalid_request", "request validation failed", err.issues);
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode && statusCode < 500) return fail(reply, statusCode, "bad_request", err instanceof Error ? err.message : String(err));
    return fail(reply, 500, "internal_error", err instanceof Error ? err.message : String(err));
  });

  // --- health & devices --------------------------------------------------------

  app.get("/api/health", async () => ({
    ok: true,
    name: "ga4-mobile-debugger-agent",
    version: AGENT_VERSION,
    parserVersions: { android: ANDROID_PARSER_VERSION, ios: IOS_PARSER_VERSION },
    startedAt,
  }));

  app.get("/api/devices", async () => {
    const listing = await listAndroidDevices(deps.makeAdb, deps.findAdb ?? (() => locateAdb()));
    return {
      ...listing,
      devices: listing.devices.map((d) => {
        const c = deps.manager.get(d.id);
        return { ...d, capture: c ? { sessionId: c.sessionId, packageName: c.packageName, state: c.state } : null };
      }),
    };
  });

  // --- capture -------------------------------------------------------------------

  app.post("/api/devices/:id/capture/start", async (req, reply) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    const body = StartBody.parse(req.body ?? {});
    const c = await deps.manager.start({ serial, packageName: body.packageName, relaunch: body.relaunch });
    return reply.code(201).send({ capture: c.status() });
  });

  app.post("/api/devices/:id/capture/stop", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    return { stopped: await deps.manager.stop(serial) };
  });

  app.get("/api/capture/status", async () => deps.manager.status());

  // --- debug mode (explicit opt-in) ---------------------------------------------

  app.get("/api/devices/:id/debug-mode", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    return deps.manager.debugModeStatus(serial);
  });

  app.post("/api/devices/:id/debug-mode/enable", async (req, reply) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    const parsed = EnableDebugBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return fail(reply, 400, "acknowledgement_required",
        "Debug mode is an explicit opt-in. Send { packageName, acknowledgeProductionImpact: true } after showing the user this description.",
        { description: DEBUG_MODE_DESCRIPTION, issues: parsed.error.issues });
    }
    return { debugMode: await deps.manager.enableDebugMode(serial, parsed.data.packageName) };
  });

  app.post("/api/devices/:id/debug-mode/disable", async (req) => {
    const serial = SerialSchema.parse((req.params as { id: string }).id);
    return { debugMode: await deps.manager.disableDebugMode(serial) };
  });

  // --- sessions & events -------------------------------------------------------------

  app.get("/api/sessions", async () => ({ sessions: deps.repo.listSessions().map(sessionView) }));

  app.get("/api/sessions/:id", async (req, reply) => {
    const s = deps.repo.getSession((req.params as { id: string }).id);
    if (!s) return fail(reply, 404, "not_found", "no such session");
    return { session: { ...sessionView(s), rawRecordStatus: deps.repo.rawStatusCounts(s.id), eventCount: deps.repo.countEvents(s.id) } };
  });

  app.get("/api/sessions/:id/events", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!deps.repo.getSession(id)) return fail(reply, 404, "not_found", "no such session");
    const q = Paging.parse(req.query);
    return { events: deps.repo.listEvents(id, q), limit: q.limit, offset: q.offset };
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
    return { event: ev, evidence: deps.repo.eventEvidence(id) };
  });

  app.delete("/api/sessions/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (deps.manager.isSessionActive(id)) return fail(reply, 409, "session_active", "stop the capture before deleting its session");
    if (!deps.repo.deleteSession(id)) return fail(reply, 404, "not_found", "no such session");
    return reply.code(204).send();
  });

  return app;
}

function sessionView(s: ReturnType<Repository["listSessions"]>[number] | NonNullable<ReturnType<Repository["getSession"]>>) {
  return {
    ...s,
    collector_command: JSON.parse(s.collector_command) as string[],
    log_tags_before: s.log_tags_before ? (JSON.parse(s.log_tags_before) as Record<string, string>) : null,
    log_tags_after: s.log_tags_after ? (JSON.parse(s.log_tags_after) as Record<string, string>) : null,
  };
}

function fail(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.code(status).send({ error: { code, message, ...(details !== undefined ? { details } : {}) } });
}
