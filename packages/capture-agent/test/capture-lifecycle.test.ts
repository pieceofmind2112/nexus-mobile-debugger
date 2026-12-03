import { afterEach, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { DEVICE_EPOCH_MS, FakeAdb, FIXTURE, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const FIXTURE_LINES = readFileSync(FIXTURE, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("---------"));
const FAST = { reconnectPollMs: 30, restartBaseDelayMs: 20, killGraceMs: 500, maxRestarts: 3, restartWindowMs: 60_000 };

let cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

function setup() {
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: FAST, cleanupPollMs: 30 });
  cleanup.push(() => manager.stopAll("test_cleanup"));
  return { adb, repo, manager };
}

describe("capture lifecycle (fake adb, real fixture through a real child process)", () => {
  test("start sets tags, spawns the collector with -T, relaunches the app; stop restores and verifies tags", async () => {
    const { adb, repo, manager } = setup();
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: true });

    expect(adb.props["log.tag.FA"]).toBe("VERBOSE");
    expect(adb.props["log.tag.FA-SVC"]).toBe("VERBOSE");
    expect(adb.spawns[0].args).toEqual([
      "-s", SERIAL, "logcat", "-v", "threadtime,year,zone,uid", "-T", (DEVICE_EPOCH_MS / 1000).toFixed(3), "-s", "FA:V", "FA-SVC:V",
    ]);
    const am = adb.calls.filter((x) => x[3] === "am").map((x) => x.slice(4).join(" "));
    expect(am).toEqual(["force-stop --user 0 com.chickfila.play", "start --user 0 -n com.chickfila.play/com.unity3d.player.UnityPlayerActivity"]);
    // Collector before relaunch.
    const spawnedBefore = adb.calls.findIndex((x) => x[3] === "am");
    expect(spawnedBefore).toBeGreaterThan(-1);

    await waitFor(() => c.status().counts.rawLines === FIXTURE_LINES.length + 1, 8000, "all lines ingested");
    expect(c.status().counts.events).toBe(26);
    expect(c.status().counts.rejected).toBe(1);

    const report = await manager.stop(SERIAL);
    expect(report.logTags).toMatchObject({ restored: true, cleanupPending: false, after: { "log.tag.FA": "", "log.tag.FA-SVC": "" } });
    expect(adb.setpropCalls()).toEqual(["log.tag.FA VERBOSE", "log.tag.FA-SVC VERBOSE", 'log.tag.FA ""', 'log.tag.FA-SVC ""']);
    expect(adb.spawns[0].child.exitCode !== null || adb.spawns[0].child.signalCode !== null).toBe(true);
    const s = repo.getSession(c.sessionId)!;
    expect(s.status).toBe("stopped");
    expect(s.log_tags_restored).toBe(1);
    expect(s.app_version).toBe("2026.6.1");
    expect(manager.get(SERIAL)).toBeUndefined();
  });

  test("never runs two collectors for one device, even for concurrent starts", async () => {
    const { adb, manager } = setup();
    const [a, b] = await Promise.allSettled([
      manager.start({ serial: SERIAL, packageName: PKG, relaunch: false }),
      manager.start({ serial: SERIAL, packageName: PKG, relaunch: false }),
    ]);
    expect(a.status).toBe("fulfilled");
    expect(b.status === "rejected" && (b.reason as { code: string }).code).toBe("capture_already_running");
    await expect(manager.start({ serial: SERIAL, packageName: PKG, relaunch: false })).rejects.toMatchObject({ code: "capture_already_running", httpStatus: 409 });
    expect(adb.spawns).toHaveLength(1);
  });

  test("an unexpected collector exit mid-stream is resumed with -T and nothing is stored twice", async () => {
    const { adb, repo, manager } = setup();
    // First collector dies after 300 lines (mid-line), the second stays alive.
    adb.logcatPlan = [{ exitAfter: 300, code: 255 }];
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await waitFor(() => adb.spawns.length === 2, 8000, "collector restart");
    await waitFor(() => c.status().counts.events === 26 && c.status().state === "running", 8000, "all events after restart");
    await new Promise((r) => setTimeout(r, 200)); // let any stray duplicates arrive
    expect(c.status().counts.events).toBe(26);
    expect(c.status().restarts).toBe(1);
    expect(c.status().duplicatesDropped).toBeGreaterThan(0);
    // -T on resume is the last line seen, not the session start.
    expect(adb.spawns[1].args[adb.spawns[1].args.indexOf("-T") + 1]).not.toBe(adb.spawns[0].args[adb.spawns[0].args.indexOf("-T") + 1]);
    const raw = repo.listRaw(c.sessionId, { limit: 5000, afterId: 0 });
    const complete = raw.filter((r) => r.parse_status !== "partial_line" && r.parse_status !== "marker").map((r) => r.raw_text);
    expect(complete).toEqual(FIXTURE_LINES); // every line exactly once, in order
    expect(raw.filter((r) => r.parse_status === "partial_line")).toHaveLength(1);
    const codes = repo.listDiagnostics(c.sessionId).map((d) => String(d.code));
    expect(codes).toContain("collector_exited");
    expect(codes).toContain("collector_restarted");
    await manager.stop(SERIAL);
  });

  test("device disconnect during capture: waits, re-applies tags on reconnect, resumes", async () => {
    const { adb, repo, manager } = setup();
    adb.logcatPlan = [{ exitAfter: 150, code: 1 }];
    adb.deviceState = "device";
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    // Pull the cable as the first collector dies.
    adb.spawns[0].child.on("exit", () => {
      adb.deviceState = null;
      adb.props["log.tag.FA"] = ""; // e.g. the phone rebooted meanwhile
      adb.props["log.tag.FA-SVC"] = "";
    });
    await waitFor(() => c.status().state === "device_disconnected", 8000, "disconnected state");
    expect(adb.spawns).toHaveLength(1);
    adb.deviceState = "device";
    await waitFor(() => c.status().state === "running" && adb.spawns.length === 2, 8000, "resume after reconnect");
    expect(adb.props["log.tag.FA"]).toBe("VERBOSE");
    await waitFor(() => c.status().counts.events === 26, 8000, "all events");
    const codes = repo.listDiagnostics(c.sessionId).map((d) => String(d.code));
    expect(codes).toEqual(expect.arrayContaining(["collector_exited", "device_disconnected", "device_reconnected"]));
    await manager.stop(SERIAL);
  });

  test("stop while disconnected leaves a pending tag restore that runs when the device returns", async () => {
    const { adb, repo, manager } = setup();
    adb.logcatPlan = [{ exitAfter: 50, code: 1 }];
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    adb.spawns[0].child.on("exit", () => (adb.deviceState = null));
    await waitFor(() => c.status().state === "device_disconnected", 8000, "disconnected");
    const report = await manager.stop(SERIAL);
    expect(report.logTags).toMatchObject({ restored: false, cleanupPending: true });
    expect(report.logTags.manualCommands).toEqual([`adb -s ${SERIAL} shell setprop log.tag.FA '""'`, `adb -s ${SERIAL} shell setprop log.tag.FA-SVC '""'`]);
    expect(manager.status().pendingCleanups).toHaveLength(1);
    expect(adb.props["log.tag.FA"]).toBe("VERBOSE");
    adb.deviceState = "device";
    await waitFor(() => manager.status().pendingCleanups.length === 0, 8000, "pending cleanup");
    expect(adb.props["log.tag.FA"]).toBe("");
    expect(adb.props["log.tag.FA-SVC"]).toBe("");
    expect(repo.getSession(c.sessionId)!.log_tags_restored).toBe(1);
  });

  test("a collector that keeps dying fails the capture and still restores the tags", async () => {
    const { adb, repo, manager } = setup();
    adb.logcatPlan = Array.from({ length: 10 }, () => ({ exitAfter: 0, code: 1 }));
    const c = await manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await waitFor(() => c.status().state === "failed", 8000, "failed state");
    expect(adb.spawns).toHaveLength(FAST.maxRestarts + 1);
    expect(adb.props["log.tag.FA"]).toBe("");
    expect(repo.getSession(c.sessionId)!.status).toBe("failed");
    expect(repo.listDiagnostics(c.sessionId).map((d) => String(d.code))).toContain("collector_failed");
    expect(manager.get(SERIAL)).toBeUndefined();
  });

  test("start errors: device unauthorized, package missing, no adb", async () => {
    const { adb, manager } = setup();
    adb.deviceState = "unauthorized";
    await expect(manager.start({ serial: SERIAL, packageName: PKG, relaunch: true })).rejects.toMatchObject({ code: "device_not_ready", httpStatus: 409 });
    adb.deviceState = "device";
    await expect(manager.start({ serial: SERIAL, packageName: "com.not.installed", relaunch: true })).rejects.toMatchObject({ code: "package_not_installed" });
    expect(adb.setpropCalls()).toEqual([]); // nothing was changed on the device
    const noAdb = new CaptureManager({ makeAdb: () => adb, findAdb: () => null, repo: new Repository(openDatabase(":memory:")) });
    await expect(noAdb.start({ serial: SERIAL, packageName: PKG, relaunch: true })).rejects.toMatchObject({ code: "adb_missing" });
  });

  test("a session left running by a crashed agent is aborted and its device's tags restored on next start", async () => {
    const { adb, repo, manager } = setup();
    // State a killed agent leaves behind: a 'running' row and VERBOSE tags on the device.
    const now = new Date().toISOString();
    repo.upsertDevice({ id: SERIAL, platform: "android" }, now);
    repo.createSession({
      id: "ses_orphan", deviceId: SERIAL, appIdentifier: PKG, androidUser: 0, startedAt: now, deviceStartEpochMs: 0,
      collectorCommand: ["adb"], parserVersion: "x", logTagsBefore: { "log.tag.FA": "", "log.tag.FA-SVC": "" },
    });
    repo.setSessionStatus("ses_orphan", "running");
    adb.props["log.tag.FA"] = "VERBOSE";
    adb.props["log.tag.FA-SVC"] = "VERBOSE";
    adb.deviceState = null; // device away when the agent restarts

    manager.recoverOrphans();
    expect(repo.getSession("ses_orphan")).toMatchObject({ status: "aborted", cleanup_pending: 1, end_reason: "agent_exited_without_stopping" });
    expect(manager.status().pendingCleanups.map((p) => p.sessionId)).toEqual(["ses_orphan"]);
    adb.deviceState = "device";
    await waitFor(() => repo.pendingCleanups().length === 0, 8000, "orphan cleanup");
    expect(adb.props).toMatchObject({ "log.tag.FA": "", "log.tag.FA-SVC": "" });
  });
});
