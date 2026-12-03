/**
 * Agent entry point: `pnpm agent` (or `node packages/capture-agent/src/main.ts`).
 *
 * Env:
 *   GA4MD_DATA_DIR   data directory (default ~/.ga4-mobile-debugger)
 *   GA4MD_PORT       port (default 4173); the host is always 127.0.0.1
 *   GA4MD_ADB        explicit adb path
 *   GA4MD_IDEVICE_DIR  directory holding idevicesyslog / idevice_id / idevicepair / ideviceinfo
 *   GA4MD_DEVELOPER_DIR  Xcode developer dir for devicectl (default: found automatically; xcode-select is never changed)
 *   GA4MD_ALLOWED_ORIGINS  extra comma-separated browser origins (`pnpm dev` sets the Vite origins)
 *   GA4MD_WEB_DIST   built UI directory (default apps/web/dist)
 */
import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdbCli } from "./adb/adb.ts";
import { IosCli } from "./adapters/ios/tools.ts";
import { openDatabase } from "./db/database.ts";
import { Repository } from "./db/repository.ts";
import { buildServer } from "./server/app.ts";
import { AgentBus } from "./server/ws-hub.ts";
import { CaptureManager } from "./services/capture-manager.ts";

const HOST = "127.0.0.1";
const port = Number(process.env.GA4MD_PORT ?? 4173);
const dataDir = process.env.GA4MD_DATA_DIR ?? join(homedir(), ".ga4-mobile-debugger");
const dbPath = join(dataDir, "agent.sqlite");
const tokenPath = join(dataDir, "agent-token");

const log = (msg: string) => console.log(`[agent ${new Date().toISOString()}] ${msg}`);

const db = openDatabase(dbPath);
const repo = new Repository(db);
const makeAdb = (path: string) => new AdbCli(path);
const bus = new AgentBus();
// iOS: libimobiledevice + devicectl (DEVELOPER_DIR set for devicectl only when xcode-select points at the CLT).
const manager = new CaptureManager({ makeAdb, repo, log, notify: bus.publish, ios: new IosCli() });
manager.recoverOrphans();

const token = randomBytes(32).toString("base64url");
writeFileSync(tokenPath, token + "\n", { mode: 0o600 });
chmodSync(tokenPath, 0o600);

const app = buildServer({
  manager,
  repo,
  makeAdb,
  token,
  host: HOST,
  port,
  bus,
  webDist: process.env.GA4MD_WEB_DIST ?? fileURLToPath(new URL("../../../apps/web/dist", import.meta.url)),
  extraOrigins: (process.env.GA4MD_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal}: stopping captures and restoring device log tags…`);
  const force = setTimeout(() => {
    log("shutdown timed out; killing collectors");
    manager.killAllNow();
    process.exit(1);
  }, 20_000);
  try {
    const reports = await manager.stopAll("agent_shutdown");
    for (const r of reports) {
      const tags = r.logTags.notApplicable ? "no device setting to restore (iOS)" : `log tags restored: ${r.logTags.restored}`;
      log(`session ${r.sessionId}: ${r.status}, ${tags}${r.debugMode.warning ? `, ${r.debugMode.warning}` : ""}`);
    }
    await app.close();
    db.close();
  } finally {
    clearTimeout(force);
  }
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGHUP", () => void shutdown("SIGHUP"));
// Last resort: never leave an orphaned `adb logcat` behind.
process.on("exit", () => manager.killAllNow());
process.on("uncaughtException", (e) => {
  log(`uncaught exception: ${e.stack ?? e.message}`);
  void shutdown("uncaughtException");
});

await app.listen({ host: HOST, port });
log(`listening on http://${HOST}:${port} (loopback only)`);
log(`database: ${dbPath}`);
log(`API token written to ${tokenPath} (send as "Authorization: Bearer <token>")`);
