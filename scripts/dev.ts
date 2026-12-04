/**
 * `pnpm dev`: the capture agent plus the Vite dev server, in one terminal.
 *
 * The agent gets the Vite origins in NEXUS_MOBILE_ALLOWED_ORIGINS. Both children get
 * every variable under its new name (old names are reported here, once). Ctrl-C reaches both
 * (same process group); if either exits on its own, the other gets SIGTERM, which
 * the agent handles by stopping captures and restoring the device log tags.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { envValue, legacyEnvNotice, legacyEnvUses, withCurrentEnvNames } from "../packages/event-engine/src/env.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const viteOrigins = ["http://127.0.0.1:5173", "http://localhost:5173"];
const notice = legacyEnvNotice(legacyEnvUses(process.env));
if (notice) console.warn(`[dev] ${notice}`);
const extra = (envValue(process.env, "ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const children: Array<{ name: string; proc: ChildProcess }> = [];
function run(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const proc = spawn(cmd, args, { cwd: root, env: { ...withCurrentEnvNames(process.env), ...env }, stdio: "inherit" });
  children.push({ name, proc });
  proc.on("exit", (code, signal) => {
    console.log(`[dev] ${name} exited (${signal ?? code})`);
    for (const c of children) if (c.proc !== proc && c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGTERM");
    if (children.every((c) => c.proc.exitCode !== null || c.proc.signalCode !== null)) process.exit(code ?? 0);
  });
}

run("agent", process.execPath, ["packages/capture-agent/src/main.ts"], {
  NEXUS_MOBILE_ALLOWED_ORIGINS: [...new Set([...viteOrigins, ...extra])].join(","),
});
run("web", "pnpm", ["--filter", "@nexus-mobile/web", "exec", "vite"], {});

// The terminal sends SIGINT to the whole group; just wait for the children to finish their cleanup.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => {});
console.log("[dev] UI: http://127.0.0.1:5173   agent: http://127.0.0.1:4173");
