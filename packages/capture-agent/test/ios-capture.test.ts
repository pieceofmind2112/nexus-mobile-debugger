/**
 * iOS capture lifecycle with a fake libimobiledevice/devicectl: the real
 * (redacted) fixtures are replayed through a real child process in chunks
 * that split lines and multi-line records.
 */
import { afterEach, describe, expect, test } from "vitest";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { IosCapture } from "../src/adapters/ios/ios-capture.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, waitFor } from "./helpers/fake-adb.ts";
import { DEVICECTL_ID, FakeIos, IOS_FIXTURE_DEBUG_OFF, STORE_EXE, TF_BUNDLE, UDID } from "./helpers/fake-ios.ts";

const FAST = { reconnectPollMs: 30, restartBaseDelayMs: 20, killGraceMs: 500, maxRestarts: 3, restartWindowMs: 60_000 };
/** Fixture lines plus the `[connected:<udid>]` line idevicesyslog prints first. */
const MAIN_LINES = 2690 + 1;

let cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

function setup(configure: (ios: FakeIos) => void = () => {}) {
  const ios = new FakeIos();
  configure(ios);
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => adb.path, repo, timing: FAST, ios, resolverTiming: { retryMs: 20, maxAttempts: 3 } });
  cleanup.push(() => manager.stopAll("test_cleanup"));
  return { ios, adb, repo, manager };
}

const stream = { platform: "ios" as const, serial: UDID, packageName: TF_BUNDLE, mode: "stream" as const };
const diagCodes = (repo: Repository, id: string) => repo.listDiagnostics(id).map((d) => d.code);

describe("iOS capture (fake idevicesyslog / devicectl, real fixtures)", () => {
  test("stream mode: exact collector command, no relaunch, events attributed by pid; stop changes nothing on the device", async () => {
    const { ios, repo, manager } = setup();
    const c = await manager.start(stream);
    expect(c.platform).toBe("ios");
    expect(ios.spawns).toHaveLength(1);
    expect(ios.spawns[0].args).toEqual(["-u", UDID, "--no-colors", "-m", "FirebaseAnalytics", "-x"]);
    expect(ios.spawns[0].args).not.toContain("-p");
    expect(ios.devicectlCalls("device process launch")).toHaveLength(0);

    await waitFor(() => c.status().counts.rawLines === MAIN_LINES && c.status().counts.events === 47, 8000, "all 47 events");
    const st = c.status();
    expect(st.counts.rejected).toBe(1);
    expect(st.counts.pendingAttribution).toBe(0);
    expect(st.counts.ambiguousEvents).toBe(0);
    expect(st.ios?.mode).toBe("stream");
    expect(st.ios?.processes).toMatchObject([{ pid: 1005, bundleId: TF_BUNDLE, attribution: "pid_process_list", isTarget: true, debugLogging: true }]);
    expect(st.ios?.debug.state).toBe("on");

    const events = repo.listEvents(c.sessionId, { limit: 100, offset: 0, order: "asc" });
    expect(events).toHaveLength(47);
    const first = events[0];
    expect(first).toMatchObject({ platform: "ios", eventName: "startup" });
    expect(first.capture).toMatchObject({ attribution: "pid_process_list", recordKind: "logging_event_record" });
    expect(first.capture.ios).toMatchObject({ pid: 1005, resolvedBundleId: TF_BUNDLE, debugMarked: true, sdkVersion: "12.12.0" });
    expect(first.timestamps.deviceTimeInferred).toEqual({ year: true, zone: true, source: "device_clock", utcOffsetMinutes: -360 });
    expect(first.timestamps.deviceText).toBe("Dec  3 12:23:02.044130");
    expect(first.timestamps.device).toBe("2026-12-03T12:23:02.044-06:00");
    // Evidence: the event record, the debug-marked copy and the "logged" copy.
    expect(new Set(repo.eventEvidence(first.id).map((e) => e.role))).toEqual(new Set(["event", "sdk_debug", "sdk_logged"]));
    expect(diagCodes(repo, c.sessionId)).toEqual(expect.arrayContaining(["ios_capture_started", "stream_only", "pid_resolved", "app_started", "debug_mode_on", "debug_events"]));
    // idevicesyslog's own `[connected:<udid>]` line is stored, marked, and is not a parser problem.
    expect(repo.rawStatusCounts(c.sessionId)).toMatchObject({ relay_status: 1 });
    // I-ACS023008 and I-ACS023009 both say "on": reported once.
    expect(diagCodes(repo, c.sessionId).filter((x) => x === "debug_mode_on")).toHaveLength(1);
    expect(diagCodes(repo, c.sessionId)).not.toContain("orphan_line");

    const report = await manager.stop(UDID);
    expect(report.status).toBe("stopped");
    expect(report.logTags).toMatchObject({ notApplicable: true, restored: false, cleanupPending: false });
    expect(report.ios).toMatchObject({ debug: { state: "on", pid: 1005 }, collectorStillRunning: false });
    expect(report.debugMode.warning).toMatch(/persists/);
    expect(ios.liveCollectors()).toBe(0);
    const s = repo.getSession(c.sessionId)!;
    expect(s).toMatchObject({ status: "stopped", platform: "ios", app_identifier: TF_BUNDLE, capture_mode: "stream", app_version: "2026.6.1", app_version_code: "423" });
    expect(JSON.parse(s.platform_details!)).toMatchObject({ devicectlId: DEVICECTL_ID, developerMode: "enabled", idevicesyslogVersion: "1.4.0", clock: { source: "device_clock", utcOffsetMinutes: -360 } });
    expect(diagCodes(repo, c.sessionId)).toEqual(expect.arrayContaining(["ios_capture_stopped", "debug_mode_still_enabled"]));
    // No device setting was touched: only read-only commands besides the collector.
    expect(ios.calls.filter((x) => x.tool === "devicectl").map((x) => x.args.slice(0, 3).join(" "))).not.toContain("device process launch");
  });

  test("two apps share the CFAPlay executable: a pid of the App Store build is not the target", async () => {
    const { ios, repo, manager } = setup((f) => f.processes.set(1005, STORE_EXE));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.rawLines === MAIN_LINES && c.status().counts.otherAppEvents === 47, 8000, "all classified");
    expect(c.status().counts.events).toBe(0);
    expect(c.status().counts.rejected).toBe(0);
    expect(c.status().ios?.processes).toMatchObject([{ pid: 1005, bundleId: "com.cfahome.play", isTarget: false }]);
    expect(repo.rawStatusCounts(c.sessionId).other_app).toBeGreaterThan(0);
    expect(c.status().ios?.debug.state).toBe("unknown");
    expect(ios.spawns).toHaveLength(1);
  });

  test("without devicectl every event is stored but marked ambiguous", async () => {
    const { repo, manager } = setup((f) => (f.devicectlAvailable = false));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.events === 47, 8000, "47 events");
    expect(c.status().counts.ambiguousEvents).toBe(47);
    expect(c.status().ios?.devicectlAvailable).toBe(false);
    const ev = repo.listEvents(c.sessionId, { limit: 1, offset: 0, order: "asc" })[0];
    expect(ev.capture.attribution).toBe("ambiguous");
    expect(ev.capture.confidence).not.toBe("high");
    expect(ev.warnings.join(" ")).toMatch(/attribution ambiguous/);
    expect(diagCodes(repo, c.sessionId)).toEqual(expect.arrayContaining(["devicectl_unavailable", "app_not_checked", "attribution_ambiguous"]));
    expect(repo.listRejected(c.sessionId)[0].reason).toMatch(/attribution ambiguous/);
  });

  test("records are held while the pid is resolved, then released (devicectl failing twice first)", async () => {
    const { ios, manager } = setup((f) => (f.processFailures = 2));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.events === 47, 8000, "47 events");
    expect(c.status().counts.pendingAttribution).toBe(0);
    expect(ios.devicectlCalls("device info processes").length).toBeGreaterThanOrEqual(3);
    expect(c.status().ios?.processes[0]).toMatchObject({ attribution: "pid_process_list", bundleId: TF_BUNDLE });
  });

  test("a pid that exited before devicectl listed processes is ambiguous, not guessed from its name", async () => {
    // The list is read fine; pid 1005 is just not in it any more.
    const { repo, manager } = setup((f) => {
      f.processes.clear();
      f.processes.set(1, "file:///sbin/launchd");
    });
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.events === 47, 8000, "47 events");
    expect(c.status().counts.ambiguousEvents).toBe(47);
    expect(repo.listDiagnostics(c.sessionId).find((d) => d.code === "attribution_ambiguous")?.message).toMatch(/not running/);
  });

  test("records still held when the capture stops are stored as ambiguous, not lost", async () => {
    let open!: () => void;
    const { manager, repo } = setup((f) => (f.processGate = new Promise<void>((r) => (open = r))));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.rawLines === MAIN_LINES, 8000, "all lines");
    expect(c.status().counts.events).toBe(0);
    expect(c.status().counts.pendingAttribution).toBe(47);
    const report = await manager.stop(UDID);
    open();
    expect(report.counts.events).toBe(47);
    expect(report.counts.ambiguousEvents).toBe(47);
    expect(report.counts.pendingAttribution).toBe(0);
    expect(repo.listDiagnostics(c.sessionId).find((d) => d.code === "attribution_ambiguous")?.message).toMatch(/stopped before the pid was resolved/);
  });

  test("debug off for a launch is reported from the log (I-ACS023008), then on for the next launch", async () => {
    const { repo, manager } = setup((f) => (f.fixture = IOS_FIXTURE_DEBUG_OFF));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.events === 4 && c.status().counts.rejected === 2, 8000, "4 events");
    const off = repo.listDiagnostics(c.sessionId).find((d) => d.code === "debug_mode_off");
    expect(off?.severity).toBe("warning");
    expect(off?.message).toMatch(/pid 986/);
    const procs = c.status().ios!.processes;
    expect(procs.map((p) => [p.pid, p.debugLogging])).toEqual([[986, false], [992, true]]);
    expect(c.status().ios?.debug).toMatchObject({ state: "on", pid: 992 });
  });

  test("launch_debug needs the acknowledgement, devicectl and Developer Mode; then relaunches with `--` and attributes the launched pid", async () => {
    const a = setup();
    await expect(a.manager.start({ ...stream, mode: "launch_debug" as const })).rejects.toMatchObject({ code: "acknowledgement_required", httpStatus: 400 });
    expect(a.ios.spawns).toHaveLength(0);
    expect(a.ios.devicectlCalls("device process launch")).toHaveLength(0);

    const b = setup((f) => (f.developerMode = "disabled"));
    await expect(b.manager.start({ ...stream, mode: "launch_debug" as const, acknowledgeProductionImpact: true })).rejects.toMatchObject({ code: "developer_mode_disabled", httpStatus: 409 });
    const d = setup((f) => (f.devicectlAvailable = false));
    await expect(d.manager.start({ ...stream, mode: "launch_debug" as const, acknowledgeProductionImpact: true })).rejects.toMatchObject({ code: "devicectl_unavailable" });

    const { ios, repo, manager } = setup();
    const c = await manager.start({ ...stream, mode: "launch_debug" as const, acknowledgeProductionImpact: true });
    expect(ios.devicectlCalls("device process launch").map((x) => x.args)).toEqual([
      ["device", "process", "launch", "--terminate-existing", "--device", DEVICECTL_ID, TF_BUNDLE, "--", "-FIRDebugEnabled"],
    ]);
    // The collector was running before the relaunch.
    const order = ios.calls.map((x) => (x.tool === "devicectl" ? x.args.slice(0, 3).join(" ") : x.tool));
    expect(order.indexOf("idevicesyslog")).toBeLessThan(order.indexOf("device process launch"));
    await waitFor(() => c.status().counts.events === 47, 8000, "47 events");
    expect(c.status().ios).toMatchObject({ mode: "launch_debug", launchedPid: 1005 });
    // Registered at launch, before any log line: the name comes from the first header.
    expect(c.status().ios?.processes[0]).toMatchObject({ pid: 1005, processName: "CFAPlay", attribution: "launch_pid" });
    expect(repo.listEvents(c.sessionId, { limit: 1, offset: 0 })[0].capture.attribution).toBe("launch_pid");
    expect(repo.listDiagnostics(c.sessionId).find((x) => x.code === "app_launched")?.message).toContain(
      `(pid 1005, read from result.process.processIdentifier in devicectl's JSON): DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun devicectl device process launch --terminate-existing --device ${DEVICECTL_ID} ${TF_BUNDLE} -- -FIRDebugEnabled.`,
    );
    expect(repo.getSession(c.sessionId)?.capture_mode).toBe("launch_debug");
  });

  test("a failed relaunch fails the start and leaves no collector running", async () => {
    const { ios, manager, repo } = setup((f) => (f.launchFails = true));
    await expect(manager.start({ ...stream, mode: "launch_debug" as const, acknowledgeProductionImpact: true })).rejects.toMatchObject({ code: "launch_failed" });
    await waitFor(() => ios.liveCollectors() === 0, 3000, "collector killed");
    expect(manager.get(UDID)).toBeUndefined();
    expect(repo.listSessions()[0].status).toBe("failed");
  });

  test("refuses untrusted, missing, unknown-app and tool-less starts before spawning anything", async () => {
    const t = setup((f) => (f.trusted = false));
    await expect(t.manager.start(stream)).rejects.toMatchObject({ code: "device_not_ready", httpStatus: 409 });
    const m = setup((f) => (f.present = false));
    await expect(m.manager.start(stream)).rejects.toMatchObject({ code: "device_not_ready" });
    const n = setup((f) => (f.installed = ["com.cfahome.play"]));
    await expect(n.manager.start(stream)).rejects.toMatchObject({ code: "app_not_installed", httpStatus: 404 });
    const x = setup((f) => (f.toolsInstalled = false));
    await expect(x.manager.start(stream)).rejects.toMatchObject({ code: "ios_tools_missing", httpStatus: 503 });
    const bad = setup();
    await expect(bad.manager.start({ ...stream, packageName: "not a bundle" })).rejects.toMatchObject({ code: "invalid_bundle_id" });
    for (const s of [t, m, n, x, bad]) expect(s.ios.spawns).toHaveLength(0);
  });

  test("never runs two collectors for one iPhone, even for concurrent starts", async () => {
    const { ios, manager } = setup();
    const [a, b] = await Promise.allSettled([manager.start(stream), manager.start(stream)]);
    expect(a.status).toBe("fulfilled");
    expect(b.status === "rejected" && (b.reason as { code: string }).code).toBe("capture_already_running");
    await expect(manager.start(stream)).rejects.toMatchObject({ code: "capture_already_running", httpStatus: 409 });
    expect(ios.spawns).toHaveLength(1);
  });

  test("an unexpected idevicesyslog exit with the phone still attached restarts it and records the gap", async () => {
    const { ios, repo, manager } = setup((f) => (f.syslogPlan = [{ exitAfter: 1000, code: 255 }]));
    const c = await manager.start(stream);
    await waitFor(() => ios.spawns.length === 2 && c.status().state === "running", 8000, "collector restart");
    await waitFor(() => c.status().counts.rawLines === 1001 + MAIN_LINES, 8000, "second connection replayed");
    expect(c.status().restarts).toBe(1);
    expect(c.status().ios?.gaps).toBe(1);
    expect(ios.liveCollectors()).toBe(1);
    expect(diagCodes(repo, c.sessionId)).toEqual(expect.arrayContaining(["collector_exited", "collector_restarted"]));
    // The record open at the cut is closed, not merged with the next connection's lines.
    expect(c.status().counts.events).toBeGreaterThan(47);
  });

  test("unplug and replug: waits for the phone, resumes with a new collector, and records the gap", async () => {
    const { ios, repo, manager } = setup((f) => (f.syslogPlan = [{ exitAfter: 500, code: 0, exitDelayMs: 300 }]));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.rawLines === 501, 8000, "first 500 lines");
    // -x makes idevicesyslog exit on disconnect: unplug before the exit is noticed.
    ios.present = false;
    await waitFor(() => c.status().state === "device_disconnected", 8000, "disconnected");
    expect(ios.spawns).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 120));
    expect(ios.spawns).toHaveLength(1);
    ios.present = true;
    await waitFor(() => c.status().state === "running" && ios.spawns.length === 2, 8000, "reconnected");
    expect(c.status().ios?.gaps).toBe(1);
    expect(c.status().restarts).toBe(0);
    expect(c.status().lastError).toBeNull();
    expect(ios.liveCollectors()).toBe(1);
    expect(diagCodes(repo, c.sessionId)).toEqual(expect.arrayContaining(["device_disconnected", "device_reconnected"]));
    const back = repo.listDiagnostics(c.sessionId).find((d) => d.code === "device_reconnected")!;
    expect(back.message).toMatch(/not in this session/);
  }, 15_000);

  test("stop: the `[disconnected:<udid>]` idevicesyslog prints on SIGTERM is stored as a relay status line, not reported as a disconnect", async () => {
    const { ios, repo, manager } = setup((f) => (f.disconnectOnTerm = true));
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.rawLines === MAIN_LINES, 8000, "all lines");
    await manager.stop(UDID);
    expect(ios.liveCollectors()).toBe(0);
    // The line did arrive (the agent read it during the stop) and is kept as it was.
    const relay = repo.listRaw(c.sessionId, { limit: 10, afterId: 0, status: "relay_status" }).map((r) => r.raw_text);
    expect(relay).toEqual([`[connected:${UDID}]`, `[disconnected:${UDID}]`]);
    const codes = diagCodes(repo, c.sessionId);
    expect(codes).not.toContain("relay_disconnected");
    expect(codes).not.toContain("device_disconnected");
    expect(codes).toContain("ios_capture_stopped");
    expect(codes).not.toContain("collector_exited");
  });

  test("a cable pull: `[disconnected:<udid>]` is still a relay_disconnected warning, and the capture reconnects", async () => {
    const { ios, repo, manager } = setup((f) => {
      f.disconnectOnTerm = true;
      f.syslogPlan = [{ exitAfter: 500, code: 0, exitDelayMs: 300, disconnectLine: true }];
    });
    const c = await manager.start(stream);
    await waitFor(() => c.status().counts.rawLines === 501, 8000, "first 500 lines");
    ios.present = false;
    await waitFor(() => c.status().state === "device_disconnected", 8000, "disconnected");
    const warn = repo.listDiagnostics(c.sessionId).filter((d) => d.code === "relay_disconnected");
    expect(warn).toHaveLength(1);
    expect(warn[0].severity).toBe("warning");
    const line = repo.listRaw(c.sessionId, { limit: 10_000, afterId: 0 }).find((r) => r.id === warn[0].rawRecordIds[0])!;
    expect(line).toMatchObject({ raw_text: `[disconnected:${UDID}]`, parse_status: "relay_status" });
    ios.present = true;
    await waitFor(() => c.status().state === "running" && ios.spawns.length === 2, 8000, "reconnected");
    expect(diagCodes(repo, c.sessionId)).toEqual(expect.arrayContaining(["device_disconnected", "device_reconnected"]));
    // First connection: connected line, 500 lines, disconnected line; then the second connection replays everything.
    await waitFor(() => c.status().counts.rawLines === 502 + MAIN_LINES, 8000, "second connection replayed");
    // Stopping the second collector adds no second warning.
    await manager.stop(UDID);
    expect(diagCodes(repo, c.sessionId).filter((x) => x === "relay_disconnected")).toHaveLength(1);
    expect(repo.listRaw(c.sessionId, { limit: 10, afterId: 0, status: "relay_status" }).map((r) => r.raw_text)).toEqual([
      `[connected:${UDID}]`, `[disconnected:${UDID}]`, `[connected:${UDID}]`, `[disconnected:${UDID}]`,
    ]);
  }, 15_000);

  test("stopAll (agent shutdown) stops the collector and ends the session", async () => {
    const { ios, repo, manager } = setup();
    const c = await manager.start(stream);
    expect(c).toBeInstanceOf(IosCapture);
    const reports = await manager.stopAll("agent_shutdown");
    expect(reports).toHaveLength(1);
    expect(ios.liveCollectors()).toBe(0);
    expect(repo.getSession(c.sessionId)).toMatchObject({ status: "stopped", end_reason: "agent_shutdown" });
  });

  test("Android stays unaffected: an Android start on the same manager still uses adb", async () => {
    const { adb, ios, manager } = setup();
    const a = await manager.start({ serial: "R5CR206FTHB", packageName: "com.chickfila.play", relaunch: false });
    expect(a.platform).toBe("android");
    expect(adb.spawns).toHaveLength(1);
    expect(ios.spawns).toHaveLength(0);
    expect(await manager.platformOf("R5CR206FTHB")).toBe("android");
    expect(await manager.platformOf(UDID)).toBe("ios");
  });
});
