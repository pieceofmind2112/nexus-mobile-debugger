/**
 * Milestone 15: two captures of one Android phone. A capture that found the
 * Firebase log tags already VERBOSE leaves them on at Stop (another capture may
 * need them), and a running capture checks the tags every `tagCheckMs` and sets
 * them back when another process empties them.
 */
import { afterEach, describe, expect, test } from "vitest";
import type { AgentNotification } from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const CHECK_MS = 40;
const FAST = { reconnectPollMs: 30, restartBaseDelayMs: 20, killGraceMs: 500, maxRestarts: 3, restartWindowMs: 60_000, tagCheckMs: CHECK_MS };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

function setup(opts: { timing?: Partial<typeof FAST>; repo?: Repository; adb?: FakeAdb } = {}) {
  const adb = opts.adb ?? new FakeAdb();
  // A logcat that stays quiet: the tag check is what these tests watch.
  adb.echoStdin = true;
  const repo = opts.repo ?? new Repository(openDatabase(":memory:"));
  const notes: AgentNotification[] = [];
  const manager = new CaptureManager({
    makeAdb: () => adb, findAdb: () => adb.path, repo, timing: { ...FAST, ...opts.timing }, cleanupPollMs: 20, notify: (n) => notes.push(n),
  });
  cleanup.push(() => manager.stopAll("test_cleanup"));
  const diags = (sessionId: string, code: string) => repo.listDiagnostics(sessionId).filter((d) => d.code === code);
  const getprops = () => adb.calls.filter((c) => c[3] === "getprop" && String(c[4]).startsWith("log.tag.")).length;
  return { adb, repo, manager, notes, diags, getprops };
}

const RESTORE_CMDS = [`adb -s ${SERIAL} shell setprop log.tag.FA '""'`, `adb -s ${SERIAL} shell setprop log.tag.FA-SVC '""'`];

describe("Stop leaves the tags as found", () => {
  test("tags empty at start: Stop empties them, as before", async () => {
    const t = setup();
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" });
    expect(t.diags(c.sessionId, "log_tag_was_set")).toEqual([]);
    const report = await t.manager.stop(SERIAL);
    expect(report.logTags).toEqual({ restored: true, cleanupPending: false, after: { "log.tag.FA": "", "log.tag.FA-SVC": "" } });
    expect(report.logTags.keptVerbose).toBeUndefined();
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "", "log.tag.FA-SVC": "" });
    expect(t.repo.getSession(c.sessionId)).toMatchObject({ log_tags_restored: 1, cleanup_pending: 0 });
    expect(t.diags(c.sessionId, "log_tags_restored")).toHaveLength(1);
  });

  test("tags VERBOSE at start: Stop leaves them VERBOSE, keptVerbose, nothing pending, and recovery never empties them", async () => {
    const t = setup();
    t.adb.props["log.tag.FA"] = "VERBOSE";
    t.adb.props["log.tag.FA-SVC"] = "VERBOSE";
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    const warned = t.diags(c.sessionId, "log_tag_was_set");
    expect(warned.map((d) => d.severity)).toEqual(["warning", "warning"]);
    expect(String(warned[0].message)).toBe(
      "log.tag.FA was already VERBOSE: another capture (another Nexus Mobile agent, Android Studio or adb) may be using this phone. Stop leaves the tags on so it keeps working.",
    );

    const report = await t.manager.stop(SERIAL);
    expect(report.logTags).toEqual({
      restored: false, cleanupPending: false, keptVerbose: true, manualCommands: RESTORE_CMDS,
      after: { "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" },
    });
    // Stop never emptied them.
    expect(t.adb.setpropCalls().filter((s) => s.endsWith('""'))).toEqual([]);
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" });
    expect(t.repo.getSession(c.sessionId)).toMatchObject({ status: "stopped", log_tags_restored: null, cleanup_pending: 0 });
    const left = t.diags(c.sessionId, "log_tags_left_verbose");
    expect(left.map((d) => d.severity)).toEqual(["info"]);
    expect(String(left[0].message)).toContain(RESTORE_CMDS.join(" && "));
    expect(t.diags(c.sessionId, "log_tags_not_restored")).toEqual([]);

    // The pending-restore pass (agent start, every stop, the cleanup poll) finds nothing to do.
    expect(t.repo.pendingCleanups()).toEqual([]);
    expect(t.manager.status().pendingCleanups).toEqual([]);
    t.manager.recoverOrphans();
    await sleep(100);
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" });
  });

  test("only one tag VERBOSE at start: both are left VERBOSE, and the other tag's warning says so", async () => {
    const t = setup();
    t.adb.props["log.tag.FA-SVC"] = "VERBOSE";
    t.adb.props["log.tag.FA"] = "DEBUG";
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    expect(t.diags(c.sessionId, "log_tag_was_set").map((d) => String(d.message))).toEqual([
      'log.tag.FA was "DEBUG" before capture; stop leaves it VERBOSE, since another Firebase log tag was already VERBOSE',
      expect.stringContaining("log.tag.FA-SVC was already VERBOSE"),
    ]);
    expect((await t.manager.stop(SERIAL)).logTags.keptVerbose).toBe(true);
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" });
  });

  test("tags set to something else at start: Stop restores them to empty, with today's warning", async () => {
    const t = setup();
    t.adb.props["log.tag.FA"] = "DEBUG";
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    expect(t.diags(c.sessionId, "log_tag_was_set").map((d) => String(d.message))).toEqual(['log.tag.FA was "DEBUG" before capture; stop restores it to empty']);
    const report = await t.manager.stop(SERIAL);
    expect(report.logTags).toMatchObject({ restored: true, cleanupPending: false });
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "", "log.tag.FA-SVC": "" });
  });

  test("a killed agent's capture that found the tags VERBOSE is aborted without a pending restore", () => {
    const t = setup();
    const now = new Date().toISOString();
    t.repo.upsertDevice({ id: SERIAL, platform: "android" }, now);
    for (const [id, before] of [["ses_found_on", "VERBOSE"], ["ses_found_off", ""]] as const) {
      t.repo.createSession({
        id, deviceId: SERIAL, appIdentifier: PKG, androidUser: 0, startedAt: now, deviceStartEpochMs: 0,
        collectorCommand: ["adb"], parserVersion: "x", logTagsBefore: { "log.tag.FA": before, "log.tag.FA-SVC": "" },
      });
      t.repo.setSessionStatus(id, "running");
    }
    t.manager.recoverOrphans();
    expect(t.repo.getSession("ses_found_on")).toMatchObject({ status: "aborted", cleanup_pending: 0 });
    expect(t.repo.getSession("ses_found_off")).toMatchObject({ status: "aborted", cleanup_pending: 1 });
    expect(String(t.diags("ses_found_on", "agent_restart_recovery")[0].message)).toContain("they are left on");
  });
});

describe("the tag check while capturing", () => {
  test("a tag emptied during a capture is set back within one check: one warning with the window, status published", async () => {
    const t = setup();
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await sleep(CHECK_MS * 3); // a few clean checks first
    expect(t.diags(c.sessionId, "log_tags_changed")).toEqual([]);
    const statusesBefore = t.notes.filter((n) => n.type === "capture.status").length;

    const emptiedAt = new Date().toISOString();
    t.adb.props["log.tag.FA"] = ""; // another agent's Stop
    await waitFor(() => t.diags(c.sessionId, "log_tags_changed").length > 0, CHECK_MS * 3, "log_tags_changed");
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" });
    const [d] = t.diags(c.sessionId, "log_tags_changed");
    expect(d.severity).toBe("warning");
    const m = /^log\.tag\.FA was changed to "" by another process at about (\S+); set back to VERBOSE\. Events logged between (\S+) and (\S+) may be missing\.$/.exec(String(d.message));
    if (!m) throw new Error(`unexpected message: ${String(d.message)}`);
    const [, at, from, to] = m!;
    expect(to).toBe(at);
    expect(from <= emptiedAt).toBe(true);
    expect(to >= emptiedAt).toBe(true);
    // The Live page hears it at once: the diagnostic and a fresh capture status.
    expect(t.notes.some((n) => n.type === "parser.warning" && (n.payload as { code: string }).code === "log_tags_changed")).toBe(true);
    expect(t.notes.filter((n) => n.type === "capture.status").length).toBeGreaterThan(statusesBefore);

    // Later checks are clean again: still one diagnostic.
    await sleep(CHECK_MS * 4);
    expect(t.diags(c.sessionId, "log_tags_changed")).toHaveLength(1);
    expect(c.status().state).toBe("running");
    await t.manager.stop(SERIAL);
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "", "log.tag.FA-SVC": "" });
  });

  test("the same change seen on two checks gives one diagnostic; setting back fails: an error, and the capture continues", async () => {
    const t = setup();
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    t.adb.setpropFails = true;
    t.adb.props["log.tag.FA"] = "";
    t.adb.props["log.tag.FA-SVC"] = "";
    await waitFor(() => t.diags(c.sessionId, "log_tags_set_back_failed").length > 0, CHECK_MS * 4, "set back failed");
    const reads = t.getprops();
    await waitFor(() => t.getprops() >= reads + 6, CHECK_MS * 10, "more checks"); // at least two more checks see the same change
    const failed = t.diags(c.sessionId, "log_tags_set_back_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].severity).toBe("error");
    expect(String(failed[0].message)).toContain('log.tag.FA was changed to "" and log.tag.FA-SVC was changed to ""');
    expect(t.diags(c.sessionId, "log_tags_changed")).toEqual([]);
    expect(c.status().state).toBe("running");

    // It keeps checking: once setprop works again the tags are set back, with the warning for the window.
    t.adb.setpropFails = false;
    await waitFor(() => t.diags(c.sessionId, "log_tags_changed").length === 1, CHECK_MS * 4, "set back later");
    expect(t.adb.props).toMatchObject({ "log.tag.FA": "VERBOSE", "log.tag.FA-SVC": "VERBOSE" });
    expect(t.diags(c.sessionId, "log_tags_set_back_failed")).toHaveLength(1);
    expect(c.status().state).toBe("running");
  });

  test("a capture that found the tags VERBOSE checks them too", async () => {
    const t = setup();
    t.adb.props["log.tag.FA"] = "VERBOSE";
    t.adb.props["log.tag.FA-SVC"] = "VERBOSE";
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    t.adb.props["log.tag.FA-SVC"] = "";
    await waitFor(() => t.diags(c.sessionId, "log_tags_changed").length === 1, CHECK_MS * 4, "log_tags_changed");
    expect(t.adb.props["log.tag.FA-SVC"]).toBe("VERBOSE");
  });

  test("no check while paused", async () => {
    const t = setup();
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    await t.manager.pause(SERIAL);
    const reads = t.getprops();
    t.adb.props["log.tag.FA"] = "";
    await sleep(CHECK_MS * 5);
    expect(t.getprops()).toBe(reads);
    expect(t.adb.props["log.tag.FA"]).toBe("");
    expect(t.diags(c.sessionId, "log_tags_changed")).toEqual([]);
    // Resume sets them again, as before; the checks start again.
    await t.manager.resume(SERIAL);
    expect(t.adb.props["log.tag.FA"]).toBe("VERBOSE");
    await waitFor(() => t.getprops() > reads + 2, CHECK_MS * 5, "checks after resume");
  });

  test("an unplugged phone (getprop failing) is not a change", async () => {
    const t = setup();
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    // The cable is out but logcat has not exited yet: the capture still reads as running.
    t.adb.deviceState = null;
    const reads = t.getprops();
    const setprops = t.adb.setpropCalls().length;
    await waitFor(() => t.getprops() >= reads + 3, CHECK_MS * 6, "checks while unplugged");
    expect(c.status().state).toBe("running");
    expect(t.adb.setpropCalls()).toHaveLength(setprops);
    expect(t.diags(c.sessionId, "log_tags_changed")).toEqual([]);
    expect(t.diags(c.sessionId, "log_tags_set_back_failed")).toEqual([]);
    t.adb.deviceState = "device";
  });

  test("no check while disconnected", async () => {
    const t = setup();
    const adb = t.adb;
    adb.echoStdin = false;
    adb.logcatPlan = [{ exitAfter: 20, code: 1 }];
    const c = await t.manager.start({ serial: SERIAL, packageName: PKG, relaunch: false });
    adb.spawns[0].child.on("exit", () => (adb.deviceState = null));
    await waitFor(() => c.status().state === "device_disconnected", 8000, "disconnected");
    const reads = t.getprops();
    await sleep(CHECK_MS * 5);
    expect(t.getprops()).toBe(reads);
    expect(t.diags(c.sessionId, "log_tags_changed")).toEqual([]);
  });
});
