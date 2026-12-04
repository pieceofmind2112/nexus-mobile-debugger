/**
 * Milestone 8: renaming ga4md to nexus-mobile without breaking an install.
 * The data directory is adopted (one rename), old variable names, health
 * names, login items and the `ga4md` command keep working through the
 * legacy-ga4md shims, and nothing else in the code still uses an old name.
 *
 * Every home directory and data directory here is scratch space: no test
 * reaches the real ~/.ga4-mobile-debugger, ~/.nexus-mobile or ~/Library.
 */
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { locateDataDir } from "@nexus-mobile/event-engine/data-dir";
import {
  LEGACY_LOGIN_LABEL,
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
import { adoptLegacyDataDir, AgentStartError } from "../src/runtime/data-dir.ts";
import { FakeAdb } from "./helpers/fake-adb.ts";
import { freePort } from "./helpers/net.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const scratch = (p: string) => mkdtempSync(join(tmpdir(), `nexus-mobile-m8-${p}-`));
const mode = (p: string) => statSync(p).mode & 0o777;

/** A home with a Milestone 7 data dir (0700, files 0600), as an M7 agent leaves it. */
function homeWithOldDir(): { home: string; old: string; target: string } {
  const home = scratch("home");
  const old = join(home, ".ga4-mobile-debugger");
  mkdirSync(join(old, "logs"), { recursive: true, mode: 0o700 });
  chmodSync(old, 0o700);
  writeFileSync(join(old, "marker"), "m7 data\n", { mode: 0o600 });
  return { home, old, target: join(home, ".nexus-mobile") };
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

afterEach(() => vi.restoreAllMocks());

describe("data directory: resolution and adoption", () => {
  test("new dir present: it is used; nothing is adopted", () => {
    const home = scratch("home");
    mkdirSync(join(home, ".nexus-mobile"));
    const loc = locateDataDir({}, home);
    expect(adoptLegacyDataDir(loc)).toEqual({ dir: join(home, ".nexus-mobile"), adoption: null });
  });

  test("an explicit data dir (either variable) is never adopted from", () => {
    const { home, old } = homeWithOldDir();
    for (const env of [{ NEXUS_MOBILE_DATA_DIR: join(home, "x") }, { GA4MD_DATA_DIR: join(home, "y") }]) {
      expect(adoptLegacyDataDir(locateDataDir(env, home)).adoption).toBeNull();
    }
    expect(existsSync(join(old, "marker"))).toBe(true);
  });

  test("old dir only: adopted with one rename (same inode), permissions kept, no symlink left", () => {
    const { home, old, target } = homeWithOldDir();
    const ino = statSync(old).ino;
    const r = adoptLegacyDataDir(locateDataDir({}, home));
    expect(r).toEqual({ dir: target, adoption: { outcome: "adopted", from: old, to: target } });
    expect(statSync(target).ino).toBe(ino);
    expect(existsSync(old)).toBe(false);
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(mode(target)).toBe(0o700);
    expect(mode(join(target, "marker"))).toBe(0o600);
    expect(readFileSync(join(target, "marker"), "utf8")).toBe("m7 data\n");
    // Afterwards the new directory is simply the default.
    expect(locateDataDir({}, home)).toMatchObject({ dir: target, source: "default", legacyLeftOver: false });
  });

  test("old dir locked by a live agent: skipped, this run keeps the old dir", () => {
    const { home, old, target } = homeWithOldDir();
    writeFileSync(join(old, "agent.lock"), JSON.stringify({ pid: process.pid, port: 4173, startedAt: "2026-12-03T18:00:00.000Z" }));
    const r = adoptLegacyDataDir(locateDataDir({}, home));
    expect(r).toMatchObject({ dir: old, adoption: { outcome: "skipped", reason: "locked", from: old, to: target } });
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(old, "marker"))).toBe(true);
  });

  test("a stale lock (dead pid) does not stop the adoption", () => {
    const { home, old, target } = homeWithOldDir();
    writeFileSync(join(old, "agent.lock"), JSON.stringify({ pid: 2 ** 22 + 12345, port: 4173, startedAt: "x" }));
    expect(adoptLegacyDataDir(locateDataDir({}, home)).adoption).toMatchObject({ outcome: "adopted" });
    expect(existsSync(join(target, "marker"))).toBe(true);
  });

  test("rename failure: skipped with the reason, nothing moved or deleted", () => {
    const { home, old, target } = homeWithOldDir();
    const rename = () => {
      throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
    };
    const r = adoptLegacyDataDir(locateDataDir({}, home), { rename });
    expect(r).toMatchObject({ dir: old, adoption: { outcome: "skipped", reason: "rename_failed", detail: expect.stringContaining("EXDEV") } });
    expect(existsSync(join(old, "marker"))).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  test("old dir that is a symlink: refused (data_dir_unsafe), the link and its target untouched", () => {
    const home = scratch("home");
    const real = scratch("real");
    symlinkSync(real, join(home, ".ga4-mobile-debugger"));
    expect(() => adoptLegacyDataDir(locateDataDir({}, home))).toThrow(AgentStartError);
    expect(() => adoptLegacyDataDir(locateDataDir({}, home))).toThrow(/symbolic link/);
    expect(lstatSync(join(home, ".ga4-mobile-debugger")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(home, ".nexus-mobile"))).toBe(false);
  });

  test("old dir owned by someone else: refused (data_dir_unsafe)", () => {
    const { home, old } = homeWithOldDir();
    vi.spyOn(process, "getuid").mockReturnValue(statSync(old).uid + 1);
    expect(() => adoptLegacyDataDir(locateDataDir({}, home))).toThrow(/owned by another user/);
    expect(existsSync(join(old, "marker"))).toBe(true);
  });

  test("both present: the new one is used, the old one is left alone", () => {
    const { home, old, target } = homeWithOldDir();
    mkdirSync(target, { mode: 0o700 });
    const loc = locateDataDir({}, home);
    expect(loc).toMatchObject({ dir: target, legacyLeftOver: true });
    expect(adoptLegacyDataDir(loc).adoption).toBeNull();
    expect(existsSync(join(old, "marker"))).toBe(true);
  });
});

describe("agent start adopts the old dir before the database opens", () => {
  test("a Milestone 7 data dir with a rule set: adopted, logged, rules intact", async () => {
    const { home, old, target } = homeWithOldDir();
    const base = { webDist: null, ios: null, console: "off" as const, makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" };
    // An M7-style dir: the agent (explicit data dir, so no adoption) saves a rule set with the M7 id.
    const m7 = await startAgent({ ...base, dataDir: old, port: await freePort() });
    m7.repo.putRuleSet("com.example.app", JSON.stringify({ format: "ga4md.rules", formatVersion: 1, appIdentifier: "com.example.app", eventNameConvention: { enabled: false, preset: "snake_case" }, duplicates: { enabled: true, windowMs: 1000, ignoreParameters: [] }, events: [] }), null, "2026-12-03T18:00:00.000Z");
    await m7.shutdown("test");

    const loc = locateDataDir({}, home);
    expect(loc.source).toBe("legacy_default");
    const agent = await startAgent({ ...base, dataDir: loc.dir, location: loc, legacyEnv: [{ name: "GA4MD_PORT", use: "NEXUS_MOBILE_PORT" }], port: await freePort() });
    try {
      expect(agent.paths.dir).toBe(target);
      expect(existsSync(old)).toBe(false);
      expect(mode(target)).toBe(0o700);
      expect(mode(join(target, "agent.sqlite"))).toBe(0o600);
      const res = await agent.app.inject({ method: "GET", url: "/api/rules/com.example.app", headers: { host: agent.url.replace("http://", ""), authorization: `Bearer ${agent.token}` } });
      expect(res.json()).toMatchObject({ stored: true, ruleSet: { format: "nexus-mobile.rules", appIdentifier: "com.example.app" } });
    } finally {
      await agent.shutdown("test");
    }
    const log = readFileSync(join(target, "logs", "agent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(log.find((l) => l.code === "data_dir.adopted")).toMatchObject({ from: old, to: target });
    expect(log.find((l) => l.code === "config.legacy_env")).toMatchObject({ name: "GA4MD_PORT", use: "NEXUS_MOBILE_PORT" });
  });

  test("old dir in use by a live agent: this start keeps the old dir (and is refused by its lock), adopt_skipped is logged", async () => {
    const { home, old } = homeWithOldDir();
    writeFileSync(join(old, "agent.lock"), JSON.stringify({ pid: process.pid, port: 4173, startedAt: "x" }));
    const loc = locateDataDir({}, home);
    await expect(startAgent({ dataDir: loc.dir, location: loc, port: await freePort(), webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb", pid: process.pid + 1 })).rejects.toMatchObject({ code: "already_running" });
    const log = readFileSync(join(old, "logs", "agent.log"), "utf8");
    expect(log).toContain('"code":"data_dir.adopt_skipped"');
    expect(log).toContain('"reason":"locked"');
    expect(existsSync(join(home, ".nexus-mobile"))).toBe(false);
  });

  test("the agent process logs each old variable name once, by name only", async () => {
    const data = join(scratch("data"), "d");
    const port = await freePort();
    const child = spawn(process.execPath, [join(ROOT, "packages", "capture-agent", "src", "main.ts")], {
      env: { PATH: "/usr/bin:/bin", HOME: scratch("home"), GA4MD_DATA_DIR: data, GA4MD_PORT: String(port), GA4MD_LOG_CONSOLE: "off", GA4MD_ADB: "/nonexistent/adb", NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" },
      stdio: "ignore",
    });
    try {
      let up = false;
      for (let i = 0; i < 80 && !up; i++) {
        up = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
        if (!up) await new Promise((r) => setTimeout(r, 100));
      }
      expect(up).toBe(true);
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => child.on("exit", r));
    }
    const lines = readFileSync(join(data, "logs", "agent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.code === "config.legacy_env");
    expect(lines.map((l) => l.name).sort()).toEqual(["GA4MD_ADB", "GA4MD_DATA_DIR", "GA4MD_LOG_CONSOLE", "GA4MD_PORT"]);
    expect(JSON.stringify(lines)).not.toContain(data);
    expect(JSON.stringify(lines)).not.toContain(String(port));
  }, 30_000);
});

describe("launcher: health names in status, stop and the already-running check", () => {
  const fakeDeps = (home: string) => ({ home, uid: 501, launchctl: async () => ({ code: 1, stdout: "", stderr: "" }) });

  test.each(["nexus-mobile-agent", "ga4-mobile-debugger-agent"])("status reports an agent answering as %s", async (name) => {
    const h = await healthServer(name);
    try {
      const data = scratch("data");
      writeFileSync(join(data, "agent.lock"), JSON.stringify({ pid: process.pid, port: h.port, startedAt: "2026-12-03T18:00:00.000Z" }));
      const out: string[] = [];
      const code = await main(["status"], (s) => out.push(s), { env: { NEXUS_MOBILE_DATA_DIR: data }, home: scratch("home"), loginDeps: fakeDeps(scratch("home")) });
      expect(code).toBe(0);
      expect(out[0]).toBe(`Running: pid ${process.pid}, http://127.0.0.1:${h.port}/, since 2026-12-03T18:00:00.000Z, version 9.9.9`);
    } finally {
      await h.close();
    }
  });

  test("status: an unknown name on the port is not taken for an agent", async () => {
    const h = await healthServer("something-else");
    try {
      const data = scratch("data");
      writeFileSync(join(data, "agent.lock"), JSON.stringify({ pid: process.pid, port: h.port, startedAt: "x" }));
      const out: string[] = [];
      await main(["status"], (s) => out.push(s), { env: { NEXUS_MOBILE_DATA_DIR: data }, home: scratch("home"), loginDeps: fakeDeps(scratch("home")) });
      expect(out[0]).toContain("(not answering on /api/health)");
    } finally {
      await h.close();
    }
  });

  test.each(["nexus-mobile-agent", "ga4-mobile-debugger-agent"])("start finds an agent answering as %s already running", async (name) => {
    const h = await healthServer(name);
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
    ["ga4-mobile-debugger-agent", true],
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
      // Not stopped: still running. Stopped: SIGTERM ended it.
      expect(child.exitCode === null && child.signalCode === null).toBe(!stopped);
    } finally {
      child.kill("SIGKILL");
      await h.close();
    }
  }, 30_000);
});

describe("launcher: status and uninstall with the Milestone 7 data dir", () => {
  const deps = (home: string) => ({ home, uid: 501, launchctl: async () => ({ code: 1, stdout: "", stderr: "" }) });

  test("old dir only: status names it and says the next start moves it, without moving it", async () => {
    const { home, old, target } = homeWithOldDir();
    const out: string[] = [];
    expect(await main(["status"], (s) => out.push(s), { env: {}, home, loginDeps: deps(home) })).toBe(3);
    expect(out).toContain(`Data dir:   ${old}`);
    expect(out.join("\n")).toContain(`the next agent start moves it to ${target}`);
    expect(existsSync(join(old, "marker"))).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  test("both present: status uses the new one and reports the old one as left alone", async () => {
    const { home, old, target } = homeWithOldDir();
    mkdirSync(target, { mode: 0o700 });
    const out: string[] = [];
    await main(["status"], (s) => out.push(s), { env: {}, home, loginDeps: deps(home) });
    expect(out).toContain(`Data dir:   ${target}`);
    expect(out).toContain(`Old data dir: ${old} is still there and is not used (it was left alone; remove it yourself when you no longer need it).`);
  });

  test("uninstall --delete-data lists both directories, and a dry run removes neither", async () => {
    const { home, old, target } = homeWithOldDir();
    mkdirSync(target, { mode: 0o700 });
    const out: string[] = [];
    expect(await main(["uninstall", "--delete-data"], (s) => out.push(s), { env: {}, home, loginDeps: deps(home) })).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(`${target}\n      the data directory: every session`);
    expect(text).toContain(`${old}\n      the Milestone 7 data directory (not in use): every session`);
    expect(text).toContain("Nothing was removed.");
    expect(existsSync(target) && existsSync(old)).toBe(true);
    const plan = uninstallPlan({ root: scratch("root"), dataDirs: [target, old], home, deleteData: false });
    expect(plan.keep.map((k) => k.path)).toEqual(expect.arrayContaining([target, old]));
  });

  test("the old variable names are reported once on stderr, by name", async () => {
    const err: string[] = [];
    await main(["help"], () => {}, { env: { GA4MD_PORT: "4190", GA4MD_DATA_DIR: "/x" }, err: (s) => err.push(s), home: scratch("home") });
    expect(err).toEqual(["note: config.legacy_env: GA4MD_PORT, GA4MD_DATA_DIR are old names; use NEXUS_MOBILE_PORT, NEXUS_MOBILE_DATA_DIR. The old names stop working after Milestone 8."]);
  });
});

describe("login item: replacing the Milestone 7 LaunchAgent (fake launchctl, fake home)", () => {
  const spec = { node: "/usr/local/bin/node", agentMain: "/src/main.ts", workingDir: "/src", env: { NEXUS_MOBILE_PORT: "4180" } };

  test("install with local.ga4md.agent present: bootout old, remove old plist, write new plist, bootstrap new", async () => {
    const home = scratch("home");
    const data = scratch("data");
    const calls: string[][] = [];
    const deps = { home, uid: 501, launchctl: async (a: string[]) => (calls.push(a), { code: 0, stdout: "", stderr: "" }) };
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    const oldPlist = plistPath(home, LEGACY_LOGIN_LABEL);
    writeFileSync(oldPlist, "<plist>m7</plist>");
    const out: string[] = [];
    expect(await loginItemInstall({ ...spec, dataDir: data }, deps, (s) => out.push(s))).toBe(true);
    expect(calls).toEqual([
      ["bootout", "gui/501/local.ga4md.agent"],
      ["bootout", "gui/501/local.nexus-mobile.agent"],
      ["bootstrap", "gui/501", plistPath(home)],
    ]);
    expect(existsSync(oldPlist)).toBe(false);
    expect(plistPath(home)).toBe(join(home, "Library", "LaunchAgents", "local.nexus-mobile.agent.plist"));
    const plist = readFileSync(plistPath(home), "utf8");
    expect(plist).toBe(loginItemPlist({ ...spec, dataDir: data }));
    expect(plist).toContain(`<key>Label</key><string>${LOGIN_LABEL}</string>`);
    expect(plist).toContain("<key>NEXUS_MOBILE_LOG_CONSOLE</key><string>off</string>");
    expect(plist).toContain("<key>NEXUS_MOBILE_PORT</key><string>4180</string>");
    expect(plist).not.toMatch(/GA4MD|ga4md/);
    expect(out.slice(0, 4)).toEqual([
      "Stopped the old login item local.ga4md.agent (launchctl bootout).",
      `Removed the old plist ${oldPlist}`,
      `Wrote ${plistPath(home)}`,
      "Loaded local.nexus-mobile.agent (launchctl bootstrap).",
    ]);
  });

  test("without an old plist, install does not touch the old label", async () => {
    const home = scratch("home");
    const calls: string[][] = [];
    const deps = { home, uid: 501, launchctl: async (a: string[]) => (calls.push(a), { code: 0, stdout: "", stderr: "" }) };
    expect(await loginItemInstall({ ...spec, dataDir: scratch("data") }, deps, () => {})).toBe(true);
    expect(calls.flat().join(" ")).not.toContain("ga4md");
  });

  test("status and remove handle both labels", async () => {
    const home = scratch("home");
    const calls: string[][] = [];
    const deps = { home, uid: 501, launchctl: async (a: string[]) => (calls.push(a), { code: 0, stdout: "", stderr: "" }) };
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    writeFileSync(plistPath(home), "new");
    writeFileSync(plistPath(home, LEGACY_LOGIN_LABEL), "old");
    const state = await loginItemState(deps);
    expect(state).toEqual([
      `${plistPath(home)} (loaded)`,
      `${plistPath(home, LEGACY_LOGIN_LABEL)} (loaded); this is the Milestone 7 login item: replace it with nexus-mobile login-item install`,
    ]);
    await loginItemRemove(deps, () => {});
    expect(existsSync(plistPath(home))).toBe(false);
    expect(existsSync(plistPath(home, LEGACY_LOGIN_LABEL))).toBe(false);
    expect(calls).toContainEqual(["bootout", "gui/501/local.nexus-mobile.agent"]);
    expect(calls).toContainEqual(["bootout", "gui/501/local.ga4md.agent"]);
  });
});

describe("bin/ga4md (deprecated command)", () => {
  const OLD = join(ROOT, "bin", "ga4md");
  const env = () => ({ PATH: "/usr/bin:/bin", HOME: scratch("home"), NEXUS_MOBILE_NODE: process.execPath });

  test("prints one deprecation line on stderr and runs nexus-mobile with the same arguments", async () => {
    const r = await sh(OLD, ["help"], env());
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^nexus-mobile: Nexus Mobile/);
    expect(r.stderr).toBe(`ga4md: deprecated: this command is now nexus-mobile (${ROOT.replace(/\/$/, "")}/bin/nexus-mobile); ga4md stops working after Milestone 8.\n`);
  });

  test("passes the exit code and every argument through", async () => {
    const r = await sh(OLD, ["no-such-command", "--with", "two words"], env());
    expect(r.code).toBe(2);
    expect(r.stdout).toMatch(/^unknown command: no-such-command/);
    const n = await sh(OLD, ["login-item", "bogus"], env());
    expect(n.code).toBe(2);
    expect(n.stdout).toBe("usage: nexus-mobile login-item install|remove|status\n");
  });

  test("works through a symlink (e.g. ~/bin/ga4md) and with the old GA4MD_NODE", async () => {
    const dir = scratch("bin");
    symlinkSync(OLD, join(dir, "ga4md"));
    const r = await sh(join(dir, "ga4md"), ["help"], { PATH: "/usr/bin:/bin", HOME: scratch("home"), GA4MD_NODE: process.execPath });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^nexus-mobile: Nexus Mobile/);
    expect(r.stderr).toContain("ga4md: deprecated:");
    expect(r.stderr).toContain("note: config.legacy_env: GA4MD_NODE is an old name; use NEXUS_MOBILE_NODE.");
  });
});

describe("end to end through the launcher, with a scratch HOME", () => {
  test("start --background adopts the Milestone 7 dir; status and bin/ga4md status report the new one; stop", async () => {
    const { home, old, target } = homeWithOldDir();
    const bin = scratch("bin");
    writeFileSync(join(bin, "adb"), '#!/bin/sh\ncase "$1" in version) echo "Android Debug Bridge version 1.0.41-fake";; devices) echo "List of devices attached"; echo;; *) exit 0;; esac\n');
    chmodSync(join(bin, "adb"), 0o755);
    const port = await freePort();
    // No data-dir variable: the dir is found under the scratch HOME.
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, NEXUS_MOBILE_NODE: process.execPath, NEXUS_MOBILE_PORT: String(port), NEXUS_MOBILE_ADB: join(bin, "adb"), NEXUS_MOBILE_IDEVICE_DIR: bin, NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" };
    const NEW = join(ROOT, "bin", "nexus-mobile");
    const started = await sh(NEW, ["start", "--background", "--no-build"], env);
    try {
      expect(started.stdout).toContain(`Moved the data directory ${old} to ${target} (data_dir.adopted).`);
      expect(started.stdout).toContain("Started in the background");
      expect(existsSync(old)).toBe(false);
      expect(readFileSync(join(target, "marker"), "utf8")).toBe("m7 data\n");
      const codes = readFileSync(join(target, "logs", "agent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l).code);
      expect(codes.slice(0, 2)).toEqual(["data_dir.adopted", "agent.starting"]);
      const status = await sh(NEW, ["status"], env);
      expect(status.stdout).toMatch(/^Running: pid \d+/);
      expect(status.stdout).toContain(`Data dir:   ${target}\n`);
      const viaOld = await sh(join(ROOT, "bin", "ga4md"), ["status"], env);
      expect(viaOld.code).toBe(0);
      expect(viaOld.stdout).toBe(status.stdout);
    } finally {
      expect((await sh(NEW, ["stop"], env)).stdout).toContain("Stopped.");
    }
    expect(existsSync(old)).toBe(false);
  }, 60_000);
});

/**
 * The leftover scan: outside docs, an old name appears only in a legacy-ga4md
 * shim (on its line or within the two lines above), in bin/ga4md (the shim
 * command), or in a test that checks a shim.
 */
describe("leftover scan", () => {
  const SHIM_FILES = new Set(["bin/ga4md"]);
  const SHIM_TESTS = new Set([
    "packages/capture-agent/test/m8-rename.test.ts",
    "packages/event-engine/test/m8-rename.test.ts",
    "apps/web/test/m8-rename.test.ts",
    "packages/capture-agent/test/ws.test.ts",
    "packages/capture-agent/test/sessions-transfer.test.ts",
    "packages/capture-agent/test/security.test.ts",
  ]);

  test("git grep for ga4md, GA4MD_ and ga4-mobile-debugger in apps, packages, scripts and bin finds only shims", async () => {
    const r = await sh("git", ["-C", ROOT, "grep", "--untracked", "-n", "-E", "ga4md|GA4MD_|ga4-mobile-debugger", "--", "apps", "packages", "scripts", "bin"], { PATH: "/usr/bin:/bin" });
    expect(r.code === 0 || r.code === 1).toBe(true);
    const matches = r.stdout.split("\n").filter(Boolean).map((l) => {
      const [file, line] = l.split(":", 2);
      return { file, line: Number(line), text: l };
    });
    expect(matches.length).toBeGreaterThan(0);
    const lines = new Map<string, string[]>();
    const stray = matches.filter(({ file, line }) => {
      if (SHIM_FILES.has(file) || SHIM_TESTS.has(file)) return false;
      if (!lines.has(file)) lines.set(file, readFileSync(join(ROOT, file), "utf8").split("\n"));
      const src = lines.get(file)!;
      return !src.slice(Math.max(0, line - 3), line).some((s) => s.includes("legacy-ga4md"));
    });
    expect(stray.map((m) => m.text)).toEqual([]);
  });
});
