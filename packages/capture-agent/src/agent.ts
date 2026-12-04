/**
 * Agent startup and shutdown, separated from main.ts so tests can start an
 * agent on a scratch data directory, "crash" it and start another.
 *
 * Start order:
 *  0. Milestone 8: the Milestone 7 data directory is adopted as ~/.nexus-mobile (one rename) when it is the directory in use;
 *  1. data directory: created 0700 or tightened; refused if it is a symlink or someone else's;
 *  2. structured log in <data>/logs;
 *  3. agent.lock: one agent per data directory (a stale lock from a killed agent is replaced);
 *  4. database: backed up before any migration of an existing file, refused if newer than this agent;
 *  5. recovery: sessions a crashed agent left active are closed; Android log tags are restored when the device is connected;
 *  6. per-launch token, written 0600 (atomically: temp file + rename);
 *  7. HTTP + WebSocket on 127.0.0.1 only;
 *  8. retention (if enabled) at start and every hour.
 */
import { randomBytes } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import type { RecoveredSession } from "@nexus-mobile/event-engine";
import { AdbCli, type Adb } from "./adb/adb.ts";
import { IosCli } from "./adapters/ios/tools.ts";
import type { IosToolbox } from "./adapters/ios/tools.ts";
import { openDatabase, SCHEMA_VERSION } from "./db/database.ts";
import { Repository } from "./db/repository.ts";
import type { DataDirLocation } from "@nexus-mobile/event-engine/data-dir";
import type { LegacyEnvUse } from "@nexus-mobile/event-engine/env";
import { adoptLegacyDataDir, AgentStartError, dataPaths, prepareDataDir, type DataPaths } from "./runtime/data-dir.ts";
import { portProblem } from "./runtime/ports.ts";
import { acquireLock } from "./runtime/lock.ts";
import { createLogger, type Logger, type LogLevel } from "./runtime/logger.ts";
import { AGENT_VERSION, buildServer } from "./server/app.ts";
import { AgentBus } from "./server/ws-hub.ts";
import { CaptureManager } from "./services/capture-manager.ts";
import { DataManager } from "./services/data-management.ts";
import type { CaptureTiming } from "./services/android-capture.ts";

export const HOST = "127.0.0.1";

export interface AgentConfig {
  dataDir: string;
  /**
   * Where dataDir came from (locateDataDir). With source "legacy_default" the
   * old directory is adopted before anything opens it (legacy-ga4md, remove in M9).
   */
  location?: DataDirLocation;
  /** Milestone 7 variable names in effect, logged once each as config.legacy_env (legacy-ga4md, remove in M9). */
  legacyEnv?: LegacyEnvUse[];
  port: number;
  webDist?: string | null;
  extraOrigins?: string[];
  logLevel?: LogLevel;
  console?: "text" | "json" | "off";
  logMaxBytes?: number;
  logKeep?: number;
  /** Test seams; production uses the real tools. */
  makeAdb?: (path: string) => Adb;
  findAdb?: () => string | null;
  ios?: IosToolbox | null;
  timing?: Partial<CaptureTiming>;
  cleanupPollMs?: number;
  retentionIntervalMs?: number;
  /** Lock owner pid (tests simulate another process). */
  pid?: number;
}

export interface RunningAgent {
  app: FastifyInstance;
  manager: CaptureManager;
  repo: Repository;
  data: DataManager;
  logger: Logger;
  token: string;
  url: string;
  paths: DataPaths;
  recovered: RecoveredSession[];
  /** Stops captures (restoring log tags), closes the server and database, releases the lock, removes the token file. */
  shutdown(signal: string): Promise<void>;
  /** Last resort: SIGKILL every collector. */
  killNow(): void;
}

export const DEFAULT_WEB_DIST = fileURLToPath(new URL("../../../apps/web/dist", import.meta.url));

export async function startAgent(cfg: AgentConfig): Promise<RunningAgent> {
  const bad = portProblem(cfg.port);
  if (bad) throw new AgentStartError("invalid_port", `port ${cfg.port} ${bad}`, "Use another port, e.g. NEXUS_MOBILE_PORT=4180, or leave NEXUS_MOBILE_PORT unset for 4173.");
  const { dir, adoption } = cfg.location ? adoptLegacyDataDir(cfg.location) : { dir: cfg.dataDir, adoption: null };
  const paths = dataPaths(dir);
  const fixes = prepareDataDir(paths.dir);
  const logger = createLogger({ dir: paths.logs, level: cfg.logLevel, console: cfg.console, maxBytes: cfg.logMaxBytes, keep: cfg.logKeep });
  logger.info("agent.starting", { version: AGENT_VERSION, pid: cfg.pid ?? process.pid, node: process.version, dataDir: paths.dir, port: cfg.port });
  // legacy-ga4md: adoption and old variable names. Remove in M9.
  if (adoption?.outcome === "adopted") logger.info("data_dir.adopted", { from: adoption.from, to: adoption.to });
  if (adoption?.outcome === "skipped") logger.warn("data_dir.adopt_skipped", { from: adoption.from, to: adoption.to, reason: adoption.reason, detail: adoption.detail });
  for (const u of cfg.legacyEnv ?? []) logger.warn("config.legacy_env", { name: u.name, use: u.use });
  for (const f of fixes) logger.info("data.permissions_fixed", f);

  const release = acquireLock(paths.lock, { pid: cfg.pid ?? process.pid, port: cfg.port, startedAt: new Date().toISOString() }, logger);
  let db: ReturnType<typeof openDatabase> | null = null;
  try {
    db = openDatabase(paths.db, { backupDir: paths.backups, log: logger });
    const repo = new Repository(db);
    const makeAdb = cfg.makeAdb ?? ((path: string) => new AdbCli(path));
    const bus = new AgentBus();
    const ios = cfg.ios === undefined ? new IosCli() : (cfg.ios ?? undefined);
    const manager = new CaptureManager({
      makeAdb, findAdb: cfg.findAdb, repo, logger, notify: bus.publish, ios, timing: cfg.timing, cleanupPollMs: cfg.cleanupPollMs,
    });
    const recovered = manager.recoverOrphans();
    await manager.stopOrphanCollectors();

    const token = randomBytes(32).toString("base64url");
    logger.addSecret(token);
    const tmp = `${paths.token}.${process.pid}.tmp`;
    writeFileSync(tmp, token + "\n", { mode: 0o600 });
    renameSync(tmp, paths.token);

    const data = new DataManager({
      repo, isSessionActive: (id) => manager.isSessionActive(id), hasActiveCaptures: () => manager.hasActiveCaptures(),
      dbPath: paths.db, logDir: paths.logs, backupDir: paths.backups, logger, notify: bus.publish,
    });
    const app = buildServer({
      manager, repo, makeAdb, findAdb: cfg.findAdb, token, host: HOST, port: cfg.port, bus, data, logger,
      webDist: cfg.webDist === undefined ? DEFAULT_WEB_DIST : cfg.webDist,
      extraOrigins: cfg.extraOrigins ?? [],
      agentInfo: { dataDir: paths.dir, dbPath: paths.db, logPath: logger.path, tokenPath: paths.token, schemaVersion: SCHEMA_VERSION },
    });

    try {
      await app.listen({ host: HOST, port: cfg.port });
    } catch (e) {
      manager.killAllNow();
      if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
        throw new AgentStartError("port_in_use", `port ${cfg.port} on ${HOST} is already in use`, `Stop whatever uses it (lsof -nP -iTCP:${cfg.port} -sTCP:LISTEN) or start with NEXUS_MOBILE_PORT=<other port>.`);
      }
      throw e;
    }
    const address = app.server.address();
    const port = typeof address === "object" && address ? address.port : cfg.port;
    const url = `http://${HOST}:${port}`;

    data.runAutomatic("startup");
    data.startTimer(cfg.retentionIntervalMs);
    logger.info("agent.listening", { url, dbPath: paths.db, tokenPath: paths.token, logPath: logger.path });

    let closed = false;
    const openDb = db;
    return {
      app, manager, repo, data, logger, token, url, paths, recovered,
      async shutdown(signal) {
        if (closed) return;
        closed = true;
        logger.info("agent.stopping", { signal });
        data.stopTimer();
        const reports = await manager.stopAll("agent_shutdown");
        for (const r of reports) {
          logger.info("capture.stopped", {
            sessionId: r.sessionId, status: r.status, platform: r.logTags.notApplicable ? "ios" : "android",
            logTagsRestored: r.logTags.notApplicable ? null : r.logTags.restored, debugWarning: r.debugMode.warning ?? null,
          });
        }
        await app.close();
        openDb.close();
        rmSync(paths.token, { force: true });
        release();
        logger.info("agent.stopped", { signal, captures: reports.length });
      },
      killNow: () => manager.killAllNow(),
    };
  } catch (e) {
    try {
      db?.close();
    } catch {
      // already closed
    }
    release();
    throw e;
  }
}
