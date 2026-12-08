/**
 * The agent started in the foreground outlives its console. On 2026-12-05 the
 * terminal running `nexus-mobile start` went away; every console write then
 * failed with EIO, each failure was an uncaught exception, and logging that
 * exception to the same dead console raised the next one.
 *
 * Here the real entry point (src/main.ts) runs with stdout and stderr on pipes
 * that the test then closes, so every console write fails (EPIPE; a vanished
 * terminal gives EIO, which takes the same path). The agent must keep
 * answering, keep its file log, and still shut down cleanly.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { waitFor } from "./helpers/fake-adb.ts";
import { freePort } from "./helpers/net.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
});

async function status(port: number, path: string): Promise<number | null> {
  try {
    return (await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(2000) })).status;
  } catch {
    return null;
  }
}

describe("lost console", () => {
  test("console writes failing (pipe closed) do not crash or loop the agent; /api/health keeps answering", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "nexus-mobile-console-lost-"));
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], {
      env: { ...process.env, NEXUS_MOBILE_DATA_DIR: dataDir, NEXUS_MOBILE_PORT: String(port), NEXUS_MOBILE_LOG_CONSOLE: "text", NEXUS_MOBILE_LOG_LEVEL: "info" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let exitCode: number | null = null;
    child.on("exit", (c) => (exitCode = c ?? -1));

    let consoleText = "";
    child.stdout!.on("data", (d: Buffer) => (consoleText += d.toString()));
    await waitFor(() => consoleText.includes("agent.listening"), 15_000, "agent listening");
    expect(await status(port, "/api/health")).toBe(200);

    // The console goes away.
    child.stdout!.destroy();
    child.stderr!.destroy();

    // Each refused request logs a warning, i.e. a write to the dead stderr.
    for (let i = 0; i < 10; i++) expect(await status(port, "/api/devices")).toBe(401);
    const log = join(dataDir, "logs", "agent.log");
    const entries = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { code: string; errorCode?: string; signal?: string });
    await waitFor(() => entries().some((e) => e.code === "agent.console_lost"), 5000, "console_lost logged");
    await new Promise((r) => setTimeout(r, 300));

    expect(exitCode).toBeNull();
    for (let i = 0; i < 3; i++) expect(await status(port, "/api/health")).toBe(200);
    const before = entries();
    expect(before.filter((e) => e.code === "agent.console_lost")).toEqual([expect.objectContaining({ errorCode: "EPIPE" })]);
    expect(before.some((e) => e.code === "agent.uncaught_exception")).toBe(false);
    // The file log is still written after the console failed.
    expect(before.filter((e) => e.code === "security.request_refused").length).toBeGreaterThanOrEqual(10);

    // Shutdown still logs to the file and exits cleanly instead of looping until the 20 s timeout.
    child.kill("SIGTERM");
    await waitFor(() => exitCode !== null, 10_000, "agent exit");
    expect(exitCode).toBe(0);
    const after = entries();
    expect(after.at(-1)).toEqual(expect.objectContaining({ code: "agent.stopped", signal: "SIGTERM" }));
    expect(after.some((e) => e.code === "agent.uncaught_exception")).toBe(false);
  }, 30_000);
});
