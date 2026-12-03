/**
 * Agent entry point: `ga4md start`, `pnpm agent` or `node packages/capture-agent/src/main.ts`.
 *
 * Env:
 *   GA4MD_DATA_DIR   data directory (default ~/.ga4-mobile-debugger)
 *   GA4MD_PORT       port (default 4173); the host is always 127.0.0.1
 *   GA4MD_ADB        explicit adb path
 *   GA4MD_IDEVICE_DIR  directory holding idevicesyslog / idevice_id / idevicepair / ideviceinfo
 *   GA4MD_DEVELOPER_DIR  Xcode developer dir for devicectl (default: found automatically; xcode-select is never changed)
 *   GA4MD_ALLOWED_ORIGINS  extra comma-separated browser origins (`pnpm dev` sets the Vite origins)
 *   GA4MD_WEB_DIST   built UI directory (default apps/web/dist)
 *   GA4MD_LOG_LEVEL  debug | info (default) | warn | error
 *   GA4MD_LOG_CONSOLE  text (default) | json | off
 *
 * Exit codes: 0 clean shutdown, 1 shutdown timed out or crashed, 2 could not start (the reason has a code: see README).
 */
import { AgentStartError, defaultDataDir } from "./runtime/data-dir.ts";
import { parseLogLevel } from "./runtime/logger.ts";
import { portProblem } from "./runtime/ports.ts";
import { startAgent, type RunningAgent } from "./agent.ts";

const env = process.env;
const port = Number(env.GA4MD_PORT ?? 4173);
const consoleMode = env.GA4MD_LOG_CONSOLE === "json" || env.GA4MD_LOG_CONSOLE === "off" ? env.GA4MD_LOG_CONSOLE : "text";

const badPort = portProblem(port);
if (badPort) {
  process.stderr.write(`ga4md agent could not start: invalid_port: GA4MD_PORT=${env.GA4MD_PORT} ${badPort}\n  fix: use another port (e.g. GA4MD_PORT=4180), or unset GA4MD_PORT for 4173.\n`);
  process.exit(2);
}

let agent: RunningAgent;
try {
  agent = await startAgent({
    dataDir: defaultDataDir(env),
    port,
    webDist: env.GA4MD_WEB_DIST,
    extraOrigins: (env.GA4MD_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    logLevel: parseLogLevel(env.GA4MD_LOG_LEVEL),
    console: consoleMode,
  });
} catch (e) {
  if (e instanceof AgentStartError) {
    process.stderr.write(`ga4md agent could not start: ${e.code}: ${e.message}\n  fix: ${e.fix}\n`);
    process.exit(2);
  }
  throw e;
}

let shuttingDown = false;
async function shutdown(signal: string, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const force = setTimeout(() => {
    agent.logger.error("agent.shutdown_timeout", { timeoutMs: 20_000 });
    agent.killNow();
    process.exit(1);
  }, 20_000);
  try {
    await agent.shutdown(signal);
  } finally {
    clearTimeout(force);
  }
  process.exit(code);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGHUP", () => void shutdown("SIGHUP"));
// Last resort: never leave an orphaned `adb logcat` behind.
process.on("exit", () => agent.killNow());
process.on("uncaughtException", (e) => {
  agent.logger.error("agent.uncaught_exception", { message: e.message, stack: e.stack ?? null });
  void shutdown("uncaughtException", 1);
});
