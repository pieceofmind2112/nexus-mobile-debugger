/**
 * Structured application log (Milestone 6).
 *
 * Every line is one JSON object: { ts, level, code, msg, ...fields }. Codes and
 * the fields each code may carry are listed in LOG_EVENTS; any other field is
 * dropped. That catalog is the guarantee that the log never holds the API
 * token, a captured parameter value or a raw device line: no code has a field
 * for one, and every string field is also scrubbed of registered secrets and
 * capped in length.
 *
 * Device ids appear only where the README already shows them (capture
 * lifecycle, pending tag restores).
 *
 * Output: <data dir>/logs/agent.log (0600, dir 0700), rotated by size, plus a
 * readable line on the console. The console is best effort: once a write to it
 * fails (EIO when the terminal that started the agent is gone, EPIPE when a
 * pipe reader quits), console output stops for good, `agent.console_lost` goes
 * to the file, and the file log carries on.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

type Spec = { msg: string; fields: readonly string[] };

/** Every code the agent logs, with its message and the only fields it may carry. */
export const LOG_EVENTS = {
  // lifecycle
  "agent.starting": { msg: "agent starting", fields: ["version", "pid", "node", "dataDir", "port"] },
  "agent.listening": { msg: "listening (loopback only)", fields: ["url", "dbPath", "tokenPath", "logPath"] },
  "agent.start_failed": { msg: "agent could not start", fields: ["errorCode", "message"] },
  "agent.stopping": { msg: "stopping captures and restoring device log tags", fields: ["signal"] },
  "agent.stopped": { msg: "agent stopped", fields: ["signal", "captures"] },
  "agent.shutdown_timeout": { msg: "shutdown timed out; killing collectors", fields: ["timeoutMs"] },
  "agent.uncaught_exception": { msg: "uncaught exception", fields: ["message", "stack"] },
  "agent.console_lost": { msg: "console output failed; logging to the file only from now on", fields: ["errorCode"] },
  "agent.lock_stale": { msg: "removed a lock left by an agent that is no longer running", fields: ["stalePid"] },
  // data dir and database
  "data.permissions_fixed": { msg: "tightened permissions", fields: ["path", "from", "to"] },
  "db.backup_created": { msg: "database backed up before migration", fields: ["path", "fromVersion", "toVersion", "bytes"] },
  "db.backups_pruned": { msg: "old database backups removed", fields: ["removed"] },
  "db.migrated": { msg: "database migrated", fields: ["applied", "version"] },
  "db.compacted": { msg: "database compacted", fields: ["bytesBefore", "bytesAfter", "trigger"] },
  // recovery after a crash or kill -9
  "recovery.session_closed": { msg: "session left active by a previous agent was closed", fields: ["sessionId", "deviceId", "platform", "previousStatus", "endReason", "endedAt"] },
  "recovery.collector_stopped": { msg: "stopped a log collector left running by the agent that was killed", fields: ["sessionId", "deviceId", "pid"] },
  "recovery.cleanup_pending": { msg: "log tags may still be VERBOSE; restored when the device is connected", fields: ["sessionId", "deviceId"] },
  "recovery.cleanup_done": { msg: "restored Firebase log tags", fields: ["sessionId", "deviceId"] },
  "recovery.cleanup_failed": { msg: "restoring log tags failed; will retry", fields: ["message"] },
  "recovery.debug_mode_on": { msg: "Firebase debug mode is on for an app on this device (reported only, not changed)", fields: ["deviceId", "app"] },
  // captures
  "capture.state": { msg: "capture state changed", fields: ["sessionId", "deviceId", "platform", "state", "events", "rawLines"] },
  "capture.stopped": { msg: "capture stopped", fields: ["sessionId", "deviceId", "platform", "status", "logTagsRestored", "debugWarning"] },
  "capture.status_notify_failed": { msg: "status notification failed", fields: ["message"] },
  "ios.app_launched": { msg: "launched app on iPhone", fields: ["deviceId", "app", "argument", "pid"] },
  // deletion and retention
  "sessions.deleted": { msg: "sessions deleted", fields: ["count", "trigger"] },
  "data.deleted_all": { msg: "all local capture data deleted", fields: ["sessions", "ruleSets", "sequences", "logs", "backups"] },
  "retention.run": { msg: "retention run", fields: ["trigger", "enabled", "deletedSessions", "deletedEvents", "deletedRawLines", "skippedActive", "skippedSaved", "bytesFreed"] },
  "retention.failed": { msg: "retention run failed", fields: ["trigger", "message"] },
  "settings.updated": { msg: "settings updated", fields: ["key"] },
  // saved events and runs (Milestone 12)
  "saved.event_changed": { msg: "saved event changed", fields: ["saved"] },
  "saved.run_changed": { msg: "saved run changed", fields: ["action"] },
  // sequences (Milestone 17): never a name, a step or a value
  "sequence.changed": { msg: "sequence changed", fields: ["action"] },
  // security
  "security.request_refused": { msg: "request refused", fields: ["status", "errorCode", "method", "path"] },
  "security.inline_script_unexpected": { msg: "index.html does not hold exactly one inline script; served without a script hash (the dark theme may flash)", fields: ["scriptCount", "expected"] },
} as const satisfies Record<string, Spec>;

export type LogCode = keyof typeof LOG_EVENTS;
type FieldValue = string | number | boolean | null | undefined | readonly (string | number)[];
export type LogFields = Record<string, FieldValue>;

export interface Logger {
  debug(code: LogCode, fields?: LogFields): void;
  info(code: LogCode, fields?: LogFields): void;
  warn(code: LogCode, fields?: LogFields): void;
  error(code: LogCode, fields?: LogFields): void;
  /** Strings that must never reach the log (the API token). */
  addSecret(s: string): void;
  readonly path: string | null;
}

export interface LoggerOptions {
  /** Directory for agent.log; null: console only. */
  dir: string | null;
  level?: LogLevel;
  maxBytes?: number;
  /** Rotated files kept (agent.log.1 … agent.log.N). */
  keep?: number;
  /** "text" (default), "json" or "off". */
  console?: "text" | "json" | "off";
  /** Console sink (tests). Default: stdout, and stderr for warn and error. A sink that throws is turned off. */
  write?: (line: string, level: LogLevel) => void;
  now?: () => Date;
}

/** Where console lines go. Never throws, and never lets a write error become an uncaught exception. */
export interface ConsoleSink {
  write(line: string, level: LogLevel): void;
  /** The error code of the first failed write (EIO, EPIPE, …); nothing is written after it. */
  readonly lostCode: string | null;
}

const errorCode = (e: unknown) => (e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : "write_failed");

/** A sink over two streams (stdout for debug/info, stderr for warn/error) that turns itself off after the first failure. */
export function createConsoleSink(out: NodeJS.WritableStream, err: NodeJS.WritableStream): ConsoleSink {
  let lostCode: string | null = null;
  const lose = (e: unknown) => {
    lostCode ??= errorCode(e);
  };
  // A failed write to a stream is reported as an 'error' event; with no listener it
  // is an uncaught exception, and logging that one to the same dead stream loops.
  out.on("error", lose);
  if (err !== out) err.on("error", lose);
  return {
    get lostCode() {
      return lostCode;
    },
    write(line, level) {
      if (lostCode) return;
      try {
        (level === "error" || level === "warn" ? err : out).write(line + "\n", (e) => e && lose(e));
      } catch (e) {
        lose(e);
      }
    },
  };
}

let processSink: ConsoleSink | null = null;
/** The process's stdout/stderr sink, created once so their error listeners are added once. */
export function processConsole(): ConsoleSink {
  return (processSink ??= createConsoleSink(process.stdout, process.stderr));
}

function functionSink(fn: (line: string, level: LogLevel) => void): ConsoleSink {
  let lostCode: string | null = null;
  return {
    get lostCode() {
      return lostCode;
    },
    write(line, level) {
      if (lostCode) return;
      try {
        fn(line, level);
      } catch (e) {
        lostCode = errorCode(e);
      }
    },
  };
}

export const LOG_FILE = "agent.log";
export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_LOG_KEEP = 5;
const MAX_STRING = 500;

export function parseLogLevel(v: string | undefined): LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(v ?? "") ? (v as LogLevel) : "info";
}

export function createLogger(opts: LoggerOptions): Logger {
  const min = LOG_LEVELS.indexOf(opts.level ?? "info");
  const maxBytes = opts.maxBytes ?? DEFAULT_LOG_MAX_BYTES;
  const keep = opts.keep ?? DEFAULT_LOG_KEEP;
  const consoleMode = opts.console ?? "text";
  const now = opts.now ?? (() => new Date());
  const secrets = new Set<string>();
  const path = opts.dir ? join(opts.dir, LOG_FILE) : null;
  let size = 0;
  if (opts.dir && path) {
    mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    chmodSync(opts.dir, 0o700);
    size = existsSync(path) ? statSync(path).size : 0;
    if (existsSync(path)) chmodSync(path, 0o600);
  }
  const sink: ConsoleSink | null = consoleMode === "off" ? null : opts.write ? functionSink(opts.write) : processConsole();
  let lostReported = false;

  const scrub = (s: string) => {
    let out = s;
    for (const t of secrets) out = out.split(t).join("[redacted-token]");
    return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…[${out.length - MAX_STRING} more chars]` : out;
  };
  const clean = (v: FieldValue): FieldValue => {
    if (typeof v === "string") return scrub(v);
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => (typeof x === "string" ? scrub(x) : x));
    return v;
  };

  const rotate = () => {
    if (!path) return;
    rmSync(`${path}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
    if (existsSync(path)) renameSync(path, `${path}.1`);
    size = 0;
  };

  const toFile = (json: string) => {
    if (!path) return;
    try {
      const bytes = Buffer.byteLength(json) + 1;
      if (size > 0 && size + bytes > maxBytes) rotate();
      appendFileSync(path, json + "\n", { mode: 0o600 });
      size += bytes;
    } catch {
      // A full disk must not take the agent down; the console still gets the line.
    }
  };
  const entryFor = (level: LogLevel, code: LogCode, fields: LogFields) => {
    const spec: Spec = LOG_EVENTS[code];
    const entry: Record<string, FieldValue> = { ts: now().toISOString(), level, code, msg: spec.msg };
    for (const k of spec.fields) if (fields[k] !== undefined) entry[k] = clean(fields[k]);
    return entry;
  };

  const emit = (level: LogLevel, code: LogCode, fields: LogFields = {}) => {
    if (LOG_LEVELS.indexOf(level) < min) return;
    // The failure is reported asynchronously by the stream, so it is recorded with the next line.
    if (sink?.lostCode && !lostReported) {
      lostReported = true;
      toFile(JSON.stringify(entryFor("warn", "agent.console_lost", { errorCode: sink.lostCode })));
    }
    const entry = entryFor(level, code, fields);
    const json = JSON.stringify(entry);
    toFile(json);
    sink?.write(consoleMode === "json" ? json : formatText(entry), level);
  };

  return {
    path,
    debug: (c, f) => emit("debug", c, f),
    info: (c, f) => emit("info", c, f),
    warn: (c, f) => emit("warn", c, f),
    error: (c, f) => emit("error", c, f),
    addSecret: (s) => {
      if (s) secrets.add(s);
    },
  };
}

/** `2026-12-03T21:09:01.123Z INFO  capture.state  capture state changed  sessionId=… state=running` */
export function formatText(entry: Record<string, FieldValue>): string {
  const { ts, level, code, msg, ...rest } = entry;
  const kv = Object.entries(rest)
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : typeof v === "string" && /\s/.test(v) ? JSON.stringify(v) : String(v)}`)
    .join(" ");
  return `${String(ts)} ${String(level).toUpperCase().padEnd(5)} ${String(code)}  ${String(msg)}${kv ? `  ${kv}` : ""}`;
}

/** A logger that drops everything (tests, library use). */
export const nullLogger: Logger = { path: null, debug() {}, info() {}, warn() {}, error() {}, addSecret() {} };
