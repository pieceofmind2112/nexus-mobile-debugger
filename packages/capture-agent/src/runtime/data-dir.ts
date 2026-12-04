/**
 * The agent's data directory: database, token, lock, logs, backups.
 * Private to the user: the directory is 0700 and every file in it 0600.
 * Where it is: locateDataDir (@nexus-mobile/event-engine/data-dir).
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, renameSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import { locateDataDir, type DataDirLocation } from "@nexus-mobile/event-engine/data-dir";
import { pidAlive, readLock } from "./lock.ts";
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

/** The directory in use now, without adopting anything (see locateDataDir). */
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

// legacy-ga4md: adopting ~/.ga4-mobile-debugger as ~/.nexus-mobile. Remove in M9.
export type Adoption =
  | { outcome: "adopted"; from: string; to: string }
  | { outcome: "skipped"; from: string; to: string; reason: "locked" | "target_exists" | "rename_failed"; detail: string };

/**
 * Milestone 8 (legacy-ga4md, remove in M9): when the old default directory is
 * the one in use (location.source "legacy_default"), move it to the new
 * default with one rename() on the same filesystem. Never copies, never
 * deletes, leaves no symlink. Called before the database opens.
 *
 * Refused (data_dir_unsafe, the agent does not start) when the old directory
 * is a symlink, not a directory or someone else's, as for any data dir.
 * Skipped (this run keeps using the old directory) when a live agent holds its
 * lock, the new path appeared in the meantime, or the rename fails.
 */
export function adoptLegacyDataDir(
  location: DataDirLocation,
  deps: { rename?: (from: string, to: string) => void } = {},
): { dir: string; adoption: Adoption | null } {
  if (location.source !== "legacy_default") return { dir: location.dir, adoption: null };
  const from = location.legacyDir;
  const to = location.target;
  refuseUnsafe(from, lstatSync(from));
  const skip = (reason: "locked" | "target_exists" | "rename_failed", detail: string) => ({ dir: from, adoption: { outcome: "skipped" as const, from, to, reason, detail } });
  const held = readLock(join(from, "agent.lock"));
  if (held && pidAlive(held.pid)) return skip("locked", `a running agent (pid ${held.pid}, port ${held.port}) uses ${from}`);
  if (existsSync(to) || isSymlink(to)) return skip("target_exists", `${to} exists`);
  try {
    (deps.rename ?? renameSync)(from, to);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return skip("rename_failed", `${err.code ?? "error"}: ${err.message}`);
  }
  return { dir: to, adoption: { outcome: "adopted", from, to } };
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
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
