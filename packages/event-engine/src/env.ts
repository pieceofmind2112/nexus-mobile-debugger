/**
 * Environment variables, read the same way everywhere: the agent, the
 * launcher, the Vite config and `pnpm dev` (`bin/nexus-mobile`, a shell
 * script, repeats the rule for NODE): `NEXUS_MOBILE_<NAME>`, nothing else.
 *
 * Dependency-free so the Vite config can import it (`@nexus-mobile/event-engine/env`).
 */

export const ENV_PREFIX = "NEXUS_MOBILE_";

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

/** `NEXUS_MOBILE_<name>`, or undefined. An empty value counts as set, as before. */
export function envValue(env: Env, name: EnvName): string | undefined {
  return env[ENV_PREFIX + name];
}
