/**
 * Milestone 6, §11 test cases:
 *  - "Agent restart with existing local session history"
 *  - "Device disconnects during capture" (across a restart; the in-process
 *    unplug/replug cases stay in capture-lifecycle and ios-capture tests)
 *  - "WebSocket disconnect/reconnect" (old token refused after a restart, new
 *    token from the index page accepted)
 * plus the log guarantee: no token, captured value or raw device line in the
 * application log.
 *
 * A real agent process (fake adb + fake iOS tools) is killed with SIGKILL in
 * the middle of a capture; a second agent then starts on the same scratch
 * data directory, like a user restarting it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { startAgent, type RunningAgent } from "../src/agent.ts";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { readLock } from "../src/runtime/lock.ts";
import { createLogger } from "../src/runtime/logger.ts";
import { CaptureManager, isSessionCollector } from "../src/services/capture-manager.ts";
import { FakeAdb, FIXTURE, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";
import { FakeIos, TF_BUNDLE, UDID } from "./helpers/fake-ios.ts";
import { freePort } from "./helpers/net.ts";

const CHILD = fileURLToPath(new URL("./helpers/agent-child.ts", import.meta.url));
const SENTINEL = "SENTINEL_VALUE_9c41";
const scratch = (name: string) => mkdtempSync(join(tmpdir(), `nexus-mobile-m6-${name}-`));

interface Child {
  proc: ChildProcess;
  url: string;
  token: string;
  pid: number;
  collectors: number[];
}

const reap: number[] = [];
const agents: RunningAgent[] = [];
afterEach(async () => {
  for (const a of agents.splice(0)) await a.shutdown("test").catch(() => {});
  for (const pid of reap.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

function startChild(dataDir: string, port: number, fixture?: string): Promise<Child> {
  const proc = spawn(process.execPath, [CHILD, dataDir, String(port), ...(fixture ? [fixture] : [])], { stdio: ["ignore", "pipe", "inherit"] });
  reap.push(proc.pid!);
  const collectors: number[] = [];
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: proc.stdout! });
    rl.on("line", (line) => {
      const m = JSON.parse(line) as { spawned?: number; url?: string; token?: string; pid?: number };
      if (m.spawned) {
        collectors.push(m.spawned);
        reap.push(m.spawned);
      }
      if (m.url) resolve({ proc, url: m.url, token: m.token!, pid: m.pid!, collectors });
    });
    proc.on("exit", (code) => reject(new Error(`agent child exited early (${code})`)));
  });
}

function http(url: string, token: string, method = "GET", body?: unknown): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: data ? JSON.parse(data) : null }));
    });
    req.on("error", reject);
    req.end(body !== undefined ? JSON.stringify(body) : undefined);
  });
}

/** Opens the WebSocket like the page does; resolves with `hello`, or with the HTTP status of a refused handshake. */
async function wsOpen(base: string, token: string): Promise<{ status: "open"; hello: Record<string, unknown> } | { status: number }> {
  const refused = await new Promise<number | null>((resolve) => {
    const req = request(`${base}/api/ws`, {
      headers: {
        origin: base, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-protocol": `nexus-mobile.v1, nexus-mobile.token.${token}`,
      },
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolve(null);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.end();
  });
  if (refused !== null) return { status: refused };
  const ws = new WebSocket(`${base.replace("http", "ws")}/api/ws`, { protocols: ["nexus-mobile.v1", `nexus-mobile.token.${token}`], headers: { origin: base } } as never);
  return new Promise((resolve, reject) => {
    ws.onmessage = (e) => {
      resolve({ status: "open", hello: JSON.parse(String(e.data)).payload });
      ws.close();
    };
    ws.onerror = () => reject(new Error("websocket failed"));
  });
}

const sigkill = (c: Child) =>
  new Promise<void>((resolve) => {
    c.proc.on("exit", () => resolve());
    c.proc.kill("SIGKILL");
  });

describe("agent restart and recovery (§11)", () => {
  test("Android: kill -9 mid-capture, restart: the session is closed, tags restored, history kept, old token refused", async () => {
    const dir = scratch("restart");
    const port = await freePort();
    // A copy of the real fixture with one captured value replaced by a sentinel, to look for it in the log.
    const fixture = join(dir, "..", `fixture-${Date.now()}.log`);
    writeFileSync(fixture, readFileSync(FIXTURE, "utf8").replaceAll("state=focus gained", `state=${SENTINEL}`));

    const first = await startChild(dir, port, fixture);
    const start = await http(`${first.url}/api/devices/${SERIAL}/capture/start`, first.token, "POST", { packageName: PKG });
    expect(start.status).toBe(201);
    const sessionId = (start.json as { capture: { sessionId: string } }).capture.sessionId;
    let stored = 0;
    for (let i = 0; i < 200 && stored < 40; i++) {
      stored = ((await http(`${first.url}/api/sessions/${sessionId}`, first.token)).json as { session: { eventCount: number } }).session.eventCount;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(stored).toBeGreaterThan(0);
    const before = (await http(`${first.url}/api/sessions/${sessionId}/raw-records?limit=5000`, first.token)).json as { rawRecords: Array<{ received_at: string }> };

    await sigkill(first);
    // What a SIGKILL leaves: the lock with a dead pid, the token, a session still "running".
    expect(readLock(join(dir, "agent.lock"))?.pid).toBe(first.pid);

    // The device still has VERBOSE tags (the killed agent never restored them); it is unplugged at first.
    const adb = new FakeAdb();
    adb.props["log.tag.FA"] = "VERBOSE";
    adb.props["log.tag.FA-SVC"] = "VERBOSE";
    adb.deviceState = null;
    const second = await startAgent({ dataDir: dir, port, webDist: null, ios: null, console: "off", makeAdb: () => adb, findAdb: () => "/fake/adb", cleanupPollMs: 100 });
    agents.push(second);

    // Closed with a clear end reason, ending at its last stored line, with a diagnostic.
    const s = second.repo.getSession(sessionId)!;
    expect(s).toMatchObject({ status: "aborted", end_reason: "agent_exited_without_stopping", cleanup_pending: 1 });
    expect(s.ended_at).toBe(before.rawRecords.map((r) => r.received_at).sort().at(-1));
    expect(second.repo.listDiagnostics(sessionId).find((d) => d.code === "agent_restart_recovery")?.message).toContain("crashed or was killed");
    expect(second.recovered).toEqual([expect.objectContaining({ sessionId, deviceId: SERIAL, platform: "android", previousStatus: "running" })]);

    // History survived: every event the first agent had stored is still there.
    expect(second.repo.countEvents(sessionId)).toBeGreaterThanOrEqual(stored);

    // Pending restore reported, then done when the device comes back.
    expect(second.manager.status().pendingCleanups.map((p) => p.sessionId)).toEqual([sessionId]);
    adb.deviceState = "device";
    await waitFor(() => second.repo.pendingCleanups().length === 0, 8000, "tag restore");
    expect(adb.props).toMatchObject({ "log.tag.FA": "", "log.tag.FA-SVC": "" });

    // New token; the old one is refused on REST and the WebSocket; the new one is in the token file.
    expect(second.token).not.toBe(first.token);
    expect(readFileSync(join(dir, "agent-token"), "utf8").trim()).toBe(second.token);
    expect((await http(`${second.url}/api/sessions`, first.token)).status).toBe(401);
    expect(await wsOpen(second.url, first.token)).toEqual({ status: 401 });
    const ok = await wsOpen(second.url, second.token);
    expect(ok.status).toBe("open");
    expect((ok as unknown as { hello: { recoveredSessions: unknown[] } }).hello.recoveredSessions).toEqual([expect.objectContaining({ sessionId, endReason: "agent_exited_without_stopping" })]);

    // The application log of both agents: lifecycle and recovery, never the token, a captured value or a raw line.
    const logText = readdirSync(join(dir, "logs")).map((f) => readFileSync(join(dir, "logs", f), "utf8")).join("");
    const codes = logText.trim().split("\n").map((l) => JSON.parse(l).code as string);
    expect(codes).toEqual(expect.arrayContaining(["agent.starting", "agent.listening", "capture.state", "agent.lock_stale", "recovery.session_closed", "recovery.cleanup_pending", "recovery.cleanup_done"]));
    expect(logText).not.toContain(first.token);
    expect(logText).not.toContain(second.token);
    expect(logText).not.toContain(SENTINEL);
    expect(logText).not.toContain("Logging event");
    expect(logText).not.toContain("FA-SVC  :");
    // The sentinel did reach the database, so the check above means something.
    expect(JSON.stringify(second.repo.listEvents(sessionId, { limit: 1000, offset: 0 }))).toContain(SENTINEL);
  }, 30_000);

  test("Milestone 7: kill -9 while a capture is paused, restart: closed like any active session, the pause closed, no collector left", async () => {
    const dir = scratch("paused");
    const port = await freePort();
    const first = await startChild(dir, port);
    const start = await http(`${first.url}/api/devices/${SERIAL}/capture/start`, first.token, "POST", { packageName: PKG });
    expect(start.status).toBe(201);
    const sessionId = (start.json as { capture: { sessionId: string } }).capture.sessionId;
    let stored = 0;
    for (let i = 0; i < 200 && stored < 20; i++) {
      stored = ((await http(`${first.url}/api/sessions/${sessionId}`, first.token)).json as { session: { eventCount: number } }).session.eventCount;
      await new Promise((r) => setTimeout(r, 50));
    }
    const paused = await http(`${first.url}/api/devices/${SERIAL}/capture/pause`, first.token, "POST", {});
    expect(paused.status).toBe(200);
    const pause = (paused.json as { capture: { state: string; pauses: Array<{ startedAt: string; endedAt: string | null }> } }).capture;
    expect(pause.state).toBe("paused");
    expect(pause.pauses).toHaveLength(1);
    expect((await http(`${first.url}/api/sessions/${sessionId}`, first.token)).json).toMatchObject({ session: { status: "paused", pauses: [{ endedAt: null }] } });

    await sigkill(first);
    const adb = new FakeAdb();
    adb.props["log.tag.FA"] = "VERBOSE";
    adb.props["log.tag.FA-SVC"] = "VERBOSE";
    const second = await startAgent({ dataDir: dir, port, webDist: null, ios: null, console: "off", makeAdb: () => adb, findAdb: () => "/fake/adb", cleanupPollMs: 100 });
    agents.push(second);

    const s = second.repo.getSession(sessionId)!;
    expect(s).toMatchObject({ status: "aborted", end_reason: "agent_exited_without_stopping", cleanup_pending: 1 });
    // A paused capture stopped collecting when the pause began, after its last line.
    expect(s.ended_at).toBe(pause.pauses[0].startedAt);
    expect(second.repo.pauses(sessionId)).toEqual([{ startedAt: pause.pauses[0].startedAt, endedAt: pause.pauses[0].startedAt, endReason: "agent_exited_without_stopping" }]);
    expect(second.recovered).toEqual([expect.objectContaining({ sessionId, previousStatus: "paused", endReason: "agent_exited_without_stopping" })]);
    expect(second.repo.listDiagnostics(sessionId).find((d) => d.code === "agent_restart_recovery")?.message).toContain("when its last pause began");
    // The pause had stopped the collector; nothing is left running.
    for (const pid of first.collectors) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    await waitFor(() => second.repo.pendingCleanups().length === 0, 8000, "tag restore");
    expect(adb.props).toMatchObject({ "log.tag.FA": "", "log.tag.FA-SVC": "" });
  });

  test("iOS: kill -9 mid-capture, restart: the session is closed without a device restore, history kept", async () => {
    const dir = scratch("restart-ios");
    const port = await freePort();
    const first = await startChild(dir, port);
    const start = await http(`${first.url}/api/devices/${UDID}/capture/start`, first.token, "POST", { packageName: TF_BUNDLE });
    expect(start.status).toBe(201);
    const sessionId = (start.json as { capture: { sessionId: string } }).capture.sessionId;
    let events = 0;
    for (let i = 0; i < 200 && events < 47; i++) {
      events = ((await http(`${first.url}/api/sessions/${sessionId}`, first.token)).json as { session: { eventCount: number } }).session.eventCount;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(events).toBe(47);
    await sigkill(first);

    const second = await startAgent({ dataDir: dir, port, webDist: null, ios: new FakeIos(), console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
    agents.push(second);
    expect(second.repo.getSession(sessionId)).toMatchObject({ status: "aborted", end_reason: "agent_exited_without_stopping", cleanup_pending: 0, platform: "ios" });
    expect(second.repo.countEvents(sessionId)).toBe(47);
    expect(second.manager.status().pendingCleanups).toEqual([]);
    expect(second.repo.listDiagnostics(sessionId).find((d) => d.code === "agent_restart_recovery")?.message).toContain("nothing to restore");
  }, 30_000);

  test("a clean stop (SIGTERM) closes the capture itself: nothing to recover on the next start", async () => {
    const dir = scratch("clean");
    const port = await freePort();
    const first = await startChild(dir, port);
    const start = await http(`${first.url}/api/devices/${SERIAL}/capture/start`, first.token, "POST", { packageName: PKG });
    const sessionId = (start.json as { capture: { sessionId: string } }).capture.sessionId;
    await new Promise<void>((resolve) => {
      first.proc.on("exit", () => resolve());
      first.proc.kill("SIGTERM");
    });
    expect(existsSync(join(dir, "agent.lock"))).toBe(false);
    expect(existsSync(join(dir, "agent-token"))).toBe(false);
    const second = await startAgent({ dataDir: dir, port, webDist: null, ios: null, console: "off", makeAdb: () => new FakeAdb(), findAdb: () => "/fake/adb" });
    agents.push(second);
    expect(second.recovered).toEqual([]);
    expect(second.repo.getSession(sessionId)).toMatchObject({ status: "stopped", end_reason: "agent_shutdown", log_tags_restored: 1 });
  }, 30_000);
});

describe("collectors a killed agent left running", () => {
  function orphan(platform: "android" | "ios", deviceId: string, pid: number) {
    const repo = new Repository(openDatabase(":memory:"));
    const now = new Date().toISOString();
    repo.upsertDevice({ id: deviceId, platform }, now);
    repo.createSession({ id: `ses_${platform}`, deviceId, appIdentifier: PKG, androidUser: platform === "android" ? 0 : null, startedAt: now, deviceStartEpochMs: 0, collectorCommand: ["x"], parserVersion: "x", logTagsBefore: {}, platform });
    repo.setSessionStatus(`ses_${platform}`, "running");
    repo.setCollectorPid(`ses_${platform}`, pid, now);
    return repo;
  }

  test("which command lines count as the session's collector", () => {
    expect(isSessionCollector(`/opt/homebrew/bin/adb -s ${SERIAL} logcat -v threadtime,year,zone,uid -T 1796337551.233 -s FA:V FA-SVC:V`, "android", SERIAL)).toBe(true);
    expect(isSessionCollector(`/opt/homebrew/bin/adb -s OTHER logcat -v threadtime`, "android", SERIAL)).toBe(false);
    expect(isSessionCollector(`/opt/homebrew/bin/adb -s ${SERIAL} shell getprop`, "android", SERIAL)).toBe(false);
    expect(isSessionCollector(`/usr/bin/vim -s ${SERIAL} logcat`, "android", SERIAL)).toBe(false);
    expect(isSessionCollector(`/opt/homebrew/bin/idevicesyslog -u ${UDID} --no-colors -m FirebaseAnalytics -x`, "ios", UDID)).toBe(true);
    expect(isSessionCollector(`/opt/homebrew/bin/idevicesyslog -u 00008140-OTHER --no-colors`, "ios", UDID)).toBe(false);
  });

  test("a real process that is the session's collector is stopped; one that reused the pid is left alone", async () => {
    // A stand-in collector whose argv is `…/adb -e … -s <serial> logcat …`, as ps shows a real one.
    const fake = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "-s", SERIAL, "logcat", "-v", "threadtime"], { argv0: "/opt/homebrew/bin/adb", stdio: "ignore", detached: true });
    const other = spawn("/bin/sleep", ["60"], { stdio: "ignore", detached: true });
    try {
      const lines: string[] = [];
      const logger = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
      const repo = orphan("android", SERIAL, fake.pid!);
      const manager = new CaptureManager({ makeAdb: () => new FakeAdb(), findAdb: () => null, repo, logger });
      expect(manager.recoverOrphans()).toHaveLength(1);
      const exited = new Promise((r) => fake.once("exit", r));
      expect(await manager.stopOrphanCollectors()).toBe(1);
      await exited;
      expect(repo.collectorPid("ses_android")).toBeNull();
      expect(lines.map((l) => JSON.parse(l))).toContainEqual(expect.objectContaining({ code: "recovery.collector_stopped", sessionId: "ses_android", deviceId: SERIAL, pid: fake.pid }));

      const repo2 = orphan("android", SERIAL, other.pid!);
      const m2 = new CaptureManager({ makeAdb: () => new FakeAdb(), findAdb: () => null, repo: repo2 });
      m2.recoverOrphans();
      expect(await m2.stopOrphanCollectors()).toBe(0);
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      fake.kill("SIGKILL");
      other.kill("SIGKILL");
    }
  });

  test("an iOS collector that ignores SIGTERM gets SIGKILL", async () => {
    const signals: string[] = [];
    let alive = true;
    const repo = orphan("ios", UDID, 4242);
    const manager = new CaptureManager({
      makeAdb: () => new FakeAdb(), findAdb: () => null, repo,
      processCommand: async () => (alive ? `/opt/homebrew/bin/idevicesyslog -u ${UDID} --no-colors -m FirebaseAnalytics -x` : null),
      signalProcess: (_pid, sig) => {
        signals.push(sig);
        if (sig === "SIGKILL") alive = false;
      },
    });
    manager.recoverOrphans();
    expect(await manager.stopOrphanCollectors()).toBe(1);
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  });
});
