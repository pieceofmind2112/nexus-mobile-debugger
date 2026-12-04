/**
 * One agent per data directory. A second agent would overwrite the token and,
 * worse, its startup recovery would close the first agent's live sessions.
 *
 * agent.lock (0600) holds { pid, port, startedAt }. A lock whose pid is no
 * longer running (the agent was killed with SIGKILL) is stale and replaced.
 */
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { AgentStartError } from "./data-dir.ts";
import type { Logger } from "./logger.ts";

export interface LockInfo {
  pid: number;
  port: number;
  startedAt: string;
}

export function readLock(path: string): LockInfo | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<LockInfo>;
    return typeof v.pid === "number" && Number.isInteger(v.pid) && v.pid > 0 ? { pid: v.pid, port: Number(v.port), startedAt: String(v.startedAt) } : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function acquireLock(path: string, info: LockInfo, log?: Logger): () => void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, JSON.stringify(info) + "\n");
      closeSync(fd);
      return () => {
        if (readLock(path)?.pid === info.pid) rmSync(path, { force: true });
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const held = readLock(path);
      if (held && held.pid !== info.pid && pidAlive(held.pid)) {
        throw new AgentStartError(
          "already_running",
          `another agent (pid ${held.pid}, port ${held.port}) is already using this data directory`,
          `Stop it first (nexus-mobile stop, or kill ${held.pid}), or use another NEXUS_MOBILE_DATA_DIR.`,
        );
      }
      log?.warn("agent.lock_stale", { stalePid: held?.pid ?? null });
      rmSync(path, { force: true });
    }
  }
  throw new AgentStartError("lock_failed", `could not create ${path}`, "Check the data directory's permissions.");
}
