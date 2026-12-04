/**
 * Environment variables, read the same way everywhere: the agent, the
 * launcher, the Vite config and `pnpm dev` (`bin/nexus-mobile`, a shell
 * script, repeats the rule for NODE). `NEXUS_MOBILE_<NAME>` wins; the
 * Milestone 7 name (LEGACY_ENV_PREFIX) is read only when the new one is unset.
 *
 * Dependency-free so the Vite config can import it (`@nexus-mobile/event-engine/env`).
 */

export const ENV_PREFIX = "NEXUS_MOBILE_";
// legacy-ga4md: the old variable prefix, read when the new name is unset. Remove in M9.
export const LEGACY_ENV_PREFIX = "GA4MD_";

/** Every variable the tools read, without the prefix. */
export const ENV_NAMES = [
  "PORT",
  "DATA_DIR",
  "DEVELOPER_DIR",
  "IDEVICE_DIR",
  "ADB",
  "NODE",
  "LOG_CONSOLE",
  "LOG_LEVEL",
  "ALLOWED_ORIGINS",
  "WEB_DIST",
] as const;
export type EnvName = (typeof ENV_NAMES)[number];

type Env = Record<string, string | undefined>;

/** `NEXUS_MOBILE_<name>`, else the Milestone 7 name, else undefined. An empty value counts as set, as before. */
export function envValue(env: Env, name: EnvName): string | undefined {
  const current = env[ENV_PREFIX + name];
  if (current !== undefined) return current;
  // legacy-ga4md: fall back to the old name. Remove in M9.
  return env[LEGACY_ENV_PREFIX + name];
}

export interface LegacyEnvUse {
  /** The old variable that is set (old prefix). Never its value. */
  name: string;
  /** The name to use instead, e.g. NEXUS_MOBILE_PORT. */
  use: string;
}

// legacy-ga4md: which old names are in effect, for one `config.legacy_env` report each. Remove in M9.
export function legacyEnvUses(env: Env): LegacyEnvUse[] {
  return ENV_NAMES.filter((n) => env[ENV_PREFIX + n] === undefined && env[LEGACY_ENV_PREFIX + n] !== undefined).map((n) => ({
    name: LEGACY_ENV_PREFIX + n,
    use: ENV_PREFIX + n,
  }));
}

// legacy-ga4md: one line for a person reading stderr. Remove in M9.
export function legacyEnvNotice(uses: LegacyEnvUse[]): string | null {
  if (uses.length === 0) return null;
  return `config.legacy_env: ${uses.map((u) => u.name).join(", ")} ${uses.length === 1 ? "is an old name" : "are old names"}; use ${uses.map((u) => u.use).join(", ")}. The old names stop working after Milestone 8.`;
}

/**
 * A copy of `env` for a child process or a LaunchAgent: every variable under
 * its new name, and no old name left (so the child does not report them again).
 */
export function withCurrentEnvNames(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !isLegacyName(k)) out[k] = v;
  for (const n of ENV_NAMES) {
    const v = envValue(env, n);
    if (v !== undefined) out[ENV_PREFIX + n] = v;
  }
  return out;
}

// legacy-ga4md: an old-prefix variable this project reads. Remove in M9.
const isLegacyName = (k: string) => k.startsWith(LEGACY_ENV_PREFIX) && (ENV_NAMES as readonly string[]).includes(k.slice(LEGACY_ENV_PREFIX.length));
