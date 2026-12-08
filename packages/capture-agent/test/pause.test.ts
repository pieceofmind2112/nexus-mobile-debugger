/**
 * Milestone 7: pausing and resuming a capture in the same session. The fake
 * collectors echo what the test writes to their stdin (real fixture lines), so
 * the test decides exactly which lines arrive before, during and after a pause.
 */
import { afterEach, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import type { AgentNotification } from "@nexus-mobile/event-engine";
import { logcatLineEpochMs } from "@nexus-mobile/event-engine";
import { PauseGate } from "../src/adapters/pause.ts";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, FIXTURE, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";
import { FakeIos, IOS_FIXTURE, TF_BUNDLE, UDID } from "./helpers/fake-ios.ts";

const FAST = { reconnectPollMs: 30, restartBaseDelayMs: 20, killGraceMs: 500, maxRestarts: 3, restartWindowMs: 60_000 };
/** Fixture lines, 0-based (fixture line N is LINES[N - 1]). */
const LINES = readFileSync(FIXTURE, "utf8").split("\n").filter((l) => l !== "");
const IOS_LINES = readFileSync(IOS_FIXTURE, "utf8").split("\n").filter((l) => l !== "");

let cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

function setupAndroid() {
  const adb = new FakeAdb();
  adb.echoStdin = true;
  const repo = new Repository(openDatabase(":memory:"));
  const notes: AgentNotification[] = [];
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: FAST, cleanupPollMs: 30, notify: (n) => notes.push(n) });
  cleanup.push(() => manager.stopAll("test_cleanup"));
  return { adb, repo, manager, notes };
}

function setupIos() {
  const ios = new FakeIos();
  ios.echoStdin = true;
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const notes: AgentNotification[] = [];
  const manager = new CaptureManager({
    makeAdb: () => adb, findAdb: () => adb.path, repo, timing: FAST, ios, resolverTiming: { retryMs: 20, maxAttempts: 3 }, notify: (n) => notes.push(n),
  });
  cleanup.push(() => manager.stopAll("test_cleanup"));
  return { ios, repo, manager, notes };
}

const write = (child: { stdin: NodeJS.WritableStream }, lines: string[]) => child.stdin.write(lines.map((l) => l + "\n").join(""));
const alive = (c: { exitCode: number | null; signalCode: NodeJS.Signals | null }) => c.exitCode === null && c.signalCode === null;
const codes = (repo: Repository, id: string) => repo.listDiagnostics(id).map((d) => d.code);
const rawTexts = (repo: Repository, id: string) => repo.listRaw(id, { limit: 100_000, afterId: 0 });

describe("PauseGate", () => {
  test("passes lines through until paused, then drops and counts them", () => {
    const g = new PauseGate();
    expect(g.filter(["a", "b"])).toEqual(["a", "b"]);
    g.paused = true;
    expect(g.filter(["c", "d", "e"])).toEqual([]);
    g.drop();
    expect(g.takeDropped()).toBe(4);
    expect(g.takeDropped()).toBe(0);
  });
});

describe("pause and resume (Android, fake logcat)", () => {
  test("same session; collector stopped while paused; resume restarts logcat from the device time and drops anything older", async () => {
    const { adb, repo, manager } = setupAndroid();
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    const sessionId = c.sessionId;
    write(adb.spawns[0].child, LINES.slice(0, 200));
    await waitFor(() => c.status().counts.rawLines === 201, 8000, "first lines");
    const eventsBefore = c.status().counts.events;
    expect(eventsBefore).toBeGreaterThan(0);

    const paused = await manager.pause(SERIAL);
    expect(paused.state).toBe("paused");
    expect(paused.sessionId).toBe(sessionId);
    expect(repo.getSession(sessionId)!.status).toBe("paused");
    await waitFor(() => !alive(adb.spawns[0].child), 3000, "logcat stopped");
    expect(adb.spawns).toHaveLength(1);
    expect(paused.pauses).toEqual([{ startedAt: expect.any(String), endedAt: null, endReason: null }]);
    // Tags are left VERBOSE while paused (restored on stop).
    expect(adb.props["log.tag.FA"]).toBe("VERBOSE");
    await expect(manager.pause(SERIAL)).rejects.toMatchObject({ code: "already_paused", httpStatus: 409 });

    // Resume from the device time of fixture line 416 (11:16:22.625).
    adb.deviceEpochMs = logcatLineEpochMs(LINES[415])!;
    const resumed = await manager.resume(SERIAL);
    expect(resumed).toMatchObject({ state: "running", sessionId });
    expect(adb.spawns).toHaveLength(2);
    expect(adb.spawns[1].args).toContain((adb.deviceEpochMs / 1000).toFixed(3));
    await expect(manager.resume(SERIAL)).rejects.toMatchObject({ code: "not_paused", httpStatus: 409 });

    // A logcat that replays its buffer: lines 380-415 are older than the resume time.
    write(adb.spawns[1].child, LINES.slice(379, 440));
    const pause = () => repo.pauseRows(sessionId)[0];
    await waitFor(() => c.status().counts.rawLines === 201 + 1 + 25, 8000, "lines after the resume");
    expect(pause()).toMatchObject({ end_reason: "resumed", resume_device_epoch_ms: adb.deviceEpochMs, dropped_lines: 36 });
    expect(codes(repo, sessionId)).toEqual(expect.arrayContaining(["capture_paused", "capture_resumed", "pause_replay_dropped"]));

    // Nothing stored has a host time inside the pause, or a device time inside the paused window.
    const { started_at, ended_at } = pause();
    const raws = rawTexts(repo, sessionId);
    expect(raws.filter((r) => r.received_at >= started_at && r.received_at <= ended_at!)).toEqual([]);
    const afterResume = raws.filter((r) => r.received_at > ended_at!);
    const deviceTimes = afterResume.map((r) => logcatLineEpochMs(r.raw_text)).filter((ms): ms is number => ms !== null);
    expect(deviceTimes.filter((ms) => ms < adb.deviceEpochMs)).toEqual([]);
    expect(afterResume.map((r) => r.raw_text)).toContain(LINES[415]);
    const events = repo.listEvents(sessionId, { limit: 1000, offset: 0 });
    for (const e of events) expect(e.timestamps.received < started_at || e.timestamps.received > ended_at!).toBe(true);

    const report = await manager.stop(SERIAL);
    expect(report.status).toBe("stopped");
    expect(repo.pauseRows(sessionId)).toHaveLength(1);
  });

  test("a batch dump cut by the pause is dropped with a parser.warning, never joined with lines after the resume", async () => {
    const { adb, repo, manager, notes } = setupAndroid();
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    // Fixture line 239 opens `batch {`; stop half-way through it.
    write(adb.spawns[0].child, LINES.slice(0, 250));
    await waitFor(() => c.status().counts.rawLines === 251, 8000, "lines up to the open batch");
    await manager.pause(SERIAL);
    const cut = repo.listDiagnostics(c.sessionId).filter((d) => d.code === "event_cut_by_pause");
    expect(cut).toHaveLength(1);
    expect(cut[0]).toMatchObject({ source: "parser", severity: "warning" });
    expect(cut[0].rawRecordIds.length).toBeGreaterThan(5);
    expect(notes.some((n) => n.type === "parser.warning" && n.payload.code === "event_cut_by_pause")).toBe(true);

    // The rest of the dump after the resume never completes it: no typed upgrade, no truncated_batch for the old one.
    adb.deviceEpochMs = logcatLineEpochMs(LINES[249])!;
    await manager.resume(SERIAL);
    write(adb.spawns[1].child, LINES.slice(249, 300));
    await waitFor(() => c.status().counts.rawLines >= 251 + 1 + 40, 8000, "rest of the dump");
    await manager.stop(SERIAL);
    expect(c.status().counts.typedUpgrades).toBe(0);
  });

  test("stop while paused ends the session normally, restores the tags and closes the pause", async () => {
    const { adb, repo, manager } = setupAndroid();
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await manager.pause(SERIAL);
    const report = await manager.stop(SERIAL);
    expect(report).toMatchObject({ status: "stopped", logTags: { restored: true, cleanupPending: false } });
    expect(adb.props["log.tag.FA"]).toBe("");
    expect(adb.props["log.tag.FA-SVC"]).toBe("");
    expect(repo.getSession(c.sessionId)!.status).toBe("stopped");
    expect(repo.pauses(c.sessionId)).toEqual([{ startedAt: expect.any(String), endedAt: expect.any(String), endReason: "stopped" }]);
    expect(manager.get(SERIAL)).toBeUndefined();
  });

  test("a device unplugged while paused leaves the session paused, also after it comes back; resume refuses while it is gone", async () => {
    const { adb, repo, manager } = setupAndroid();
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await manager.pause(SERIAL);
    adb.deviceState = null;
    await new Promise((r) => setTimeout(r, 200));
    expect(c.state).toBe("paused");
    await expect(manager.resume(SERIAL)).rejects.toMatchObject({ code: "device_not_ready", httpStatus: 409 });
    expect(c.state).toBe("paused");
    adb.deviceState = "device";
    await new Promise((r) => setTimeout(r, 200));
    expect(c.state).toBe("paused");
    expect(adb.spawns).toHaveLength(1);
    expect(repo.pauses(c.sessionId)[0].endedAt).toBeNull();
    await manager.resume(SERIAL);
    expect(c.state).toBe("running");
    expect(adb.spawns).toHaveLength(2);
  });

  test("a capture waiting for its device can be paused: the reconnect does not restart logcat", async () => {
    const { adb, manager } = setupAndroid();
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    adb.deviceState = null;
    adb.spawns[0].child.kill("SIGKILL");
    await waitFor(() => c.state === "device_disconnected", 3000, "disconnected");
    await manager.pause(SERIAL);
    adb.deviceState = "device";
    await new Promise((r) => setTimeout(r, 200));
    expect(c.state).toBe("paused");
    expect(adb.spawns).toHaveLength(1);
  });

  test("errors: no capture (404), starting/stopped captures cannot be paused, a capture that is not paused cannot be resumed", async () => {
    const { manager } = setupAndroid();
    await expect(manager.pause(SERIAL)).rejects.toMatchObject({ code: "no_capture", httpStatus: 404 });
    await expect(manager.resume(SERIAL)).rejects.toMatchObject({ code: "no_capture", httpStatus: 404 });
    await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await expect(manager.resume(SERIAL)).rejects.toMatchObject({ code: "not_paused", httpStatus: 409 });
    // A second capture on a paused device is still refused.
    await manager.pause(SERIAL);
    await expect(manager.start({ serial: SERIAL, packageName: PKG, relaunch: false })).rejects.toMatchObject({ code: "capture_already_running", httpStatus: 409 });
  });
});

describe("pause and resume (iOS, fake idevicesyslog)", () => {
  test("an open record cut by the pause is dropped with a warning; resume reconnects in the same session; stop while paused", async () => {
    const { ios, repo, manager, notes } = setupIos();
    const c = await manager.start({ platform: "ios", serial: UDID, packageName: TF_BUNDLE, mode: "stream" });
    const sessionId = c.sessionId;
    // Find a record that opens with "{" and stop after its first continuation line.
    const open = IOS_LINES.findIndex((l) => l.includes("I-ACS023051") && l.endsWith("{"));
    expect(open).toBeGreaterThan(-1);
    write(ios.spawns[0].child, IOS_LINES.slice(0, open + 2));
    await waitFor(() => c.status().counts.rawLines === open + 3, 8000, "lines up to the open record");

    await manager.pause(UDID);
    expect(c.state).toBe("paused");
    await waitFor(() => ios.liveCollectors() === 0, 3000, "idevicesyslog stopped");
    const cut = repo.listDiagnostics(sessionId).filter((d) => d.code === "event_cut_by_pause");
    expect(cut).toHaveLength(1);
    expect(cut[0].rawRecordIds).toHaveLength(2);
    expect(notes.some((n) => n.type === "parser.warning" && n.payload.code === "event_cut_by_pause")).toBe(true);

    await manager.resume(UDID);
    expect(c.state).toBe("running");
    expect(ios.spawns).toHaveLength(2);
    expect(c.sessionId).toBe(sessionId);

    await manager.pause(UDID);
    const report = await manager.stop(UDID);
    expect(report.status).toBe("stopped");
    expect(repo.pauses(sessionId).map((p) => p.endReason)).toEqual(["resumed", "stopped"]);
    expect(codes(repo, sessionId)).toEqual(expect.arrayContaining(["capture_paused", "capture_resumed", "ios_capture_stopped"]));
  });

  test("pause stops idevicesyslog without a disconnect warning; after the resume a real `[disconnected:…]` is reported again", async () => {
    const { ios, repo, manager } = setupIos();
    ios.disconnectOnTerm = true;
    const c = await manager.start({ platform: "ios", serial: UDID, packageName: TF_BUNDLE, mode: "stream" });
    const sessionId = c.sessionId;
    write(ios.spawns[0].child, IOS_LINES.slice(0, 20));
    await waitFor(() => c.status().counts.rawLines === 21, 8000, "first lines");

    await manager.pause(UDID);
    await waitFor(() => ios.liveCollectors() === 0, 3000, "idevicesyslog stopped");
    expect(codes(repo, sessionId)).not.toContain("relay_disconnected");
    // Printed after the pause began: dropped like any line from the paused window.
    expect(c.status().counts.rawLines).toBe(21);
    expect(repo.pauseRows(sessionId)[0].dropped_lines).toBe(1);

    await manager.resume(UDID);
    await waitFor(() => c.status().counts.rawLines === 22, 8000, "second connected line");
    write(ios.spawns[1].child, [`[disconnected:${UDID}]`]);
    await waitFor(() => codes(repo, sessionId).includes("relay_disconnected"), 3000, "disconnect after resume");

    await manager.stop(UDID);
    expect(codes(repo, sessionId).filter((x) => x === "relay_disconnected")).toHaveLength(1);
    expect(rawTexts(repo, sessionId).filter((r) => r.parse_status === "relay_status").map((r) => r.raw_text)).toEqual([
      `[connected:${UDID}]`, `[connected:${UDID}]`, `[disconnected:${UDID}]`, `[disconnected:${UDID}]`,
    ]);
  });

  test("an iPhone that is gone or untrusted cannot be resumed: the capture stays paused", async () => {
    const { ios, manager } = setupIos();
    const c = await manager.start({ platform: "ios", serial: UDID, packageName: TF_BUNDLE, mode: "stream" });
    await manager.pause(UDID);
    ios.present = false;
    await expect(manager.resume(UDID)).rejects.toMatchObject({ code: "device_not_ready" });
    ios.present = true;
    ios.trusted = false;
    await expect(manager.resume(UDID)).rejects.toMatchObject({ code: "device_not_ready" });
    expect(c.state).toBe("paused");
    ios.trusted = true;
    await manager.resume(UDID);
    expect(c.state).toBe("running");
  });
});
