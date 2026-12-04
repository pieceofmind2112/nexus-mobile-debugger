/**
 * Where the agent's data directory is. Read-only: this never creates, moves
 * or changes anything (the agent adopts the old directory at start; see
 * capture-agent/src/runtime/data-dir.ts). Used by the agent, the launcher and
 * the Vite dev plugin (`@nexus-mobile/event-engine/data-dir`).
 *
 * Order:
 *  1. NEXUS_MOBILE_DATA_DIR;
 *  2. the same variable under its Milestone 7 name (envValue);
 *  3. ~/.nexus-mobile, if it exists;
 *  4. the Milestone 7 directory, if it exists (the agent moves it to ~/.nexus-mobile at its next start);
 *  5. ~/.nexus-mobile (created at first start).
 */
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ENV_PREFIX, envValue } from "./env.ts";

export const DATA_DIR_NAME = ".nexus-mobile";
// legacy-ga4md: the Milestone 7 data directory, adopted (renamed) at agent start. Remove in M9.
export const LEGACY_DATA_DIR_NAME = ".ga4-mobile-debugger";

export interface DataDirLocation {
  /** The directory in use now. */
  dir: string;
  /**
   * env / legacy_env: set by NEXUS_MOBILE_DATA_DIR / its Milestone 7 name;
   * default: ~/.nexus-mobile;
   * legacy_default: the Milestone 7 directory, which the next agent start moves to `target`.
   */
  source: "env" | "legacy_env" | "default" | "legacy_default";
  /** ~/.nexus-mobile */
  target: string;
  /** The Milestone 7 directory (LEGACY_DATA_DIR_NAME). */
  legacyDir: string;
  /** source "default" only: the old directory exists too. It is left alone and reported by `nexus-mobile status`. */
  legacyLeftOver: boolean;
}

const present = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

export function locateDataDir(env: Record<string, string | undefined> = process.env, home: string = homedir()): DataDirLocation {
  const target = join(home, DATA_DIR_NAME);
  const legacyDir = join(home, LEGACY_DATA_DIR_NAME);
  const base = { target, legacyDir, legacyLeftOver: false };
  // An empty variable means the default, as before.
  const fromEnv = envValue(env, "DATA_DIR");
  if (fromEnv) return { ...base, dir: fromEnv, source: env[`${ENV_PREFIX}DATA_DIR`] === undefined ? "legacy_env" : "env" };
  if (present(target)) return { ...base, dir: target, source: "default", legacyLeftOver: present(legacyDir) };
  // legacy-ga4md: the old default directory, until the agent adopts it. Remove in M9.
  if (present(legacyDir)) return { ...base, dir: legacyDir, source: "legacy_default" };
  return { ...base, dir: target, source: "default" };
}
