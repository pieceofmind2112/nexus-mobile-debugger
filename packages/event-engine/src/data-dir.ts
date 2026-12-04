/**
 * Where the agent's data directory is. Read-only: this never creates, moves
 * or changes anything. Used by the agent, the launcher and the Vite dev plugin
 * (`@nexus-mobile/event-engine/data-dir`).
 *
 * NEXUS_MOBILE_DATA_DIR when set and not empty, else ~/.nexus-mobile (created
 * at the agent's first start).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { envValue } from "./env.ts";

export const DATA_DIR_NAME = ".nexus-mobile";

export interface DataDirLocation {
  /** The directory in use. */
  dir: string;
  /** env: set by NEXUS_MOBILE_DATA_DIR; default: ~/.nexus-mobile. */
  source: "env" | "default";
}

export function locateDataDir(env: Record<string, string | undefined> = process.env, home: string = homedir()): DataDirLocation {
  // An empty variable means the default, as before.
  const fromEnv = envValue(env, "DATA_DIR");
  return fromEnv ? { dir: fromEnv, source: "env" } : { dir: join(home, DATA_DIR_NAME), source: "default" };
}
