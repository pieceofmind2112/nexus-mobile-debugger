/**
 * Agent entry point: `nexus-mobile start`, `pnpm agent` or `node packages/capture-agent/src/main.ts`.
 *
 * Env (see event-engine/src/env.ts):
 *   NEXUS_MOBILE_DATA_DIR   data directory (default ~/.nexus-mobile; see event-engine/src/data-dir.ts)
 *   NEXUS_MOBILE_PORT       port (default 4173); the host is always 127.0.0.1
 *   NEXUS_MOBILE_ADB        explicit adb path
 *   NEXUS_MOBILE_IDEVICE_DIR  directory holding idevicesyslog / idevice_id / idevicepair / ideviceinfo
 *   NEXUS_MOBILE_DEVELOPER_DIR  Xcode developer dir for devicectl (default: found automatically; xcode-select is never changed)
 *   NEXUS_MOBILE_ALLOWED_ORIGINS  extra comma-separated browser origins (`pnpm dev` sets the Vite origins)
 *   NEXUS_MOBILE_WEB_DIST   built UI directory (default apps/web/dist)
 *   NEXUS_MOBILE_LOG_LEVEL  debug | info (default) | warn | error
 *   NEXUS_MOBILE_LOG_CONSOLE  text (default) | json | off
 *
 * Exit codes: 0 clean shutdown, 1 shutdown timed out or crashed, 2 could not start (the reason has a code: see README).
 */
import { locateDataDir } from "@nexus-mobile/event-engine/data-dir";
import { envValue } from "@nexus-mobile/event-engine/env";
import { AgentStartError } from "./runtime/data-dir.ts";
import { parseLogLevel } from "./runtime/logger.ts";
import { portProblem } from "./runtime/ports.ts";
import { startAgent, type RunningAgent } from "./agent.ts";

const env = process.env;
const port = Number(envValue(env, "PORT") ?? 4173);
const logConsole = envValue(env, "LOG_CONSOLE");
const consoleMode = logConsole === "json" || logConsole === "off" ? logConsole : "text";

const badPort = portProblem(port);
if (badPort) {
  process.stderr.write(`nexus-mobile agent could not start: invalid_port: NEXUS_MOBILE_PORT=${envValue(env, "PORT")} ${badPort}\n  fix: use another port (e.g. NEXUS_MOBILE_PORT=4180), or unset NEXUS_MOBILE_PORT for 4173.\n`);
  process.exit(2);
}

let agent: RunningAgent;
try {
  agent = await startAgent({
    dataDir: locateDataDir(env).dir,
    port,
    webDist: envValue(env, "WEB_DIST"),
    extraOrigins: (envValue(env, "ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    logLevel: parseLogLevel(envValue(env, "LOG_LEVEL")),
    console: consoleMode,
  });
} catch (e) {
  if (e instanceof AgentStartError) {
    process.stderr.write(`nexus-mobile agent could not start: ${e.code}: ${e.message}\n  fix: ${e.fix}\n`);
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
// The logger never throws and never writes to a console that failed (see runtime/logger.ts),
// so this handler cannot trigger itself. The cap keeps an exception that recurs on every
// tick during shutdown from filling the log and rotating the history away.
let uncaught = 0;
process.on("uncaughtException", (e) => {
  if (++uncaught <= 5) agent.logger.error("agent.uncaught_exception", { message: e.message, stack: e.stack ?? null });
  void shutdown("uncaughtException", 1);
});
