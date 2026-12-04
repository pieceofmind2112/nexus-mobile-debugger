/**
 * The agent's data directory: database, token, lock, logs, backups.
 * Private to the user: the directory is 0700 and every file in it 0600.
 * Where it is: locateDataDir (@nexus-mobile/event-engine/data-dir).
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import { locateDataDir } from "@nexus-mobile/event-engine/data-dir";
import type { Logger } from "./logger.ts";

export class AgentStartError extends Error {
  readonly code: string;
  readonly fix: string;
  constructor(code: string, message: string, fix: string) {
    super(message);
    this.code = code;
    this.fix = fix;
  }
}

/** The directory in use (see locateDataDir). */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return locateDataDir(env).dir;
}

export interface DataPaths {
  dir: string;
  db: string;
  token: string;
  lock: string;
  logs: string;
  backups: string;
}

export function dataPaths(dir: string): DataPaths {
  return {
    dir,
    db: join(dir, "agent.sqlite"),
    token: join(dir, "agent-token"),
    lock: join(dir, "agent.lock"),
    logs: join(dir, "logs"),
    backups: join(dir, "backups"),
  };
}

const modeOf = (p: string) => statSync(p).mode & 0o777;
const octal = (m: number) => `0${m.toString(8)}`;

/**
 * Creates the directory 0700 or tightens it. Refuses a symlink or a directory
 * owned by another user (data_dir_unsafe). Returns the fixes it made.
 */
export function prepareDataDir(dir: string, log?: Logger): Array<{ path: string; from: string; to: string }> {
  const fixes: Array<{ path: string; from: string; to: string }> = [];
  if (existsSync(dir)) {
    refuseUnsafe(dir, lstatSync(dir));
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fixes.push(...tighten(dir, 0o700));
  for (const f of fixes) log?.info("data.permissions_fixed", f);
  return fixes;
}

/** data_dir_unsafe: a symlink, not a directory, or owned by another user. */
function refuseUnsafe(dir: string, st: Stats) {
  if (st.isSymbolicLink()) {
    throw new AgentStartError("data_dir_unsafe", `the data directory ${dir} is a symbolic link`, "Point NEXUS_MOBILE_DATA_DIR at a real directory you own.");
  }
  if (!st.isDirectory()) throw new AgentStartError("data_dir_unsafe", `${dir} exists and is not a directory`, "Move it away or set NEXUS_MOBILE_DATA_DIR.");
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw new AgentStartError("data_dir_unsafe", `the data directory ${dir} is owned by another user (uid ${st.uid})`, "Use a directory you own (NEXUS_MOBILE_DATA_DIR).");
  }
}

/** chmod to `mode` if the path exists and is more permissive. */
export function tighten(path: string, mode: number): Array<{ path: string; from: string; to: string }> {
  if (!existsSync(path)) return [];
  const before = modeOf(path);
  if ((before & ~mode) === 0) return [];
  chmodSync(path, mode);
  return [{ path, from: octal(before), to: octal(mode) }];
}

/** The database and its WAL/SHM side files, 0600. */
export function secureDbFiles(dbPath: string, log?: Logger) {
  for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
    for (const f of tighten(p, 0o600)) log?.info("data.permissions_fixed", f);
  }
}
