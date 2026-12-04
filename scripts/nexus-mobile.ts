/**
 * `bin/nexus-mobile`: run Nexus Mobile from this source checkout on macOS.
 *
 *   nexus-mobile doctor [--json]            check Node, dependencies, the web build, adb, libimobiledevice, Xcode/devicectl, the port and the data dir
 *   nexus-mobile start [--background] [--open] [--no-build]
 *   nexus-mobile stop                       SIGTERM: captures stop and Android log tags are restored
 *   nexus-mobile status
 *   nexus-mobile open                       open the UI in the default browser
 *   nexus-mobile logs [-n N] [-f] [--json]  the application log (<data dir>/logs/agent.log)
 *   nexus-mobile login-item install|remove|status   optional: start the agent at login (a user LaunchAgent)
 *   nexus-mobile uninstall [--yes] [--delete-data]  without --yes it only prints what it would remove
 *
 * Nothing here needs sudo, changes xcode-select or system settings, or reaches
 * the network. The data directory is never deleted unless --delete-data is
 * given and the phrase is typed.
 *
 * Milestone 8 renamed the command, variables, data directory and login item.
 * The old names still work for this release; each such place is marked
 * legacy-ga4md and listed in docs/roadmap.md (Remove in M9).
 */
import { execFile, spawn } from "node:child_process";
import { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, statSync, watchFile, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { locateAdb } from "../packages/capture-agent/src/adb/adb.ts";
import { IosCli } from "../packages/capture-agent/src/adapters/ios/tools.ts";
import { SCHEMA_VERSION, schemaVersion } from "../packages/capture-agent/src/db/database.ts";
import { adoptLegacyDataDir, dataPaths, prepareDataDir, type Adoption } from "../packages/capture-agent/src/runtime/data-dir.ts";
import { pidAlive, readLock, type LockInfo } from "../packages/capture-agent/src/runtime/lock.ts";
import { createLogger, formatText, LOG_FILE } from "../packages/capture-agent/src/runtime/logger.ts";
import { portProblem } from "../packages/capture-agent/src/runtime/ports.ts";
import { locateDataDir, type DataDirLocation } from "../packages/event-engine/src/data-dir.ts";
import { envValue, legacyEnvNotice, legacyEnvUses, withCurrentEnvNames } from "../packages/event-engine/src/env.ts";
import { isAgentHealthName } from "../packages/event-engine/src/protocol.ts";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const MIN_NODE_MAJOR = 25;
export const DEFAULT_PORT = 4173;
export const LOGIN_LABEL = "local.nexus-mobile.agent";
// legacy-ga4md: the Milestone 7 login item. install replaces it; status, remove and uninstall handle it. Remove in M9.
export const LEGACY_LOGIN_LABEL = "local.ga4md.agent";
export const DELETE_DATA_PHRASE = "delete all local data";
const AGENT_MAIN = join(ROOT, "packages", "capture-agent", "src", "main.ts");
const WEB_DIST = join(ROOT, "apps", "web", "dist");
const BUILD_STAMP = join(WEB_DIST, ".build-commit");
/** What a LaunchAgent gets as PATH: Homebrew (Apple silicon, then Intel), then the system. */
export const LOGIN_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

type Out = (s: string) => void;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}
function run(file: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { env: opts.env ?? process.env, cwd: opts.cwd, timeout: opts.timeoutMs ?? 15_000, encoding: "utf8" }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null) : 0;
      resolve({ code, stdout: stdout ?? "", stderr: stderr || (err && code === null ? err.message : "") });
    });
  });
}

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const d of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(d, name), constants.X_OK);
      return join(d, name);
    } catch {
      // next
    }
  }
  return null;
}

export function agentPort(env: NodeJS.ProcessEnv): number {
  return Number(envValue(env, "PORT") ?? DEFAULT_PORT);
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

export type CheckStatus = "ok" | "warn" | "fail";
export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What the check is needed for. */
  neededFor: string;
  /** The exact fix, when the status is not ok. */
  fix?: string;
}

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  root?: string;
  /** false: look for tools only in PATH and the NEXUS_MOBILE_* variables, not the usual Homebrew/SDK folders (tests). */
  toolFallbacks?: boolean;
}

export async function doctor(opts: DoctorOptions = {}): Promise<Check[]> {
  const env = opts.env ?? process.env;
  const root = opts.root ?? ROOT;
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  // Node
  const nodeVersion = opts.nodeVersion ?? process.versions.node;
  const major = Number(nodeVersion.split(".")[0]);
  add(
    major >= MIN_NODE_MAJOR
      ? { id: "node", label: "Node.js", status: "ok", detail: `v${nodeVersion}`, neededFor: "running the agent (TypeScript sources and node:sqlite)" }
      : {
          id: "node", label: "Node.js", status: "fail", detail: `v${nodeVersion}; ${MIN_NODE_MAJOR} or later is required`, neededFor: "running the agent (TypeScript sources and node:sqlite)",
          fix: `brew install node   (or, with nvm: nvm install ${MIN_NODE_MAJOR} && nvm use ${MIN_NODE_MAJOR})`,
        },
  );

  // Dependencies (installed from the lockfile)
  const depsOk = existsSync(join(root, "node_modules", ".pnpm")) && existsSync(join(root, "packages", "capture-agent", "node_modules", "fastify"));
  add(
    depsOk
      ? { id: "dependencies", label: "Dependencies", status: "ok", detail: "installed (node_modules)", neededFor: "running the agent and building the UI" }
      : {
          id: "dependencies", label: "Dependencies", status: "fail", detail: "not installed", neededFor: "running the agent and building the UI",
          fix: `cd ${root} && corepack enable pnpm && pnpm install --frozen-lockfile`,
        },
  );

  // Web build
  const web = await webBuildState(root);
  add(
    web.state === "current"
      ? { id: "web_build", label: "Web UI build", status: "ok", detail: `apps/web/dist (built from ${web.built?.slice(0, 12)})`, neededFor: "the browser UI the agent serves" }
      : {
          id: "web_build", label: "Web UI build", status: "warn",
          detail: web.state === "missing" ? "not built" : web.state === "dirty" ? "the sources have uncommitted changes" : `built from ${web.built?.slice(0, 12) ?? "an unknown commit"}, checkout is at ${web.head?.slice(0, 12)}`,
          neededFor: "the browser UI the agent serves", fix: "nexus-mobile start builds it when needed, or run: pnpm build:web",
        },
  );

  // Android
  const fallbacks = opts.toolFallbacks ?? true;
  const adb = locateAdb(env, fallbacks);
  if (adb) {
    const v = await run(adb, ["version"], { timeoutMs: 10_000 });
    const version = /Android Debug Bridge version (\S+)/.exec(v.stdout)?.[1];
    add(
      v.code === 0
        ? { id: "adb", label: "adb (Android)", status: "ok", detail: `${adb}${version ? ` (${version})` : ""}`, neededFor: "Android capture" }
        : { id: "adb", label: "adb (Android)", status: "warn", detail: `${adb} did not run: ${(v.stderr || v.stdout).trim().slice(0, 200)}`, neededFor: "Android capture", fix: "brew reinstall --cask android-platform-tools" },
    );
  } else {
    add({ id: "adb", label: "adb (Android)", status: "warn", detail: "not found on PATH, in NEXUS_MOBILE_ADB, Homebrew or the Android SDK", neededFor: "Android capture", fix: "brew install --cask android-platform-tools   (or set NEXUS_MOBILE_ADB to the adb binary)" });
  }

  // iOS: libimobiledevice and devicectl
  const ios = new IosCli(env, { fallbacks });
  const tools = await ios.tools();
  const missing = (["idevice_id", "idevicepair", "ideviceinfo", "idevicesyslog"] as const).filter((n) => !tools[n === "idevice_id" ? "ideviceId" : n]);
  add(
    missing.length === 0
      ? { id: "libimobiledevice", label: "libimobiledevice (iOS)", status: "ok", detail: `${tools.idevicesyslog}${tools.version ? ` (${tools.version})` : ""}`, neededFor: "iOS capture: device list, trust, clock and the log stream" }
      : {
          id: "libimobiledevice", label: "libimobiledevice (iOS)", status: "warn", detail: `missing: ${missing.join(", ")}`, neededFor: "iOS capture: device list, trust, clock and the log stream",
          fix: "brew install libimobiledevice   (or set NEXUS_MOBILE_IDEVICE_DIR to the folder that holds these tools)",
        },
  );
  const dc = await ios.devicectlAvailability({ refresh: true });
  add(
    dc.available
      ? { id: "devicectl", label: "Xcode devicectl (iOS)", status: "ok", detail: `${dc.version}${dc.developerDir ? ` via DEVELOPER_DIR=${dc.developerDir}` : ""}`, neededFor: "iOS: Developer Mode, installed apps, which app a log line came from, relaunch with debug mode" }
      : {
          id: "devicectl", label: "Xcode devicectl (iOS)", status: "warn", detail: dc.explanation, neededFor: "iOS: Developer Mode, installed apps, which app a log line came from, relaunch with debug mode",
          fix: "Install Xcode 15 or later from the App Store and open it once, or set NEXUS_MOBILE_DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer. The agent never changes xcode-select.",
        },
  );

  // Port
  const port = agentPort(env);
  const paths = dataPaths(locateDataDir(env).dir);
  const lock = runningAgent(paths.lock);
  const badPort = portProblem(port);
  if (badPort) {
    add({ id: "port", label: "Port", status: "fail", detail: `NEXUS_MOBILE_PORT=${envValue(env, "PORT")} ${badPort}`, neededFor: "the agent's loopback listener", fix: "unset NEXUS_MOBILE_PORT (4173), or set another port, e.g. NEXUS_MOBILE_PORT=4180" });
  } else if (lock && lock.port === port) {
    add({ id: "port", label: "Port", status: "ok", detail: `127.0.0.1:${port} is in use by this agent (pid ${lock.pid})`, neededFor: "the agent's loopback listener" });
  } else if (await portFree(port)) {
    add({ id: "port", label: "Port", status: "ok", detail: `127.0.0.1:${port} is free`, neededFor: "the agent's loopback listener" });
  } else {
    add({ id: "port", label: "Port", status: "fail", detail: `127.0.0.1:${port} is in use by another program`, neededFor: "the agent's loopback listener", fix: `stop the other program (lsof -nP -iTCP:${port} -sTCP:LISTEN shows it), or start on another port: NEXUS_MOBILE_PORT=${nextPort(port)} nexus-mobile start` });
  }

  // Data dir
  add(dataDirCheck(paths.dir));
  return checks;
}

function dataDirCheck(dir: string): Check {
  const base = { id: "data_dir", label: "Data directory", neededFor: "sessions, the token, logs and backups" };
  if (!existsSync(dir)) return { ...base, status: "ok", detail: `${dir} (created 0700 on first start)` };
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) return { ...base, status: "fail", detail: `${dir} is ${st.isSymbolicLink() ? "a symbolic link" : "not a directory"}`, fix: "point NEXUS_MOBILE_DATA_DIR at a real directory you own" };
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return { ...base, status: "fail", detail: `${dir} is owned by uid ${st.uid}`, fix: "use a directory you own (NEXUS_MOBILE_DATA_DIR)" };
  const notes: string[] = [];
  const loose: string[] = [];
  if ((st.mode & 0o077) !== 0) loose.push(`${dir} is 0${(st.mode & 0o777).toString(8)}`);
  const db = join(dir, "agent.sqlite");
  if (existsSync(db)) {
    if ((statSync(db).mode & 0o077) !== 0) loose.push(`agent.sqlite is 0${(statSync(db).mode & 0o777).toString(8)}`);
    const v = readSchemaVersion(db);
    if (v === null) notes.push("schema version unreadable");
    else if (v > SCHEMA_VERSION) return { ...base, status: "fail", detail: `${dir}: database schema v${v} is newer than this agent (v${SCHEMA_VERSION})`, fix: "update this checkout (git pull, then pnpm install --frozen-lockfile), or use another NEXUS_MOBILE_DATA_DIR" };
    else if (v < SCHEMA_VERSION) notes.push(`database schema v${v}; the next start backs it up to backups/ and migrates it to v${SCHEMA_VERSION}`);
    else notes.push(`database schema v${v}`);
  }
  if (loose.length) notes.push(`${loose.join(", ")}; the next start tightens these to 0700/0600`);
  return { ...base, status: loose.length ? "warn" : "ok", detail: `${dir}${notes.length ? `: ${notes.join("; ")}` : ""}`, ...(loose.length ? { fix: "nothing to do by hand: nexus-mobile start tightens them" } : {}) };
}

/** Read-only look at the schema version; never creates or changes a file. */
function readSchemaVersion(path: string): number | null {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return schemaVersion(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function nextPort(port: number): number {
  let p = port + 7;
  while (portProblem(p)) p++;
  return p;
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

export function formatChecks(checks: Check[]): string {
  const mark: Record<CheckStatus, string> = { ok: "ok  ", warn: "WARN", fail: "FAIL" };
  const lines: string[] = [];
  for (const c of checks) {
    lines.push(`${mark[c.status]}  ${c.label}: ${c.detail}`);
    if (c.status !== "ok") {
      lines.push(`      needed for: ${c.neededFor}`);
      if (c.fix) lines.push(`      fix: ${c.fix}`);
    }
  }
  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  lines.push("", fails ? `${fails} problem(s) stop the agent from starting.` : warns ? "The agent can start. Warnings limit what it can do (see 'needed for')." : "Everything is ready.");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// web build
// ---------------------------------------------------------------------------

export async function webBuildState(root = ROOT): Promise<{ state: "missing" | "current" | "stale" | "dirty"; built: string | null; head: string | null }> {
  const dist = join(root, "apps", "web", "dist");
  const built = existsSync(join(dist, ".build-commit")) ? readFileSync(join(dist, ".build-commit"), "utf8").trim() : null;
  if (!existsSync(join(dist, "index.html"))) return { state: "missing", built, head: null };
  const head = await run("git", ["rev-parse", "HEAD"], { cwd: root });
  if (head.code !== 0) return { state: "current", built, head: null }; // not a git checkout: keep the build there is
  const sha = head.stdout.trim();
  const dirty = await run("git", ["status", "--porcelain", "--", "apps/web", "packages/event-engine"], { cwd: root });
  if (dirty.code === 0 && dirty.stdout.trim()) return { state: "dirty", built, head: sha };
  return { state: built === sha ? "current" : "stale", built, head: sha };
}

async function buildWeb(out: Out): Promise<boolean> {
  out("Building the web UI (pnpm build:web)…");
  const pnpm = onPath("pnpm", process.env);
  if (!pnpm) {
    out("pnpm is not on PATH. Fix: corepack enable pnpm");
    return false;
  }
  const code = await new Promise<number | null>((resolve) => {
    const p = spawn(pnpm, ["build:web"], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
    p.on("exit", (c) => resolve(c));
    p.on("error", () => resolve(null));
  });
  if (code !== 0) return false;
  const head = await run("git", ["rev-parse", "HEAD"], { cwd: ROOT });
  if (head.code === 0) writeFileSync(BUILD_STAMP, head.stdout.trim() + "\n");
  return true;
}

// ---------------------------------------------------------------------------
// running agent
// ---------------------------------------------------------------------------

/** The agent holding this data dir's lock, if it is still alive. */
export function runningAgent(lockPath: string): LockInfo | null {
  const l = readLock(lockPath);
  return l && pidAlive(l.pid) ? l : null;
}

async function isOurAgent(pid: number): Promise<boolean> {
  const r = await run("/bin/ps", ["-p", String(pid), "-o", "command="]);
  return r.code === 0 && r.stdout.includes("capture-agent/src/main.ts");
}

/** The agent answering /api/health on this port: a Milestone 8 agent or (legacy-ga4md, remove in M9) a Milestone 7 one. */
export async function health(port: number): Promise<{ name: string; version: string; startedAt: string } | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2_000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { name?: string; version?: string; startedAt?: string };
    return isAgentHealthName(j.name) ? { name: String(j.name), version: String(j.version), startedAt: String(j.startedAt) } : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function stopAgent(env: NodeJS.ProcessEnv, out: Out): Promise<boolean> {
  const paths = dataPaths(locateDataDir(env).dir);
  const lock = runningAgent(paths.lock);
  if (!lock) {
    out("The agent is not running.");
    return true;
  }
  // The agent's command line, or its answer on the lock's port (either agent name).
  if (!(await isOurAgent(lock.pid)) && !(await health(lock.port))) {
    out(`The lock names pid ${lock.pid}, which is not a Nexus Mobile agent. Nothing was stopped; the next start replaces the stale lock.`);
    return true;
  }
  out(`Stopping the agent (pid ${lock.pid}): captures stop and Android log tags are restored…`);
  process.kill(lock.pid, "SIGTERM");
  for (let i = 0; i < 100; i++) {
    if (!pidAlive(lock.pid)) {
      out("Stopped.");
      return true;
    }
    await sleep(250);
  }
  out(`The agent (pid ${lock.pid}) has not exited after 25 s. Its log says why: nexus-mobile logs -n 40`);
  return false;
}

// ---------------------------------------------------------------------------
// login item (user LaunchAgent)
// ---------------------------------------------------------------------------

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface LoginItemSpec {
  node: string;
  agentMain: string;
  workingDir: string;
  dataDir: string;
  env: Record<string, string>;
}

/** The LaunchAgent: restarted after a crash (non-zero exit or signal), not after a clean stop. */
export function loginItemPlist(spec: LoginItemSpec): string {
  const envEntries = Object.entries({ PATH: LOGIN_PATH, NEXUS_MOBILE_LOG_CONSOLE: "off", ...spec.env })
    .map(([k, v]) => `      <key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join("\n");
  const log = join(spec.dataDir, "logs", "launchd.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>${LOGIN_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
      <string>${xml(spec.node)}</string>
      <string>${xml(spec.agentMain)}</string>
    </array>
    <key>WorkingDirectory</key><string>${xml(spec.workingDir)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${envEntries}
    </dict>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key>
    <dict>
      <key>SuccessfulExit</key><false/>
    </dict>
    <key>ThrottleInterval</key><integer>30</integer>
    <key>ProcessType</key><string>Interactive</string>
    <key>StandardOutPath</key><string>${xml(log)}</string>
    <key>StandardErrorPath</key><string>${xml(log)}</string>
  </dict>
</plist>
`;
}

export interface LoginDeps {
  home: string;
  uid: number;
  launchctl: (args: string[]) => Promise<RunResult>;
}
const realLoginDeps = (): LoginDeps => ({ home: homedir(), uid: process.getuid?.() ?? 0, launchctl: (a) => run("/bin/launchctl", a) });
export const plistPath = (home: string, label: string = LOGIN_LABEL) => join(home, "Library", "LaunchAgents", `${label}.plist`);
// legacy-ga4md: the Milestone 7 plist. Remove in M9.
export const legacyPlistPath = (home: string) => plistPath(home, LEGACY_LOGIN_LABEL);

/**
 * Writes and bootstraps the LaunchAgent. A Milestone 7 login item
 * (LEGACY_LOGIN_LABEL) is replaced: booted out, its plist removed, then the
 * new plist written and bootstrapped. Each step is reported.
 */
export async function loginItemInstall(spec: LoginItemSpec, deps: LoginDeps, out: Out): Promise<boolean> {
  const path = plistPath(deps.home);
  mkdirSync(join(deps.home, "Library", "LaunchAgents"), { recursive: true });
  mkdirSync(join(spec.dataDir, "logs"), { recursive: true, mode: 0o700 });
  const domain = `gui/${deps.uid}`;
  // legacy-ga4md: replace the Milestone 7 login item. Remove in M9.
  const legacy = legacyPlistPath(deps.home);
  if (existsSync(legacy)) {
    const b = await deps.launchctl(["bootout", `${domain}/${LEGACY_LOGIN_LABEL}`]);
    out(b.code === 0 ? `Stopped the old login item ${LEGACY_LOGIN_LABEL} (launchctl bootout).` : `The old login item ${LEGACY_LOGIN_LABEL} was not loaded.`);
    rmSync(legacy);
    out(`Removed the old plist ${legacy}`);
  }
  await deps.launchctl(["bootout", `${domain}/${LOGIN_LABEL}`]); // replace an older copy; "not loaded" is fine
  writeFileSync(path, loginItemPlist(spec), { mode: 0o644 });
  out(`Wrote ${path}`);
  const r = await deps.launchctl(["bootstrap", domain, path]);
  if (r.code !== 0) {
    out(`launchctl bootstrap failed (${r.code}): ${(r.stderr || r.stdout).trim()}`);
    out(`The file ${path} was written; remove it with: nexus-mobile login-item remove`);
    return false;
  }
  out(`Loaded ${LOGIN_LABEL} (launchctl bootstrap).`);
  out(`Installed ${path}`);
  out(`The agent now starts at login and restarts after a crash (not after nexus-mobile stop). Its console output goes to ${join(spec.dataDir, "logs", "launchd.log")}.`);
  out("Remove it with: nexus-mobile login-item remove");
  return true;
}

/** Unloads and removes the login item, the Milestone 7 one included. */
export async function loginItemRemove(deps: LoginDeps, out: Out): Promise<void> {
  // legacy-ga4md: LEGACY_LOGIN_LABEL too. Remove in M9.
  for (const label of [LOGIN_LABEL, LEGACY_LOGIN_LABEL]) {
    const path = plistPath(deps.home, label);
    const r = await deps.launchctl(["bootout", `gui/${deps.uid}/${label}`]);
    if (r.code === 0) out(`Unloaded the login item ${label} (the agent got SIGTERM: captures stopped, log tags restored).`);
    if (existsSync(path)) {
      rmSync(path);
      out(`Removed ${path}`);
    } else if (label === LOGIN_LABEL) {
      out(`No login item at ${path}.`);
    }
  }
}

/** One line per installed login item, for status and login-item status. */
export async function loginItemState(deps: LoginDeps): Promise<string[]> {
  const lines: string[] = [];
  // legacy-ga4md: LEGACY_LOGIN_LABEL too. Remove in M9.
  for (const label of [LOGIN_LABEL, LEGACY_LOGIN_LABEL]) {
    const path = plistPath(deps.home, label);
    if (!existsSync(path)) continue;
    const r = await deps.launchctl(["print", `gui/${deps.uid}/${label}`]);
    lines.push(`${path} (${r.code === 0 ? "loaded" : "not loaded"})${label === LEGACY_LOGIN_LABEL ? "; this is the Milestone 7 login item: replace it with nexus-mobile login-item install" : ""}`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// uninstall
// ---------------------------------------------------------------------------

export interface UninstallPlan {
  remove: Array<{ path: string; what: string }>;
  keep: Array<{ path: string; what: string; how: string }>;
}

/**
 * `dataDirs`: the data directory in use, then (legacy-ga4md, remove in M9) a
 * Milestone 7 directory left next to it. --delete-data removes every one
 * listed, and the plan names each.
 */
export function uninstallPlan(opts: { root: string; dataDirs: string[]; home: string; deleteData: boolean }): UninstallPlan {
  const remove: UninstallPlan["remove"] = [];
  const keep: UninstallPlan["keep"] = [];
  const plist = plistPath(opts.home);
  if (existsSync(plist)) remove.push({ path: plist, what: "the login item (LaunchAgent); it is unloaded first" });
  // legacy-ga4md: the Milestone 7 login item. Remove in M9.
  if (existsSync(legacyPlistPath(opts.home))) remove.push({ path: legacyPlistPath(opts.home), what: "the Milestone 7 login item (LaunchAgent); it is unloaded first" });
  const dist = join(opts.root, "apps", "web", "dist");
  if (existsSync(dist)) remove.push({ path: dist, what: "the built web UI" });
  for (const nm of [join(opts.root, "node_modules"), ...["apps/web", "packages/event-engine", "packages/capture-agent"].map((p) => join(opts.root, p, "node_modules"))]) {
    if (existsSync(nm)) remove.push({ path: nm, what: "dependencies installed by pnpm install" });
  }
  for (const [i, dir] of opts.dataDirs.entries()) {
    if (!existsSync(dir)) continue;
    const which = i === 0 ? "the data directory" : "the Milestone 7 data directory (not in use)";
    if (opts.deleteData) remove.push({ path: dir, what: `${which}: every session, rule set, setting, log and backup` });
    else keep.push({ path: dir, what: `${which} (sessions, rule sets, settings, logs, backups)`, how: "nexus-mobile uninstall --yes --delete-data" });
  }
  keep.push({ path: opts.root, what: "this source checkout", how: `rm -rf "${opts.root}"` });
  keep.push({ path: "(Homebrew)", what: "adb and libimobiledevice, if you installed them for this tool", how: "brew uninstall --cask android-platform-tools; brew uninstall libimobiledevice" });
  return { remove, keep };
}

export function formatUninstallPlan(p: UninstallPlan): string {
  const l: string[] = ["Stops the agent first if it is running (captures stop, Android log tags are restored).", "", "Removes:"];
  if (!p.remove.length) l.push("  (nothing)");
  for (const r of p.remove) l.push(`  ${r.path}\n      ${r.what}`);
  l.push("", "Keeps:");
  for (const k of p.keep) l.push(`  ${k.path}\n      ${k.what}\n      to remove it: ${k.how}`);
  return l.join("\n");
}

// ---------------------------------------------------------------------------
// logs
// ---------------------------------------------------------------------------

function printLog(file: string, n: number, json: boolean, out: Out) {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  for (const l of lines.slice(-n)) out(json ? l : textLine(l));
}
function textLine(l: string): string {
  try {
    return formatText(JSON.parse(l) as Record<string, string>);
  } catch {
    return l;
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const HELP = `nexus-mobile: Nexus Mobile (run from this checkout)

  nexus-mobile doctor [--json]                 check what the agent needs, with the exact fix for each problem
  nexus-mobile start [--background] [--open] [--no-build]
                                               start the agent on 127.0.0.1 (foreground by default; Ctrl-C stops it cleanly)
  nexus-mobile stop                            stop a running agent (captures stop, Android log tags are restored)
  nexus-mobile status                          is it running, where are its files
  nexus-mobile open                            open the UI in your browser
  nexus-mobile logs [-n N] [-f] [--json]       show the application log
  nexus-mobile login-item install|remove|status
                                               optional: start the agent at login (~/Library/LaunchAgents/${LOGIN_LABEL}.plist)
  nexus-mobile uninstall [--yes] [--delete-data]
                                               without --yes, only prints what it would remove; keeps your data unless --delete-data

Environment: NEXUS_MOBILE_DATA_DIR, NEXUS_MOBILE_PORT, NEXUS_MOBILE_LOG_LEVEL, NEXUS_MOBILE_ADB, NEXUS_MOBILE_IDEVICE_DIR, NEXUS_MOBILE_DEVELOPER_DIR (see README).`;

// ---------------------------------------------------------------------------
// data directory (Milestone 8)
// ---------------------------------------------------------------------------

/**
 * legacy-ga4md (remove in M9): what status says about the Milestone 7 data
 * directory: still in use (and when it moves), or left over next to the new one.
 */
export function dataDirNotes(loc: DataDirLocation): string[] {
  if (loc.source === "legacy_default") {
    const holder = runningAgent(join(loc.legacyDir, "agent.lock"));
    return holder
      ? [`            This is the Milestone 7 location. The running agent (pid ${holder.pid}) uses it; the first start after it stops moves it to ${loc.target}.`]
      : [
          `            This is the Milestone 7 location; the next agent start moves it to ${loc.target}.`,
          "            If a start already skipped the move, the log says why: nexus-mobile logs | grep data_dir.adopt_skipped",
        ];
  }
  if (loc.source === "default" && loc.legacyLeftOver) {
    const holder = runningAgent(join(loc.legacyDir, "agent.lock"));
    return [
      `Old data dir: ${loc.legacyDir} is still there and is not used (it was left alone; remove it yourself when you no longer need it).`,
      ...(holder ? [`            A Milestone 7 agent (pid ${holder.pid}) is running on it. Stop it with: NEXUS_MOBILE_DATA_DIR="${loc.legacyDir}" nexus-mobile stop`] : []),
    ];
  }
  return [];
}

/**
 * Adopts the Milestone 7 directory before the launcher creates anything in a
 * data dir (start --background, login-item install). Reported on the terminal
 * and in the application log, as the agent does when it adopts it itself.
 */
export function adoptForLauncher(loc: DataDirLocation, out: Out, deps: { rename?: (from: string, to: string) => void } = {}): string {
  const { dir, adoption } = adoptLegacyDataDir(loc, deps);
  if (!adoption) return dir;
  out(adoptionLine(adoption));
  const log = createLogger({ dir: join(dir, "logs"), console: "off" });
  if (adoption.outcome === "adopted") log.info("data_dir.adopted", { from: adoption.from, to: adoption.to });
  else log.warn("data_dir.adopt_skipped", { from: adoption.from, to: adoption.to, reason: adoption.reason, detail: adoption.detail });
  return dir;
}

// legacy-ga4md: the launcher's report of an adoption. Remove in M9.
export function adoptionLine(a: Adoption): string {
  return a.outcome === "adopted"
    ? `Moved the data directory ${a.from} to ${a.to} (data_dir.adopted).`
    : `Kept using ${a.from} for now: it was not moved to ${a.to} (data_dir.adopt_skipped: ${a.reason}; ${a.detail}).`;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

export interface MainOptions {
  env?: NodeJS.ProcessEnv;
  /** Where the old-variable notice goes (stderr). */
  err?: Out;
  home?: string;
  loginDeps?: LoginDeps;
}

export async function main(argv: string[], out: Out = (s) => process.stdout.write(s + "\n"), opts: MainOptions = {}): Promise<number> {
  const [cmd, ...rest] = argv;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const loginDeps = () => opts.loginDeps ?? realLoginDeps();
  const flag = (f: string) => rest.includes(f);
  // legacy-ga4md: say once which old variable names are in use. Remove in M9.
  const notice = legacyEnvNotice(legacyEnvUses(env));
  if (notice) (opts.err ?? ((s: string) => process.stderr.write(s + "\n")))(`note: ${notice}`);
  // Children (the agent) and the login item get every variable under its new name.
  const childEnv = withCurrentEnvNames(env);
  const loc = locateDataDir(env, home);
  let paths = dataPaths(loc.dir);
  const port = agentPort(env);
  const url = `http://127.0.0.1:${port}/`;

  switch (cmd) {
    case "doctor": {
      const checks = await doctor({ env });
      out(flag("--json") ? JSON.stringify(checks, null, 2) : formatChecks(checks));
      return checks.some((c) => c.status === "fail") ? 1 : 0;
    }

    case "start": {
      const checks = await doctor({ env });
      const blocking = checks.filter((c) => c.status === "fail");
      if (blocking.length) {
        out(formatChecks(checks));
        return 1;
      }
      for (const c of checks.filter((x) => x.status === "warn" && x.id !== "web_build")) out(`note: ${c.label}: ${c.detail} (needed for ${c.neededFor}). Fix: ${c.fix}`);
      const lock = runningAgent(paths.lock);
      if (lock) {
        const h = await health(lock.port);
        out(`Already running (pid ${lock.pid}) at http://127.0.0.1:${lock.port}/${h ? `, version ${h.version}` : ""}`);
        return 0;
      }
      if (!flag("--no-build")) {
        const web = await webBuildState();
        if (web.state !== "current" && !(await buildWeb(out))) {
          out("The web UI build failed. The agent can still start (the UI page will say it is not built): nexus-mobile start --no-build");
          return 1;
        }
      }
      if (flag("--background")) {
        paths = dataPaths(adoptForLauncher(loc, out));
        prepareDataDir(paths.dir);
        mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
        const consoleLog = join(paths.logs, "console.log");
        const fd = openSync(consoleLog, "a", 0o600);
        const child = spawn(process.execPath, [AGENT_MAIN], { cwd: ROOT, env: { ...childEnv, NEXUS_MOBILE_LOG_CONSOLE: "off" }, detached: true, stdio: ["ignore", fd, fd] });
        closeSync(fd);
        let exited: number | null = null;
        child.on("exit", (c) => (exited = c ?? 1));
        child.unref();
        for (let i = 0; i < 60 && exited === null; i++) {
          if (await health(port)) {
            out(`Started in the background (pid ${child.pid}): ${url}`);
            out(`Stop it with: nexus-mobile stop    Log: nexus-mobile logs -f`);
            if (flag("--open")) await run("/usr/bin/open", [url]);
            return 0;
          }
          await sleep(250);
        }
        out(`The agent did not come up. Its output (${consoleLog}):`);
        out(readFileSync(consoleLog, "utf8").split("\n").slice(-15).join("\n"));
        return 1;
      }
      // Foreground: the agent adopts the Milestone 7 directory itself and logs it.
      const child = spawn(process.execPath, [AGENT_MAIN], { cwd: ROOT, env: childEnv, stdio: "inherit" });
      // The terminal's Ctrl-C reaches the agent directly (same process group); wait for its cleanup.
      for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
      if (flag("--open")) {
        void (async () => {
          for (let i = 0; i < 60; i++) {
            if (await health(port)) return void (await run("/usr/bin/open", [url]));
            await sleep(250);
          }
        })();
      }
      return await new Promise<number>((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
    }

    case "stop":
      return (await stopAgent(env, out)) ? 0 : 1;

    case "status": {
      const lock = runningAgent(paths.lock);
      const h = lock ? await health(lock.port) : null;
      out(lock ? `Running: pid ${lock.pid}, http://127.0.0.1:${lock.port}/, since ${lock.startedAt}${h ? `, version ${h.version}` : " (not answering on /api/health)"}` : "Not running.");
      out(`Data dir:   ${paths.dir}`);
      for (const l of dataDirNotes(loc)) out(l);
      out(`Log:        ${join(paths.logs, LOG_FILE)}`);
      const items = await loginItemState(loginDeps());
      if (!items.length) out("Login item: not installed");
      for (const [i, l] of items.entries()) out(`${i === 0 ? "Login item:" : "           "} ${l}`);
      return lock ? 0 : 3;
    }

    case "open": {
      const lock = runningAgent(paths.lock);
      if (!lock) {
        out("The agent is not running. Start it with: nexus-mobile start --open");
        return 1;
      }
      await run("/usr/bin/open", [`http://127.0.0.1:${lock.port}/`]);
      return 0;
    }

    case "logs": {
      const i = rest.indexOf("-n");
      const n = i >= 0 ? Math.max(1, Number(rest[i + 1]) || 50) : 50;
      const file = join(paths.logs, LOG_FILE);
      if (!existsSync(file)) {
        out(`No log yet at ${file}.`);
        return 0;
      }
      printLog(file, n, flag("--json"), out);
      if (!flag("-f")) return 0;
      let size = statSync(file).size;
      watchFile(file, { interval: 500 }, (cur) => {
        if (cur.size < size) size = 0; // rotated
        if (cur.size === size) return;
        const buf = readFileSync(file).subarray(size);
        size = cur.size;
        for (const l of buf.toString("utf8").split("\n").filter(Boolean)) out(flag("--json") ? l : textLine(l));
      });
      return await new Promise<number>(() => {});
    }

    case "login-item": {
      const deps = loginDeps();
      const sub = rest[0];
      if (sub === "status") {
        const items = await loginItemState(deps);
        out(items.length ? items.map((l) => `Installed: ${l}`).join("\n") : "Not installed.");
        return 0;
      }
      if (sub === "remove") {
        await loginItemRemove(deps, out);
        return 0;
      }
      if (sub === "install") {
        if (runningAgent(paths.lock)) {
          out("An agent is already running for this data dir. Stop it first (nexus-mobile stop), then install the login item.");
          return 1;
        }
        if ((await webBuildState()).state !== "current" && !(await buildWeb(out))) return 1;
        // Before the plist names <data dir>/logs: a Milestone 7 directory moves first.
        paths = dataPaths(adoptForLauncher(loc, out));
        const node = onPath("node", env) ?? process.execPath;
        const keep: Record<string, string> = {};
        for (const name of ["DATA_DIR", "PORT", "LOG_LEVEL", "ADB", "IDEVICE_DIR", "DEVELOPER_DIR"]) {
          const k = `NEXUS_MOBILE_${name}`;
          if (childEnv[k]) keep[k] = childEnv[k];
        }
        return (await loginItemInstall({ node, agentMain: AGENT_MAIN, workingDir: ROOT, dataDir: paths.dir, env: keep }, deps, out)) ? 0 : 1;
      }
      out("usage: nexus-mobile login-item install|remove|status");
      return 2;
    }

    case "uninstall": {
      const deleteData = flag("--delete-data");
      // legacy-ga4md: a Milestone 7 data directory left next to the new one is listed too. Remove in M9.
      const dataDirs = [paths.dir, ...(loc.source === "default" && loc.legacyLeftOver ? [loc.legacyDir] : [])].filter((d) => existsSync(d));
      const plan = uninstallPlan({ root: ROOT, dataDirs, home, deleteData });
      out(formatUninstallPlan(plan));
      if (!flag("--yes")) {
        out("\nNothing was removed. To do this: nexus-mobile uninstall --yes" + (deleteData ? " --delete-data" : ""));
        return 0;
      }
      if (deleteData && dataDirs.length) {
        for (const d of dataDirs.slice(1)) {
          const holder = runningAgent(join(d, "agent.lock"));
          if (holder) {
            out(`An agent (pid ${holder.pid}) is running on ${d}. Stop it first: NEXUS_MOBILE_DATA_DIR="${d}" nexus-mobile stop. Nothing was removed.`);
            return 1;
          }
        }
        const ci = rest.indexOf("--confirm");
        let phrase = ci >= 0 ? rest[ci + 1] ?? "" : "";
        if (!phrase && process.stdin.isTTY) {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          phrase = await rl.question(`\nType "${DELETE_DATA_PHRASE}" to delete ${dataDirs.join(" and ")}: `);
          rl.close();
        }
        if (phrase.trim().toLowerCase() !== DELETE_DATA_PHRASE) {
          out("The phrase did not match. Nothing was removed.");
          return 1;
        }
      }
      if (!(await stopAgent(env, out))) return 1;
      let loginItemsRemoved = false;
      for (const r of plan.remove) {
        if (r.path === plistPath(home) || r.path === legacyPlistPath(home)) {
          if (!loginItemsRemoved) await loginItemRemove(loginDeps(), out);
          loginItemsRemoved = true;
        } else {
          rmSync(r.path, { recursive: true, force: true });
          out(`Removed ${r.path}`);
        }
      }
      out("Done.");
      return 0;
    }

    case undefined:
    case "help":
    case "--help":
    case "-h":
      out(HELP);
      return 0;

    default:
      out(`unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
