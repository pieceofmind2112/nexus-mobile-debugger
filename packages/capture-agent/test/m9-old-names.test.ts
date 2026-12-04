/**
 * Milestone 9: the Milestone 7 names are no longer read anywhere.
 * An old data directory is neither found, adopted, reported nor deleted; old
 * variables, health names, login items and the old command do nothing; and
 * the strict leftover scan finds no old name in the code outside migration 8.
 *
 * Old names are built from parts so the scan never matches a test. Every home
 * directory and data directory here is scratch space: no test reaches the real
 * ~/.nexus-mobile or ~/Library.
 */
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { locateDataDir } from "@nexus-mobile/event-engine/data-dir";
import {
  LOGIN_LABEL,
  loginItemInstall,
  loginItemPlist,
  loginItemRemove,
  loginItemState,
  main,
  plistPath,
  stopAgent,
  uninstallPlan,
} from "../../../scripts/nexus-mobile.ts";
import { startAgent } from "../src/agent.ts";
import { FakeAdb } from "./helpers/fake-adb.ts";
import { freePort } from "./helpers/net.ts";

const OLD = ["ga4", "md"].join("");
const OLD_ENV = `${OLD.toUpperCase()}_`;
const OLD_DIR_NAME = `.${["ga4", "mobile", "debugger"].join("-")}`;
const OLD_HEALTH_NAME = `${["ga4", "mobile", "debugger"].join("-")}-agent`;
const OLD_LABEL = `local.${OLD}.agent`;

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const scratch = (p: string) => mkdtempSync(join(tmpdir(), `nexus-mobile-m9-${p}-`));

/** A home holding only a Milestone 7 data dir (0700, files 0600, a database and logs), as an M7 agent leaves it. */
function homeWithOldDir(): { home: string; old: string; target: string } {
  const home = scratch("home");
  const old = join(home, OLD_DIR_NAME);
  mkdirSync(join(old, "logs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(old, "backups"), { recursive: true, mode: 0o700 });
  chmodSync(old, 0o700);
  writeFileSync(join(old, "agent.sqlite"), "m7 database bytes\n", { mode: 0o600 });
  writeFileSync(join(old, "agent-token"), "m7token\n", { mode: 0o600 });
  writeFileSync(join(old, "logs", "agent.log"), '{"code":"agent.started"}\n', { mode: 0o600 });
  return { home, old, target: join(home, ".nexus-mobile") };
}

/** Every entry under `dir` (itself included): path, inode, mtime, size and mode. */
function snapshot(dir: string): Array<[string, number, number, number, number]> {
  const out: Array<[string, number, number, number, number]> = [];
  const walk = (p: string) => {
    const st = lstatSync(p);
    out.push([p.slice(dir.length) || "/", st.ino, st.mtimeMs, st.isDirectory() ? 0 : st.size, st.mode]);
    if (st.isDirectory()) for (const e of readdirSync(p).sort()) walk(join(p, e));
  };
  walk(dir);
  return out;
}

function sh(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: 60_000, encoding: "utf8" }, (err, stdout, stderr) => {
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

/** A stand-in for /api/health answering with `name`. */
async function healthServer(name: string): Promise<{ port: number; close: () => Promise<void> }> {
  const s: Server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/api/health" ? { ok: true, name, version: "9.9.9", startedAt: "2026-12-03T18:00:00.000Z" } : {}));
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as { port: number }).port;
  return { port, close: () => new Promise((r) => s.close(() => r())) };
}

const logLines = (dir: string) => readFileSync(join(dir, "logs", "agent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

afterEach(() => vi.restoreAllMocks());

describe("data directory: the Milestone 7 directory is not found, moved or changed", () => {
  test("locateDataDir: NEXUS_MOBILE_DATA_DIR, else ~/.nexus-mobile, even when only the old dir exists", () => {
    const { home, old } = homeWithOldDir();
    expect(locateDataDir({}, home)).toEqual({ dir: join(home, ".nexus-mobile"), source: "default" });
    expect(locateDataDir({ NEXUS_MOBILE_DATA_DIR: join(home, "x") }, home)).toEqual({ dir: join(home, "x"), source: "env" });
    expect(locateDataDir({ [`${OLD_ENV}DATA_DIR`]: old }, home)).toEqual({ dir: join(home, ".nexus-mobile"), source: "default" });
  });

  test("agent start on a home holding only the old dir: a new, empty ~/.nexus-mobile; the old dir exactly as it was", async () => {
    const { home, old, target } = homeWithOldDir();
    const before = snapshot(old);
    const loc = locateDataDir({}, home);
    const agent = await startAgent({ dataDir: loc.dir, port: await freePort(), webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
    try {
      expect(agent.paths.dir).toBe(target);
      expect(agent.repo.listRuleSetRows()).toEqual([]);
      const sessions = await agent.app.inject({ method: "GET", url: "/api/sessions", headers: { host: agent.url.replace("http://", ""), authorization: `Bearer ${agent.token}` } });
      expect(sessions.json().sessions).toEqual([]);
    } finally {
      await agent.shutdown("test");
    }
    expect(snapshot(old)).toEqual(before);
    expect(statSync(target).mode & 0o777).toBe(0o700);
    const log = readFileSync(join(target, "logs", "agent.log"), "utf8");
    expect(log).not.toContain(OLD_DIR_NAME);
    expect(log).not.toMatch(/data_dir\.adopt|legacy_env/);
  });

  test("the agent process: old variables alone have no effect and are not logged", async () => {
    const home = scratch("home");
    const oldData = join(scratch("data"), "d");
    const [port, oldPort] = [await freePort(), await freePort()];
    const child = spawn(process.execPath, [join(ROOT, "packages", "capture-agent", "src", "main.ts")], {
      env: {
        PATH: "/usr/bin:/bin", HOME: home, NEXUS_MOBILE_PORT: String(port), NEXUS_MOBILE_LOG_CONSOLE: "off", NEXUS_MOBILE_ADB: "/nonexistent/adb", NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent",
        [`${OLD_ENV}DATA_DIR`]: oldData, [`${OLD_ENV}PORT`]: String(oldPort), [`${OLD_ENV}LOG_LEVEL`]: "debug", [`${OLD_ENV}LOG_CONSOLE`]: "json",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout!.on("data", (d) => (output += d));
    child.stderr!.on("data", (d) => (output += d));
    try {
      let up = false;
      for (let i = 0; i < 80 && !up; i++) {
        up = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
        if (!up) await new Promise((r) => setTimeout(r, 100));
      }
      expect(up).toBe(true);
      expect(await fetch(`http://127.0.0.1:${oldPort}/api/health`).then((r) => r.ok, () => false)).toBe(false);
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => child.on("exit", r));
    }
    expect(existsSync(oldData)).toBe(false);
    const lines = logLines(join(home, ".nexus-mobile"));
    expect(lines.some((l) => l.level === "debug")).toBe(false);
    const text = JSON.stringify(lines) + output;
    expect(text).not.toContain(OLD_ENV);
    expect(text).not.toContain("legacy_env");
    expect(output).toBe("");
  }, 30_000);
});

describe("launcher: health names in status, stop and the already-running check", () => {
  const fakeDeps = (home: string) => ({ home, uid: 501, launchctl: async () => ({ code: 1, stdout: "", stderr: "" }) });

  test.each([
    ["nexus-mobile-agent", true],
    [OLD_HEALTH_NAME, false],
    ["something-else", false],
  ])("status: an agent answering as %s is recognised: %s", async (name, known) => {
    const h = await healthServer(name);
    try {
      const data = scratch("data");
      writeFileSync(join(data, "agent.lock"), JSON.stringify({ pid: process.pid, port: h.port, startedAt: "2026-12-03T18:00:00.000Z" }));
      const out: string[] = [];
      expect(await main(["status"], (s) => out.push(s), { env: { NEXUS_MOBILE_DATA_DIR: data }, home: scratch("home"), loginDeps: fakeDeps(scratch("home")) })).toBe(0);
      expect(out[0]).toBe(`Running: pid ${process.pid}, http://127.0.0.1:${h.port}/, since 2026-12-03T18:00:00.000Z${known ? ", version 9.9.9" : " (not answering on /api/health)"}`);
    } finally {
      await h.close();
    }
  });

  test("start: an agent answering as nexus-mobile-agent is already running", async () => {
    const h = await healthServer("nexus-mobile-agent");
    try {
      const data = scratch("data");
      writeFileSync(join(data, "agent.lock"), JSON.stringify({ pid: process.pid, port: h.port, startedAt: "x" }));
      const out: string[] = [];
      const env = { PATH: "", NEXUS_MOBILE_DATA_DIR: data, NEXUS_MOBILE_PORT: String(h.port), NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" };
      expect(await main(["start", "--no-build"], (s) => out.push(s), { env, home: scratch("home") })).toBe(0);
      expect(out.at(-1)).toBe(`Already running (pid ${process.pid}) at http://127.0.0.1:${h.port}/, version 9.9.9`);
    } finally {
      await h.close();
    }
  }, 30_000);

  test.each([
    ["nexus-mobile-agent", true],
    [OLD_HEALTH_NAME, false],
    ["something-else", false],
  ])("stop: a process whose port answers as %s is stopped: %s", async (name, stopped) => {
    const h = await healthServer(name);
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      const data = scratch("data");
      writeFileSync(join(data, "agent.lock"), JSON.stringify({ pid: child.pid, port: h.port, startedAt: "x" }));
      const out: string[] = [];
      expect(await stopAgent({ NEXUS_MOBILE_DATA_DIR: data }, (s) => out.push(s))).toBe(true);
      expect(out.join("\n")).toMatch(stopped ? /Stopped\./ : /not a Nexus Mobile agent\. Nothing was stopped/);
      expect(child.exitCode === null && child.signalCode === null).toBe(!stopped);
    } finally {
      child.kill("SIGKILL");
      await h.close();
    }
  }, 30_000);
});

describe("launcher: status, stop and uninstall name only the new directory", () => {
  const deps = (home: string) => ({ home, uid: 501, launchctl: async () => ({ code: 1, stdout: "", stderr: "" }) });

  test("only the old dir: status names ~/.nexus-mobile and says nothing about the old one; nothing is created or moved", async () => {
    const { home, old, target } = homeWithOldDir();
    const before = snapshot(old);
    const out: string[] = [];
    expect(await main(["status"], (s) => out.push(s), { env: {}, home, loginDeps: deps(home) })).toBe(3);
    expect(out).toContain(`Data dir:   ${target}`);
    expect(out.join("\n")).not.toContain(OLD_DIR_NAME);
    expect(existsSync(target)).toBe(false);
    expect(snapshot(old)).toEqual(before);
  });

  test("both present: status, stop and uninstall --delete-data mention only the new one", async () => {
    const { home, old, target } = homeWithOldDir();
    mkdirSync(target, { mode: 0o700 });
    const before = snapshot(old);
    const out: string[] = [];
    await main(["status"], (s) => out.push(s), { env: {}, home, loginDeps: deps(home) });
    expect(await main(["stop"], (s) => out.push(s), { env: { HOME: home }, home, loginDeps: deps(home) })).toBe(0);
    expect(await main(["uninstall", "--delete-data"], (s) => out.push(s), { env: {}, home, loginDeps: deps(home) })).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(`${target}\n      the data directory: every session`);
    expect(text).not.toContain(OLD_DIR_NAME);
    expect(text).not.toContain("Milestone 7");
    expect(text).toContain("Nothing was removed.");
    expect(existsSync(target)).toBe(true);
    expect(snapshot(old)).toEqual(before);
    const plan = uninstallPlan({ root: scratch("root"), dataDir: target, home, deleteData: true });
    expect(plan.remove.map((r) => r.path)).toContain(target);
    expect(JSON.stringify(plan)).not.toContain(OLD_DIR_NAME);
  });

  test("old variable names: nothing is reported on stderr, and they are not used", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out: string[] = [];
    const data = scratch("data");
    await main(["status"], (s) => out.push(s), { env: { [`${OLD_ENV}PORT`]: "4190", [`${OLD_ENV}DATA_DIR`]: data }, home: scratch("home"), loginDeps: deps(scratch("home")) });
    expect(write).not.toHaveBeenCalled();
    expect(out.join("\n")).not.toContain(data);
  });
});

describe("login item: only local.nexus-mobile.agent (fake launchctl, fake home with an old plist present)", () => {
  const spec = { node: "/usr/local/bin/node", agentMain: "/src/main.ts", workingDir: "/src", env: { NEXUS_MOBILE_PORT: "4180" } };
  function homeWithOldPlist() {
    const home = scratch("home");
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    const old = join(home, "Library", "LaunchAgents", `${OLD_LABEL}.plist`);
    writeFileSync(old, "<plist>m7</plist>");
    const calls: string[][] = [];
    const deps = { home, uid: 501, launchctl: async (a: string[]) => (calls.push(a), { code: 0, stdout: "", stderr: "" }) };
    return { home, old, calls, deps, oldStat: () => [statSync(old).ino, statSync(old).mtimeMs, readFileSync(old, "utf8")] };
  }

  test("install: bootout and bootstrap only the new label; the old plist is left alone", async () => {
    const { home, old, calls, deps, oldStat } = homeWithOldPlist();
    const before = oldStat();
    const data = scratch("data");
    const out: string[] = [];
    expect(await loginItemInstall({ ...spec, dataDir: data }, deps, (s) => out.push(s))).toBe(true);
    expect(calls).toEqual([
      ["bootout", "gui/501/local.nexus-mobile.agent"],
      ["bootstrap", "gui/501", plistPath(home)],
    ]);
    expect(oldStat()).toEqual(before);
    expect(plistPath(home)).toBe(join(home, "Library", "LaunchAgents", "local.nexus-mobile.agent.plist"));
    const plist = readFileSync(plistPath(home), "utf8");
    expect(plist).toBe(loginItemPlist({ ...spec, dataDir: data }));
    expect(plist).toContain(`<key>Label</key><string>${LOGIN_LABEL}</string>`);
    expect(plist).not.toContain(OLD);
    expect(out.join("\n")).not.toContain(OLD);
    expect(existsSync(old)).toBe(true);
  });

  test("status and remove: only the new label", async () => {
    const { home, calls, deps, oldStat } = homeWithOldPlist();
    const before = oldStat();
    expect(await loginItemState(deps)).toEqual([]);
    writeFileSync(plistPath(home), "new");
    expect(await loginItemState(deps)).toEqual([`${plistPath(home)} (loaded)`]);
    const out: string[] = [];
    await loginItemRemove(deps, (s) => out.push(s));
    expect(existsSync(plistPath(home))).toBe(false);
    expect(calls).toEqual([
      ["print", "gui/501/local.nexus-mobile.agent"],
      ["bootout", "gui/501/local.nexus-mobile.agent"],
    ]);
    expect(out.join("\n")).not.toContain(OLD);
    expect(oldStat()).toEqual(before);
  });

  test("the login-item and status commands mention only the new label", async () => {
    const { home, calls, deps, oldStat } = homeWithOldPlist();
    const before = oldStat();
    const out: string[] = [];
    await main(["login-item", "status"], (s) => out.push(s), { env: { NEXUS_MOBILE_DATA_DIR: scratch("data") }, home, loginDeps: deps });
    await main(["login-item", "remove"], (s) => out.push(s), { env: { NEXUS_MOBILE_DATA_DIR: scratch("data") }, home, loginDeps: deps });
    await main(["status"], (s) => out.push(s), { env: { NEXUS_MOBILE_DATA_DIR: scratch("data") }, home, loginDeps: deps });
    expect(out).toContain("Not installed.");
    expect(out).toContain("Login item: not installed");
    expect(out.join("\n") + JSON.stringify(calls)).not.toContain(OLD);
    expect(oldStat()).toEqual(before);
  });
});

describe("bin/", () => {
  test(`the old command is gone`, () => {
    expect(readdirSync(join(ROOT, "bin"))).toEqual(["nexus-mobile"]);
  });

  test("bin/nexus-mobile does not read the old Node.js variable", async () => {
    const dir = scratch("node");
    const marker = join(dir, "ran");
    writeFileSync(join(dir, "node"), `#!/bin/sh\ntouch "${marker}"\nexit 9\n`, { mode: 0o755 });
    const r = await sh(join(ROOT, "bin", "nexus-mobile"), ["help"], { PATH: "/usr/bin:/bin", HOME: scratch("home"), NEXUS_MOBILE_NODE: process.execPath, [`${OLD_ENV}NODE`]: join(dir, "node") });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^nexus-mobile: Nexus Mobile/);
    expect(r.stderr).toBe("");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("end to end through the launcher, with a scratch HOME holding only the old dir", () => {
  test("start --background creates ~/.nexus-mobile; status names it; stop; the old dir is exactly as it was", async () => {
    const { home, old, target } = homeWithOldDir();
    const before = snapshot(old);
    const bin = scratch("bin");
    writeFileSync(join(bin, "adb"), '#!/bin/sh\ncase "$1" in version) echo "Android Debug Bridge version 1.0.41-fake";; devices) echo "List of devices attached"; echo;; *) exit 0;; esac\n');
    chmodSync(join(bin, "adb"), 0o755);
    const port = await freePort();
    // No data-dir variable: the dir is found under the scratch HOME.
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, NEXUS_MOBILE_NODE: process.execPath, NEXUS_MOBILE_PORT: String(port), NEXUS_MOBILE_ADB: join(bin, "adb"), NEXUS_MOBILE_IDEVICE_DIR: bin, NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" };
    const NEW = join(ROOT, "bin", "nexus-mobile");
    const started = await sh(NEW, ["start", "--background", "--no-build"], env);
    try {
      expect(started.stdout).toContain("Started in the background");
      expect(started.stdout + started.stderr).not.toContain(OLD_DIR_NAME);
      expect(logLines(target)[0]).toMatchObject({ code: "agent.starting", dataDir: target });
      const status = await sh(NEW, ["status"], env);
      expect(status.stdout).toMatch(/^Running: pid \d+/);
      expect(status.stdout).toContain(`Data dir:   ${target}\n`);
      expect(status.stdout).not.toContain(OLD_DIR_NAME);
    } finally {
      expect((await sh(NEW, ["stop"], env)).stdout).toContain("Stopped.");
    }
    expect(snapshot(old)).toEqual(before);
  }, 60_000);
});

/**
 * The strict leftover scan: outside docs, no old name in apps, packages,
 * scripts or bin. The one exception is migration 8 in
 * packages/capture-agent/src/db/database.ts, which must still name the old
 * rule-set id to rewrite it (its lines may contain that id and nothing else
 * old). Tests that prove old names are rejected build them from parts, so they
 * never match.
 */
describe("leftover scan", () => {
  const MIGRATION_FILE = "packages/capture-agent/src/db/database.ts";

  test(`git grep for the old names in apps, packages, scripts and bin finds only migration 8`, async () => {
    const pattern = [OLD, `${OLD.toUpperCase()}_`, OLD_DIR_NAME.slice(1), `legacy-${OLD}`].join("|");
    const r = await sh("git", ["-C", ROOT, "grep", "--untracked", "-n", "-E", pattern, "--", "apps", "packages", "scripts", "bin"], { PATH: "/usr/bin:/bin" });
    expect(r.code === 0 || r.code === 1).toBe(true);
    const matches = r.stdout.split("\n").filter(Boolean);
    const stray = matches.filter((l) => !l.startsWith(`${MIGRATION_FILE}:`));
    expect(stray).toEqual([]);
    // In the migration file: only the old rule-set id, only inside migration 8.
    const src = readFileSync(join(ROOT, MIGRATION_FILE), "utf8");
    const m8 = src.slice(src.indexOf("version: 8,"), src.indexOf("];", src.indexOf("version: 8,")));
    for (const l of matches) {
      const text = l.split(":").slice(2).join(":");
      expect(text.replaceAll(`${OLD}.rules`, "")).not.toMatch(new RegExp(pattern));
      expect(m8).toContain(text);
    }
    expect(matches.length).toBeGreaterThan(0);
  });
});
