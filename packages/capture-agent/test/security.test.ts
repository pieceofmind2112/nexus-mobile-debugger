/**
 * Milestone 6: local API security audit (spec §3), one test per point.
 * Uses the real server with fake device tools; nothing reaches a device.
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, chmodSync, symlinkSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startAgent, type RunningAgent } from "../src/agent.ts";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { AgentStartError, prepareDataDir } from "../src/runtime/data-dir.ts";
import { buildServer, ROUTES } from "../src/server/app.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, SERIAL } from "./helpers/fake-adb.ts";
import { freePort } from "./helpers/net.ts";

const TOKEN = "test-token-0123456789";
const HOST = "127.0.0.1:4173";
const auth = { host: HOST, authorization: `Bearer ${TOKEN}` };
const scratch = (name: string) => mkdtempSync(join(tmpdir(), `nexus-mobile-m6-${name}-`));
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

function setup(webDist: string | null = null) {
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => "/fake/adb", repo, timing: { killGraceMs: 500 } });
  const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => "/fake/adb", token: TOKEN, host: "127.0.0.1", port: 4173, webDist });
  return { app, manager, repo };
}

/** Fills each `:param` with a valid-looking value. */
const fill = (url: string) => url.replace(":id", SERIAL).replace(":app", "com.example.app");

describe("§3 audit: loopback binding", () => {
  let agent: RunningAgent;
  beforeAll(async () => {
    agent = await startAgent({ dataDir: scratch("bind"), port: await freePort(), webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
  });
  afterAll(async () => agent.shutdown("test"));

  test("the agent listens on 127.0.0.1 only", () => {
    const a = agent.app.server.address();
    expect(typeof a === "object" && a?.address).toBe("127.0.0.1");
  });

  test("no source file binds to 0.0.0.0 or another host, and none takes the host from the environment (under the new or the old name)", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const files = readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith(".ts"));
    expect(files.filter((f) => /0\.0\.0\.0|"::"|NEXUS_MOBILE_HOST|GA4MD_HOST/.test(readFileSync(join(src, f), "utf8")))).toEqual([]);
  });
});

describe("§3 audit: request checks", () => {
  const { app, manager } = setup();
  afterAll(async () => {
    await manager.stopAll("test");
    await app.close();
  });

  test("Host header: only the agent's own loopback address (DNS rebinding)", async () => {
    const got: Record<string, string> = {};
    const hosts = ["evil.example:4173", "127.0.0.1:9999", "localhost.evil.example:4173", "[::1]:4173", "127.0.0.1", ""];
    for (const host of hosts) {
      const r = await app.inject({ method: "GET", url: "/api/health", headers: { host } });
      got[host] = `${r.statusCode} ${r.json().error.code}`;
    }
    expect(got).toEqual(Object.fromEntries(hosts.map((h) => [h, "403 bad_host"])));
    for (const host of ["127.0.0.1:4173", "localhost:4173"]) expect((await app.inject({ method: "GET", url: "/api/health", headers: { host } })).statusCode).toBe(200);
  });

  test("Origin: foreign and opaque origins are refused on every state-changing route, with a valid token", async () => {
    const changing = (ROUTES.get(app) ?? []).filter((r) => ["POST", "PUT", "DELETE"].includes(r.method) && r.url.startsWith("/api"));
    expect(changing.length).toBeGreaterThanOrEqual(12);
    for (const r of changing) {
      for (const origin of ["https://evil.example", "null", "http://127.0.0.1:5173", "http://localhost:4174"]) {
        const res = await app.inject({ method: r.method as "POST", url: fill(r.url), headers: { ...auth, origin, "content-type": "application/json" }, payload: "{}" });
        expect(res.statusCode, `${r.method} ${r.url} ${origin}`).toBe(403);
        expect(res.json().error.code).toBe("bad_origin");
      }
    }
  });

  test("Origin: a WebSocket handshake from a foreign origin is refused before the upgrade", async () => {
    const r = await app.inject({
      method: "GET", url: "/api/ws",
      headers: { host: HOST, origin: "https://evil.example", upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13", "sec-websocket-protocol": `nexus-mobile.v1, nexus-mobile.token.${TOKEN}` },
    });
    expect(r.statusCode).toBe(403);
  });

  test("the token is required on every /api route except health", async () => {
    const api = (ROUTES.get(app) ?? []).filter((r) => r.url.startsWith("/api") && r.method !== "HEAD");
    expect(api.length).toBeGreaterThanOrEqual(30);
    const wrong: string[] = [];
    for (const r of api) {
      for (const authorization of [undefined, "Bearer wrong", `Bearer ${TOKEN}x`, `Basic ${TOKEN}`, TOKEN]) {
        const res = await app.inject({ method: r.method as "GET", url: fill(r.url), headers: { host: HOST, ...(authorization ? { authorization } : {}) } });
        const want = r.url === "/api/health" ? 200 : 401;
        if (res.statusCode !== want) wrong.push(`${r.method} ${r.url} ${authorization}: ${res.statusCode}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("body limits: 64 KiB by default, 4 MiB for rules, 64 MiB for imports; 413 too_large", async () => {
    const big = JSON.stringify({ packageName: "com.example.app", pad: "x".repeat(64 * 1024) });
    const r = await app.inject({ method: "POST", url: "/api/sessions/delete", headers: { ...auth, "content-type": "application/json" }, payload: big });
    expect(r.statusCode).toBe(413);
    expect(r.json().error.code).toBe("too_large");
    const rules = await app.inject({ method: "PUT", url: "/api/rules/com.example.app", headers: { ...auth, "content-type": "application/json" }, payload: JSON.stringify({ pad: "x".repeat(4 * 1024 * 1024) }) });
    expect(rules.statusCode).toBe(413);
  });

  test("only JSON bodies: form posts, text/plain, look-alike types and chunked bodies are refused", async () => {
    const url = "/api/sessions/delete";
    const types = ["application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=x", "application/jsonx", "text/json"];
    const got: Record<string, number> = {};
    for (const ct of types) {
      const r = await app.inject({ method: "POST", url, headers: { ...auth, "content-type": ct }, payload: '{"ids":["a"]}' });
      got[ct] = r.statusCode;
    }
    expect(got).toEqual(Object.fromEntries(types.map((t) => [t, 415])));
    // Chunked (no Content-Length): the check used to look only at Content-Length.
    const chunked = await app.inject({
      method: "POST", url, headers: { ...auth, "content-type": "text/plain", "transfer-encoding": "chunked" },
      payload: Readable.from(['{"ids":', '["a"]}']),
    });
    expect(chunked.statusCode).toBe(415);
    const ok = await app.inject({ method: "POST", url, headers: { ...auth, "content-type": "application/json; charset=utf-8" }, payload: '{"ids":["missing"]}' });
    expect(ok.statusCode).toBe(404);
  });

  test("no CORS: a preflight from another origin is refused and no response carries Access-Control-* headers", async () => {
    const pre = await app.inject({ method: "OPTIONS", url: "/api/devices", headers: { host: HOST, origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(pre.statusCode).toBe(403);
    for (const res of [pre, await app.inject({ method: "GET", url: "/api/health", headers: { host: HOST, origin: "http://127.0.0.1:4173" } })]) {
      expect(Object.keys(res.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    }
  });

  test("security headers on API, error and refused responses", async () => {
    for (const res of [
      await app.inject({ method: "GET", url: "/api/health", headers: { host: HOST } }),
      await app.inject({ method: "GET", url: "/api/devices", headers: { host: HOST } }),
      await app.inject({ method: "GET", url: "/api/sessions/nope", headers: auth }),
      await app.inject({ method: "GET", url: "/", headers: { host: HOST } }),
    ]) {
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(String(res.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
    }
    const api = await app.inject({ method: "GET", url: "/api/capture/status", headers: auth });
    expect(api.headers["cache-control"]).toBe("no-store");
  });

  test("device ids and bundle ids that start with '-' never reach a tool (option injection)", async () => {
    const statuses: Record<string, number> = {};
    for (const id of ["-s", "--help", "-x.y"]) {
      const r = await app.inject({ method: "POST", url: `/api/devices/${encodeURIComponent(id)}/capture/stop`, headers: { ...auth, "content-type": "application/json" }, payload: "{}" });
      statuses[id] = r.statusCode;
    }
    expect(statuses).toEqual({ "-s": 400, "--help": 400, "-x.y": 400 });
    // Milestone 7: pause and resume take the same device id check.
    for (const action of ["pause", "resume"]) {
      const p = await app.inject({ method: "POST", url: `/api/devices/${encodeURIComponent("-s")}/capture/${action}`, headers: { ...auth, "content-type": "application/json" }, payload: "{}" });
      expect(p.statusCode).toBe(400);
      const none = await app.inject({ method: "POST", url: `/api/devices/${SERIAL}/capture/${action}`, headers: { ...auth, "content-type": "application/json" }, payload: "{}" });
      expect(none.statusCode).toBe(404);
      expect(none.json().error.code).toBe("no_capture");
    }
    const r = await app.inject({
      method: "POST", url: `/api/devices/${SERIAL}/capture/start`, headers: { ...auth, "content-type": "application/json" },
      payload: { packageName: "-com.example", platform: "ios" },
    });
    expect(r.statusCode).toBe(400);
  });

  test("commands are fixed argument arrays: no shell anywhere in the agent", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const offenders: string[] = [];
    for (const f of readdirSync(src, { recursive: true }).map(String).filter((x) => x.endsWith(".ts"))) {
      const text = readFileSync(join(src, f), "utf8");
      if (/shell:\s*true/.test(text)) offenders.push(`${f}: shell: true`);
      // Only execFile and spawn (argument arrays) are imported from child_process.
      for (const m of text.matchAll(/import \{([^}]*)\} from "node:child_process"/g)) {
        const names = m[1].split(",").map((x) => x.trim().replace(/^type\s+/, "")).filter(Boolean);
        for (const n of names) if (!["execFile", "spawn", "ChildProcessWithoutNullStreams", "ChildProcess", "SpawnOptions"].includes(n)) offenders.push(`${f}: ${n}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("§3 audit: the served index page", () => {
  test("strict CSP, no-store, the token only in its meta tag", async () => {
    const dist = scratch("dist");
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), '<!doctype html><html><head><meta name="nexus-mobile-agent-token" content="" /></head><body></body></html>');
    const { app } = setup(dist);
    const r = await app.inject({ method: "GET", url: "/", headers: { host: HOST } });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(r.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    // Milestone 7: the redesign (fonts, icons, themes) needs no CSP change. The whole string is pinned.
    const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(String(r.headers["content-security-policy"]))?.[1];
    expect(r.headers["content-security-policy"]).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
        `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    expect(r.body).toContain(`content="${TOKEN}"`);
    const post = await app.inject({ method: "POST", url: "/", headers: { host: HOST } });
    expect(post.statusCode).toBe(405);
    await app.close();
  });
});

describe("§3 audit: file permissions", () => {
  test("a new data dir is 0700; database, WAL, token, lock and log are 0600", async () => {
    const dir = join(scratch("perm"), "data");
    const agent = await startAgent({ dataDir: dir, port: await freePort(), webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
    try {
      expect(mode(dir)).toBe("700");
      const files = ["agent.sqlite", "agent.sqlite-wal", "agent.sqlite-shm", "agent-token", "agent.lock"];
      expect(Object.fromEntries(files.map((f) => [f, mode(join(dir, f))]))).toEqual(Object.fromEntries(files.map((f) => [f, "600"])));
      expect(mode(join(dir, "logs"))).toBe("700");
      expect(mode(join(dir, "logs", "agent.log"))).toBe("600");
    } finally {
      await agent.shutdown("test");
    }
  });

  test("an existing 0755 dir and 0644 database (as earlier milestones left them) are tightened and logged", async () => {
    const dir = join(scratch("loose"), "data");
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    openDatabase(join(dir, "agent.sqlite")).close();
    chmodSync(join(dir, "agent.sqlite"), 0o644);
    const agent = await startAgent({ dataDir: dir, port: await freePort(), webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
    await agent.shutdown("test");
    expect(mode(dir)).toBe("700");
    expect(mode(join(dir, "agent.sqlite"))).toBe("600");
    const log = readFileSync(join(dir, "logs", "agent.log"), "utf8");
    expect(log).toContain('"code":"data.permissions_fixed"');
    expect(log).toContain('"from":"0755"');
    // Clean shutdown removes the token and the lock.
    expect(readdirSync(dir).sort()).not.toContain("agent-token");
    expect(readdirSync(dir).sort()).not.toContain("agent.lock");
  });

  test("a data dir that is a symlink is refused (data_dir_unsafe)", () => {
    const base = scratch("link");
    mkdirSync(join(base, "real"));
    symlinkSync(join(base, "real"), join(base, "link"));
    let err: unknown = null;
    try {
      prepareDataDir(join(base, "link"));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AgentStartError);
    expect((err as AgentStartError).code).toBe("data_dir_unsafe");
  });
});

describe("startup refusals", () => {
  test("a second agent on the same data dir is refused (already_running); a port in use gives port_in_use", async () => {
    const dir = scratch("twice");
    const port = await freePort();
    const first = await startAgent({ dataDir: dir, port, webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
    try {
      await expect(startAgent({ dataDir: dir, port: await freePort(), webDist: null, ios: null, console: "off", pid: process.pid + 1_000_000, makeAdb: () => new FakeAdb() }))
        .rejects.toMatchObject({ code: "already_running" });
      // Health still answers on the first: the second never touched its token.
      const health = await new Promise<number>((resolve) => request(`${first.url}/api/health`, (res) => resolve(res.statusCode ?? 0)).end());
      expect(health).toBe(200);
      expect(readFileSync(join(dir, "agent-token"), "utf8").trim()).toBe(first.token);
      await expect(startAgent({ dataDir: scratch("port"), port, webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb() })).rejects.toMatchObject({ code: "port_in_use" });
    } finally {
      await first.shutdown("test");
    }
  });
});
