/**
 * In-memory stand-in for libimobiledevice + devicectl. idevicesyslog is
 * replaced by fake-syslog.mjs replaying a real redacted fixture. The devicectl
 * JSON follows the shapes read from the real iPhone 16 Pro (devicectl 397.28,
 * jsonVersion 2), trimmed to the fields the agent reads. The launch result's
 * nesting was not captured in the spike, so it is an assumption here (the
 * reader searches by key for that reason).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DevicectlAvailability, IosTools } from "@nexus-mobile/event-engine";
import type { DevicectlResult, IosToolbox, LibimobiledeviceTool, RunResult } from "../../src/adapters/ios/tools.ts";

export const UDID = "00008140-000A11B22C33D44E";
export const DEVICECTL_ID = "D407ED50-0000-4000-8000-00000000A001";
export const TF_BUNDLE = "com.tactic.cfaplaypilot";
export const STORE_BUNDLE = "com.cfahome.play";
const fixture = (n: string) => fileURLToPath(new URL(`../../../../fixtures/ios/${n}`, import.meta.url));
/** pid 1005: debug logging on, 47 events, 1 rejected event. */
export const IOS_FIXTURE = fixture("cfa-play-testflight-build423_idevicesyslog-m-FirebaseAnalytics.log");
/** pid 986 (debug off, no events) then pid 992 (debug on, 4 events, 2 rejected). */
export const IOS_FIXTURE_DEBUG_OFF = fixture("cfa-play-testflight-build423_debug-disabled-then-plain-launch.log");
const FAKE_SYSLOG = fileURLToPath(new URL("./fake-syslog.mjs", import.meta.url));

const TF_URL = "file:///private/var/containers/Bundle/Application/0A0A0A0A-0000-4000-8000-000000000001/CFAPlay.app/";
const STORE_URL = "file:///private/var/containers/Bundle/Application/0B0B0B0B-0000-4000-8000-000000000002/CFAPlay.app/";
export const TF_EXE = `${TF_URL}CFAPlay`;
export const STORE_EXE = `${STORE_URL}CFAPlay`;
/** Dec 3 2026 12:22:00 at UTC-6, shortly before the fixture's first line. */
export const DEVICE_EPOCH_S = Date.parse("2026-12-03T12:22:00-06:00") / 1000;

/**
 * exitDelayMs: wait after the last line before exiting (to unplug the fake phone first).
 * disconnectLine: print `[disconnected:<udid>]` just before that exit, as on a cable pull.
 */
type SyslogPlan = { fixture?: string; exitAfter: number; code: number; exitDelayMs?: number; disconnectLine?: boolean };

export class FakeIos implements IosToolbox {
  toolsInstalled = true;
  present = true;
  trusted = true;
  devicectlAvailable = true;
  developerMode: "enabled" | "disabled" = "enabled";
  installed = [TF_BUNDLE, STORE_BUNDLE];
  /** pid -> executable URL, as `devicectl device info processes` reports it. */
  processes = new Map<number, string>([[1005, TF_EXE], [986, TF_EXE], [992, TF_EXE]]);
  /** `device info processes` fails this many times first. */
  processFailures = 0;
  /** When set, `device info processes` waits for this promise. */
  processGate: Promise<void> | null = null;
  launchPid = 1005;
  launchFails = false;
  /** Default fixture for every spawn without a plan. */
  fixture = IOS_FIXTURE;
  syslogPlan: SyslogPlan[] = [];
  /** Milestone 7 tests: idevicesyslog echoes what the test writes to its stdin. */
  echoStdin = false;
  /** idevicesyslog prints `[disconnected:<udid>]` when it gets SIGTERM, as the real one does. */
  disconnectOnTerm = false;
  calls: Array<{ tool: string; args: string[] }> = [];
  spawns: Array<{ args: string[]; child: ChildProcessWithoutNullStreams }> = [];

  async tools(): Promise<IosTools> {
    const p = (n: string) => (this.toolsInstalled ? `/fake/${n}` : null);
    return { idevicesyslog: p("idevicesyslog"), ideviceId: p("idevice_id"), idevicepair: p("idevicepair"), ideviceinfo: p("ideviceinfo"), version: this.toolsInstalled ? "1.4.0" : null };
  }

  async run(tool: Exclude<LibimobiledeviceTool, "idevicesyslog">, args: string[]): Promise<RunResult> {
    this.calls.push({ tool, args });
    if (!this.toolsInstalled) return { stdout: "", stderr: `${tool} not found`, code: null };
    const ok = (stdout: string): RunResult => ({ stdout, stderr: "", code: 0 });
    if (tool === "idevice_id") return ok(this.present ? `${UDID}\n` : "");
    if (!this.present) return { stdout: "", stderr: `ERROR: Device ${args[1]} not found!\n`, code: 1 };
    if (tool === "idevicepair") {
      return this.trusted
        ? ok(`SUCCESS: Validated pairing with device ${UDID}\n`)
        : { stdout: `ERROR: Could not validate with device ${UDID} because a passcode is set. Please enter the passcode on the device and retry.\n`, stderr: "", code: 255 };
    }
    const key = args[args.indexOf("-k") + 1];
    const values: Record<string, string> = {
      ProductType: "iPhone17,1", ProductVersion: "27.2.1", TimeIntervalSince1970: `${DEVICE_EPOCH_S}.250000`, TimeZoneOffsetFromUTC: "-21600.000000",
    };
    return key in values ? ok(`${values[key]}\n`) : { stdout: "", stderr: "", code: 1 };
  }

  spawnSyslog(args: string[]): ChildProcessWithoutNullStreams {
    this.calls.push({ tool: "idevicesyslog", args });
    const plan = this.syslogPlan.shift() ?? { exitAfter: -1, code: 0 };
    const child = spawn(process.execPath, [FAKE_SYSLOG, plan.fixture ?? this.fixture, String(plan.exitAfter), String(plan.code), String(plan.exitDelayMs ?? 0), args[args.indexOf("-u") + 1], plan.disconnectLine ? "1" : "0"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, FAKE_ECHO_STDIN: this.echoStdin ? "1" : "0", FAKE_DISCONNECT_ON_TERM: this.disconnectOnTerm ? "1" : "0" },
    });
    this.spawns.push({ args, child });
    return child;
  }

  liveCollectors() {
    return this.spawns.filter((s) => s.child.exitCode === null && s.child.signalCode === null).length;
  }

  async devicectlAvailability(): Promise<DevicectlAvailability> {
    return this.devicectlAvailable
      ? { available: true, developerDir: "/Applications/Xcode.app/Contents/Developer", how: "fallback", xcodeSelectPath: "/Library/Developer/CommandLineTools", version: "397.28", explanation: "fake devicectl" }
      : { available: false, developerDir: null, how: "none", xcodeSelectPath: "/Library/Developer/CommandLineTools", version: null, explanation: "devicectl was not found (fake)." };
  }

  async devicectl(args: string[]): Promise<DevicectlResult> {
    this.calls.push({ tool: "devicectl", args });
    const res = (json: unknown, code = 0): DevicectlResult => ({
      command: ["devicectl", ...args], code, json, stdout: "", stderr: "",
      outcome: (json as { info?: { outcome?: string } }).info?.outcome ?? null, error: code === 0 ? null : "fake failure",
    });
    const success = (result: unknown) => res({ info: { outcome: "success", jsonVersion: 2 }, result });
    if (!this.devicectlAvailable) return { command: ["devicectl", ...args], code: null, json: null, stdout: "", stderr: "unavailable", outcome: null, error: "unavailable" };
    if (args[0] === "list") {
      return success({
        devices: this.present
          ? [{
              identifier: DEVICECTL_ID,
              hardwareProperties: { udid: UDID, marketingName: "iPhone 16 Pro", productType: "iPhone17,1" },
              connectionProperties: { pairingState: "paired", transportType: "wired" },
              deviceProperties: { developerModeStatus: this.developerMode, osVersionNumber: "27.2.1" },
            }]
          : [],
      });
    }
    const sub = args.slice(0, 3).join(" ");
    if (sub === "device info apps") {
      const all = [
        { bundleIdentifier: TF_BUNDLE, name: "CFA Play", version: "2026.6.1", bundleVersion: "423", url: TF_URL, builtByDeveloper: true },
        { bundleIdentifier: STORE_BUNDLE, name: "CFA Play", version: "2026.6.1", bundleVersion: "422", url: STORE_URL, builtByDeveloper: false },
      ];
      return success({ apps: all.filter((a) => this.installed.includes(a.bundleIdentifier)) });
    }
    if (sub === "device info processes") {
      if (this.processGate) await this.processGate;
      if (this.processFailures > 0) {
        this.processFailures--;
        return res({ info: { outcome: "failed" }, error: { domain: "com.apple.dt.CoreDeviceError", code: 4 } }, 1);
      }
      return success({ runningProcesses: [...this.processes].map(([processIdentifier, executable]) => ({ processIdentifier, executable })) });
    }
    if (sub === "device process launch") {
      if (this.launchFails) return res({ info: { outcome: "failed" }, error: { domain: "com.apple.dt.CoreDeviceError", code: 10002 } }, 1);
      return success({ process: { processIdentifier: this.launchPid, executable: TF_EXE } });
    }
    throw new Error(`unexpected devicectl call ${args.join(" ")}`);
  }

  devicectlCalls(sub: string) {
    return this.calls.filter((c) => c.tool === "devicectl" && c.args.slice(0, sub.split(" ").length).join(" ") === sub);
  }
}
