/**
 * Milestone 6: the `bin/nexus-mobile` launcher. Preflight (doctor) against stand-in
 * tools on a fake PATH, the Node version gate in the sh shim, the LaunchAgent
 * plist, the uninstall plan, and start/status/stop of a real agent in the
 * background. Every data dir is scratch space; no real device tool runs (adb
 * and libimobiledevice are stand-ins, devicectl is pointed at a missing Xcode).
 */
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { doctor, formatChecks, LOGIN_LABEL, LOGIN_PATH, loginItemInstall, loginItemPlist, loginItemRemove, plistPath, uninstallPlan, type Check } from "../../../scripts/nexus-mobile.ts";
import { MIGRATIONS } from "../src/db/database.ts";
import { freePort } from "./helpers/net.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SHIM = join(ROOT, "bin", "nexus-mobile");
const scratch = (p: string) => mkdtempSync(join(tmpdir(), `nexus-mobile-m6-launch-${p}-`));

function fakeBin(tools: Record<string, string>): string {
  const dir = scratch("bin");
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}
const FAKE_TOOLS = {
  adb: 'case "$1" in version) echo "Android Debug Bridge version 1.0.41-fake";; devices) echo "List of devices attached"; echo;; *) exit 0;; esac',
  idevice_id: "exit 0",
  idevicepair: "exit 0",
  ideviceinfo: "exit 0",
  idevicesyslog: 'echo "idevicesyslog 9.9.9-fake"',
};

function sh(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: 60_000, encoding: "utf8" }, (err, stdout, stderr) => {
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

const byId = (checks: Check[]) => Object.fromEntries(checks.map((c) => [c.id, c]));

describe("nexus-mobile doctor (preflight)", () => {
  test("through the shim with a fake PATH: tools are found where PATH says, with their versions", async () => {
    const bin = fakeBin(FAKE_TOOLS);
    const port = await freePort();
    const data = join(scratch("data"), "d");
    const r = await sh(SHIM, ["doctor", "--json"], {
      PATH: `${bin}:/usr/bin:/bin`, HOME: scratch("home"), NEXUS_MOBILE_NODE: process.execPath, NEXUS_MOBILE_DATA_DIR: data, NEXUS_MOBILE_PORT: String(port), NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent/Xcode.app/Contents/Developer",
    });
    const c = byId(JSON.parse(r.stdout) as Check[]);
    expect(c.node.status).toBe("ok");
    expect(c.adb).toMatchObject({ status: "ok", detail: `${join(bin, "adb")} (1.0.41-fake)` });
    expect(c.libimobiledevice).toMatchObject({ status: "ok", detail: `${join(bin, "idevicesyslog")} (9.9.9-fake)` });
    expect(c.devicectl).toMatchObject({ status: "warn", detail: expect.stringContaining("/nonexistent/Xcode.app"), fix: expect.stringMatching(/Xcode 15 or later.*never changes xcode-select/) });
    expect(c.port).toMatchObject({ status: "ok", detail: `127.0.0.1:${port} is free` });
    expect(c.data_dir).toMatchObject({ status: "ok", detail: `${data} (created 0700 on first start)` });
    // A preflight never creates the data dir.
    expect(existsSync(data)).toBe(false);
    expect(r.code).toBe(0);
  });

  test("nothing installed: each problem says what it is needed for and the exact fix", async () => {
    const root = scratch("root"); // no node_modules, no web build
    const checks = await doctor({
      root, nodeVersion: "22.11.0", toolFallbacks: false,
      env: { PATH: scratch("empty"), NEXUS_MOBILE_DATA_DIR: join(scratch("data"), "d"), NEXUS_MOBILE_PORT: String(await freePort()), NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" },
    });
    const c = byId(checks);
    expect(c.node).toMatchObject({ status: "fail", fix: "brew install node   (or, with nvm: nvm install 25 && nvm use 25)" });
    expect(c.dependencies).toMatchObject({ status: "fail", fix: `cd ${root} && corepack enable pnpm && pnpm install --frozen-lockfile` });
    expect(c.web_build).toMatchObject({ status: "warn", detail: "not built", fix: expect.stringContaining("pnpm build:web") });
    expect(c.adb).toMatchObject({ status: "warn", neededFor: "Android capture", fix: expect.stringContaining("brew install --cask android-platform-tools") });
    expect(c.libimobiledevice).toMatchObject({ status: "warn", detail: "missing: idevice_id, idevicepair, ideviceinfo, idevicesyslog", fix: expect.stringContaining("brew install libimobiledevice") });
    expect(c.devicectl.status).toBe("warn");
    const text = formatChecks(checks);
    expect(text).toMatch(/FAIL  Node\.js: v22\.11\.0; 25 or later is required\n {6}needed for: .*\n {6}fix: brew install node/);
    expect(text).toMatch(/2 problem\(s\) stop the agent from starting\.$/);
  });

  test("a port taken by another program fails with how to find it and how to use another port", async () => {
    const port = await freePort();
    const srv = createServer().listen(port, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    try {
      const c = byId(await doctor({ toolFallbacks: false, env: { PATH: "", NEXUS_MOBILE_DATA_DIR: join(scratch("data"), "d"), NEXUS_MOBILE_PORT: String(port), NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" } }));
      expect(c.port).toMatchObject({ status: "fail", fix: expect.stringMatching(new RegExp(`^stop the other program \\(lsof -nP -iTCP:${port} -sTCP:LISTEN shows it\\), or start on another port: NEXUS_MOBILE_PORT=\\d+ nexus-mobile start$`)) });
    } finally {
      srv.close();
    }
  });

  test("a port browsers refuse (Fetch 'bad port', e.g. 4190) is refused by doctor and by the agent", async () => {
    const c = byId(await doctor({ toolFallbacks: false, env: { PATH: "", NEXUS_MOBILE_DATA_DIR: join(scratch("data"), "d"), NEXUS_MOBILE_PORT: "4190", NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" } }));
    expect(c.port).toMatchObject({ status: "fail", detail: expect.stringContaining("browsers refuse to open"), fix: expect.stringContaining("NEXUS_MOBILE_PORT=4180") });
    const data = join(scratch("data"), "d");
    const r = await sh(process.execPath, [join(ROOT, "packages", "capture-agent", "src", "main.ts")], { PATH: "/usr/bin:/bin", NEXUS_MOBILE_DATA_DIR: data, NEXUS_MOBILE_PORT: "4190" });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^nexus-mobile agent could not start: invalid_port: NEXUS_MOBILE_PORT=4190 is one browsers refuse to open/);
    expect(existsSync(data)).toBe(false);
  });

  test("data dir: a Milestone 5 database is reported (backup + migration on next start) without being touched", async () => {
    const dir = scratch("v4");
    chmodSync(dir, 0o755);
    const db = join(dir, "agent.sqlite");
    const d = new DatabaseSync(db);
    d.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version <= 4)) {
      d.exec(m.sql);
      d.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(m.version, m.name, "2026-11-01T00:00:00.000Z");
    }
    d.close();
    chmodSync(db, 0o644);
    const before = readFileSync(db);
    const c = byId(await doctor({ toolFallbacks: false, env: { PATH: "", NEXUS_MOBILE_DATA_DIR: dir, NEXUS_MOBILE_PORT: String(await freePort()), NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" } }));
    expect(c.data_dir.status).toBe("warn");
    expect(c.data_dir.detail).toContain("database schema v4; the next start backs it up to backups/ and migrates it to v7");
    expect(c.data_dir.detail).toContain(`${dir} is 0755, agent.sqlite is 0644; the next start tightens these to 0700/0600`);
    expect(readFileSync(db).equals(before)).toBe(true);
    expect((statSync(db).mode & 0o777).toString(8)).toBe("644");
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  test("data dir: a symlink, or a database newer than this agent, stops the start", async () => {
    const base = scratch("bad");
    mkdirSync(join(base, "real"));
    symlinkSync(join(base, "real"), join(base, "link"));
    const env = (dir: string) => ({ PATH: "", NEXUS_MOBILE_DATA_DIR: dir, NEXUS_MOBILE_PORT: "1", NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent" });
    expect(byId(await doctor({ toolFallbacks: false, env: env(join(base, "link")) })).data_dir).toMatchObject({ status: "fail", detail: expect.stringContaining("symbolic link") });
    const newer = scratch("newer");
    const d = new DatabaseSync(join(newer, "agent.sqlite"));
    d.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL); INSERT INTO schema_migrations VALUES (99, 'future', 'x');");
    d.close();
    expect(byId(await doctor({ toolFallbacks: false, env: env(newer) })).data_dir).toMatchObject({ status: "fail", detail: expect.stringContaining("schema v99 is newer than this agent (v7)") });
  });
});

describe("bin/nexus-mobile shim", () => {
  test("refuses Node older than 25 with the fix, before any TypeScript runs", async () => {
    const bin = fakeBin({ node: 'echo "v22.11.0"' });
    const r = await sh(SHIM, ["doctor"], { PATH: `${bin}:/usr/bin:/bin` });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`nexus-mobile: node_too_old: ${join(bin, "node")} is v22.11.0; Node.js 25 or later is needed.\n  fix: brew install node   (or, with nvm: nvm install 25 && nvm use 25)\n`);
  });

  test("works through a symlink (e.g. ~/bin/nexus-mobile)", async () => {
    const dir = scratch("link");
    symlinkSync(SHIM, join(dir, "nexus-mobile"));
    const r = await sh(join(dir, "nexus-mobile"), ["help"], { PATH: "/usr/bin:/bin", NEXUS_MOBILE_NODE: process.execPath });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^nexus-mobile: Nexus Mobile/);
  });
});

describe("login item (LaunchAgent)", () => {
  const spec = { node: "/Users/x/.nvm/versions/node/v25.7.0/bin/node", agentMain: "/src/main.ts", workingDir: "/src", dataDir: "/Users/x/.nexus-mobile", env: { NEXUS_MOBILE_PORT: "4180" } };

  test("the plist: user agent, loopback app, restarted after a crash only, Homebrew on PATH, log in the data dir", () => {
    const p = loginItemPlist(spec);
    expect(p).toContain(`<key>Label</key><string>${LOGIN_LABEL}</string>`);
    expect(p).toMatch(/<key>ProgramArguments<\/key>\s*<array>\s*<string>\/Users\/x\/\.nvm\/versions\/node\/v25\.7\.0\/bin\/node<\/string>\s*<string>\/src\/main\.ts<\/string>\s*<\/array>/);
    expect(p).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key><false\/>\s*<\/dict>/);
    expect(p).toContain(`<key>PATH</key><string>${LOGIN_PATH}</string>`);
    expect(LOGIN_PATH.startsWith("/opt/homebrew/bin:")).toBe(true);
    expect(p).toContain("<key>NEXUS_MOBILE_PORT</key><string>4180</string>");
    expect(p).toContain("<key>StandardErrorPath</key><string>/Users/x/.nexus-mobile/logs/launchd.log</string>");
    expect(p).not.toMatch(/sudo|0\.0\.0\.0|UserName|LaunchDaemons/);
  });

  test("install writes ~/Library/LaunchAgents/local.nexus-mobile.agent.plist and bootstraps it in the user's gui domain; remove undoes both", async () => {
    const home = scratch("home");
    const calls: string[][] = [];
    const deps = { home, uid: 501, launchctl: async (a: string[]) => (calls.push(a), { code: 0, stdout: "", stderr: "" }) };
    const out: string[] = [];
    const data = scratch("data");
    expect(await loginItemInstall({ ...spec, dataDir: data }, deps, (s) => out.push(s))).toBe(true);
    expect(plistPath(home)).toBe(join(home, "Library", "LaunchAgents", "local.nexus-mobile.agent.plist"));
    expect(readFileSync(plistPath(home), "utf8")).toBe(loginItemPlist({ ...spec, dataDir: data }));
    expect(calls).toEqual([["bootout", "gui/501/local.nexus-mobile.agent"], ["bootstrap", "gui/501", plistPath(home)]]);
    await loginItemRemove(deps, (s) => out.push(s));
    expect(existsSync(plistPath(home))).toBe(false);
    expect(calls).toContainEqual(["bootout", "gui/501/local.nexus-mobile.agent"]);
  });
});

describe("uninstall plan", () => {
  test("keeps the data dir unless asked, and says how to remove what it keeps", () => {
    const root = scratch("root");
    mkdirSync(join(root, "node_modules"));
    mkdirSync(join(root, "apps", "web", "dist"), { recursive: true });
    const data = scratch("data");
    const home = scratch("home");
    const keep = uninstallPlan({ root, dataDirs: [data], home, deleteData: false });
    expect(keep.remove.map((r) => r.path)).toEqual([join(root, "apps", "web", "dist"), join(root, "node_modules")]);
    expect(keep.keep).toContainEqual({ path: data, what: "the data directory (sessions, rule sets, settings, logs, backups)", how: "nexus-mobile uninstall --yes --delete-data" });
    const del = uninstallPlan({ root, dataDirs: [data], home, deleteData: true });
    expect(del.remove.map((r) => r.path)).toContain(data);
  });

  test("a dry run (no --yes) removes nothing", async () => {
    const data = scratch("data");
    writeFileSync(join(data, "keep-me"), "x");
    const r = await sh(SHIM, ["uninstall", "--delete-data"], { PATH: "/usr/bin:/bin", HOME: scratch("home"), NEXUS_MOBILE_NODE: process.execPath, NEXUS_MOBILE_DATA_DIR: data });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Nothing was removed. To do this: nexus-mobile uninstall --yes --delete-data");
    expect(existsSync(join(data, "keep-me"))).toBe(true);
    expect(existsSync(join(ROOT, "node_modules"))).toBe(true);
  });

  test("--delete-data with the wrong phrase removes nothing", async () => {
    const data = scratch("data");
    writeFileSync(join(data, "keep-me"), "x");
    const r = await sh(SHIM, ["uninstall", "--yes", "--delete-data", "--confirm", "yes"], { PATH: "/usr/bin:/bin", HOME: scratch("home"), NEXUS_MOBILE_NODE: process.execPath, NEXUS_MOBILE_DATA_DIR: data });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("The phrase did not match. Nothing was removed.");
    expect(existsSync(join(data, "keep-me"))).toBe(true);
    expect(existsSync(join(ROOT, "node_modules"))).toBe(true);
  });
});

describe("start --background, status, stop", () => {
  test("a real agent on a scratch data dir: starts, reports, stops cleanly (lock and token removed)", async () => {
    const bin = fakeBin(FAKE_TOOLS);
    const data = join(scratch("data"), "d");
    const port = await freePort();
    const env = {
      PATH: `${bin}:/usr/bin:/bin`, HOME: scratch("home"), NEXUS_MOBILE_NODE: process.execPath, NEXUS_MOBILE_DATA_DIR: data, NEXUS_MOBILE_PORT: String(port),
      NEXUS_MOBILE_IDEVICE_DIR: bin, NEXUS_MOBILE_DEVELOPER_DIR: "/nonexistent", NEXUS_MOBILE_ADB: join(bin, "adb"),
    };
    const started = await sh(SHIM, ["start", "--background", "--no-build"], env);
    expect(started.stdout).toContain(`Started in the background (pid `);
    expect(started.stdout).toContain(`http://127.0.0.1:${port}/`);
    expect(started.code).toBe(0);
    try {
      const status = await sh(SHIM, ["status"], env);
      expect(status.stdout).toMatch(new RegExp(`^Running: pid \\d+, http://127\\.0\\.0\\.1:${port}/, since .*, version 0\\.1\\.0`));
      const again = await sh(SHIM, ["start", "--background", "--no-build"], env);
      expect(again.stdout).toMatch(/Already running \(pid \d+\)/);
      expect(existsSync(join(data, "agent-token"))).toBe(true);
    } finally {
      const stopped = await sh(SHIM, ["stop"], env);
      expect(stopped.stdout).toMatch(/Stopping the agent \(pid \d+\): captures stop and Android log tags are restored…\nStopped\./);
    }
    expect(existsSync(join(data, "agent.lock"))).toBe(false);
    expect(existsSync(join(data, "agent-token"))).toBe(false);
    const log = readFileSync(join(data, "logs", "agent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l).code);
    expect(log).toEqual(expect.arrayContaining(["agent.starting", "agent.listening", "agent.stopping", "agent.stopped"]));
    expect((await sh(SHIM, ["status"], env)).code).toBe(3);
  }, 60_000);
});
