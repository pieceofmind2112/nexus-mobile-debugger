/**
 * Apple device tooling, as fixed command templates run with argument arrays
 * (execFile / spawn, never a host shell):
 *  - libimobiledevice (`idevice_id`, `idevicepair`, `ideviceinfo`, `idevicesyslog`):
 *    USB discovery, trust, device clock, and the log stream. No Xcode needed.
 *  - devicectl (Xcode): Developer Mode, installed apps, pid -> executable, launch.
 *
 * devicectl and DEVELOPER_DIR: when `xcode-select -p` points at the Command
 * Line Tools, `xcrun devicectl` fails ("unable to find utility"). The agent
 * then runs devicectl with DEVELOPER_DIR set to an Xcode install in the
 * child's environment only. It never runs `xcode-select -s`.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { DevicectlAvailability, IosTools } from "@nexus-mobile/event-engine";
import { envValue } from "@nexus-mobile/event-engine/env";

export interface RunResult {
  stdout: string;
  stderr: string;
  /** Exit code; null when the process could not run or was killed (timeout). */
  code: number | null;
}

export type LibimobiledeviceTool = "idevice_id" | "idevicepair" | "ideviceinfo" | "idevicesyslog";

export interface DevicectlResult {
  /** The command as run (after `xcrun`), for display. */
  command: string[];
  code: number | null;
  /** devicectl's JSON output file (`--json-output`), parsed; null if none was written. */
  json: unknown;
  stdout: string;
  stderr: string;
  /** `info.outcome` from the JSON ("success" / "failed"), or null. */
  outcome: string | null;
  /** The error description from the JSON, when it failed. */
  error: string | null;
}

/** Everything the iOS adapter needs from the host. Tests replace it with a fake. */
export interface IosToolbox {
  tools(): Promise<IosTools>;
  run(tool: Exclude<LibimobiledeviceTool, "idevicesyslog">, args: string[], opts?: { timeoutMs?: number }): Promise<RunResult>;
  spawnSyslog(args: string[]): ChildProcessWithoutNullStreams;
  devicectlAvailability(opts?: { refresh?: boolean }): Promise<DevicectlAvailability>;
  /** Runs `xcrun devicectl <args>` with JSON output. Never throws. */
  devicectl(args: string[], opts?: { timeoutMs?: number }): Promise<DevicectlResult>;
}

const TOOL_NAMES: LibimobiledeviceTool[] = ["idevice_id", "idevicepair", "ideviceinfo", "idevicesyslog"];

/** $NEXUS_MOBILE_IDEVICE_DIR (read with envValue), then $PATH, then the Homebrew locations (unless `fallbacks` is false). Re-checked on every call. */
export function locateTool(name: LibimobiledeviceTool, env: NodeJS.ProcessEnv = process.env, fallbacks = true): string | null {
  const dirs = [envValue(env, "IDEVICE_DIR"), ...(env.PATH ?? "").split(delimiter), ...(fallbacks ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])].filter((d): d is string => !!d);
  for (const d of dirs) {
    const p = join(d, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // keep looking
    }
  }
  return null;
}

function exec(file: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: opts.timeoutMs ?? 15_000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", env: opts.env ?? process.env },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null) : 0;
        resolve({ stdout: stdout ?? "", stderr: stderr || (err && code === null ? String(err.message) : ""), code });
      },
    );
  });
}

export const XCODE_DEFAULT_DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";

/** Xcode installs to try as DEVELOPER_DIR, default first. */
function xcodeCandidates(): string[] {
  const out = [XCODE_DEFAULT_DEVELOPER_DIR];
  try {
    for (const n of readdirSync("/Applications").filter((x) => /^Xcode.*\.app$/.test(x)).sort()) {
      const d = join("/Applications", n, "Contents", "Developer");
      if (!out.includes(d)) out.push(d);
    }
  } catch {
    // no /Applications (not macOS)
  }
  return out;
}

export class IosCli implements IosToolbox {
  private readonly env: NodeJS.ProcessEnv;
  private devicectlCache: { at: number; value: DevicectlAvailability } | null = null;

  private readonly fallbacks: boolean;

  /** `fallbacks: false`: look for the libimobiledevice tools only in NEXUS_MOBILE_IDEVICE_DIR and PATH (preflight tests). */
  constructor(env: NodeJS.ProcessEnv = process.env, opts: { fallbacks?: boolean } = {}) {
    this.env = env;
    this.fallbacks = opts.fallbacks ?? true;
  }

  private readonly versions = new Map<string, string | null>();

  async tools(): Promise<IosTools> {
    const [ideviceId, idevicepair, ideviceinfo, idevicesyslog] = TOOL_NAMES.map((n) => locateTool(n, this.env, this.fallbacks));
    let version: string | null = null;
    if (idevicesyslog) {
      if (!this.versions.has(idevicesyslog)) {
        const r = await exec(idevicesyslog, ["--version"], { timeoutMs: 5_000 });
        this.versions.set(idevicesyslog, /idevicesyslog (\S+)/.exec(r.stdout)?.[1] ?? null);
      }
      version = this.versions.get(idevicesyslog) ?? null;
    }
    return { idevicesyslog, ideviceId, idevicepair, ideviceinfo, version };
  }

  async run(tool: Exclude<LibimobiledeviceTool, "idevicesyslog">, args: string[], opts: { timeoutMs?: number } = {}): Promise<RunResult> {
    const path = locateTool(tool, this.env, this.fallbacks);
    if (!path) return { stdout: "", stderr: `${tool} not found`, code: null };
    return exec(path, args, { timeoutMs: opts.timeoutMs });
  }

  spawnSyslog(args: string[]): ChildProcessWithoutNullStreams {
    const path = locateTool("idevicesyslog", this.env, this.fallbacks);
    if (!path) throw new Error("idevicesyslog not found");
    return spawn(path, args, { stdio: ["pipe", "pipe", "pipe"] });
  }

  async devicectlAvailability(opts: { refresh?: boolean } = {}): Promise<DevicectlAvailability> {
    if (!opts.refresh && this.devicectlCache && Date.now() - this.devicectlCache.at < 60_000) return this.devicectlCache.value;
    const value = await this.resolveDevicectl();
    this.devicectlCache = { at: Date.now(), value };
    return value;
  }

  private async tryDevicectl(developerDir: string | null): Promise<string | null> {
    const env = developerDir ? { ...this.env, DEVELOPER_DIR: developerDir } : this.env;
    const r = await exec("/usr/bin/xcrun", ["devicectl", "--version"], { timeoutMs: 15_000, env });
    const v = r.stdout.trim().split(/\r?\n/)[0];
    return r.code === 0 && /^\d[\w.]*$/.test(v) ? v : null;
  }

  private async resolveDevicectl(): Promise<DevicectlAvailability> {
    const sel = await exec("/usr/bin/xcode-select", ["-p"], { timeoutMs: 5_000 });
    const xcodeSelectPath = sel.code === 0 ? sel.stdout.trim() || null : null;
    const explicit = envValue(this.env, "DEVELOPER_DIR") || this.env.DEVELOPER_DIR;
    if (explicit) {
      const v = await this.tryDevicectl(explicit);
      return v
        ? { available: true, developerDir: explicit, how: "env", xcodeSelectPath, version: v, explanation: `devicectl ${v} runs with DEVELOPER_DIR=${explicit} (set in the agent's environment).` }
        : { available: false, developerDir: explicit, how: "none", xcodeSelectPath, version: null, explanation: `devicectl did not run with DEVELOPER_DIR=${explicit}. Check that it points at Xcode's Contents/Developer folder.` };
    }
    const plain = await this.tryDevicectl(null);
    if (plain) return { available: true, developerDir: null, how: "xcode_select", xcodeSelectPath, version: plain, explanation: `devicectl ${plain} from the active developer directory (${xcodeSelectPath ?? "xcode-select"}).` };
    for (const dir of xcodeCandidates()) {
      const v = await this.tryDevicectl(dir);
      if (v) {
        return {
          available: true, developerDir: dir, how: "fallback", xcodeSelectPath, version: v,
          explanation:
            `xcode-select points at ${xcodeSelectPath ?? "(unknown)"}${xcodeSelectPath?.includes("CommandLineTools") ? " (the Command Line Tools, which have no devicectl)" : ""}. ` +
            `The agent runs devicectl ${v} with DEVELOPER_DIR=${dir} for its own commands only. It does not change xcode-select.`,
        };
      }
    }
    return {
      available: false, developerDir: null, how: "none", xcodeSelectPath, version: null,
      explanation:
        "devicectl was not found (it ships with Xcode 15 or later). Without it the agent cannot read Developer Mode, check that the app is installed, " +
        "resolve which app a log record came from (events are marked ambiguous), or relaunch the app with debug mode. Install Xcode, or set NEXUS_MOBILE_DEVELOPER_DIR to its Contents/Developer folder.",
    };
  }

  async devicectl(args: string[], opts: { timeoutMs?: number } = {}): Promise<DevicectlResult> {
    const avail = await this.devicectlAvailability();
    const command = ["devicectl", ...args];
    if (!avail.available) return { command, code: null, json: null, stdout: "", stderr: avail.explanation, outcome: null, error: avail.explanation };
    const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-devicectl-"));
    const out = join(dir, "out.json");
    try {
      const env = avail.developerDir ? { ...this.env, DEVELOPER_DIR: avail.developerDir } : this.env;
      const timeoutS = Math.ceil((opts.timeoutMs ?? 30_000) / 1000);
      // Global options go before the subcommand, so nothing lands after a `--` separator.
      const r = await exec("/usr/bin/xcrun", ["devicectl", "--json-output", out, "--quiet", "--timeout", String(timeoutS), ...args], {
        timeoutMs: (opts.timeoutMs ?? 30_000) + 10_000, env,
      });
      let json: unknown = null;
      try {
        json = JSON.parse(readFileSync(out, "utf8"));
      } catch {
        json = null;
      }
      return { command, code: r.code, json, stdout: r.stdout, stderr: r.stderr, ...devicectlOutcome(json) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** `info.outcome` and the error description of a devicectl JSON output file (jsonVersion 2, devicectl 397.28). */
export function devicectlOutcome(json: unknown): { outcome: string | null; error: string | null } {
  const j = json as { info?: { outcome?: unknown }; error?: { userInfo?: { NSLocalizedDescription?: { string?: unknown } }; code?: unknown; domain?: unknown } } | null;
  const outcome = typeof j?.info?.outcome === "string" ? j.info.outcome : null;
  const desc = j?.error?.userInfo?.NSLocalizedDescription?.string;
  const error = j?.error ? `${typeof desc === "string" ? desc : "devicectl failed"}${j.error.domain ? ` (${String(j.error.domain)} ${String(j.error.code)})` : ""}` : null;
  return { outcome, error };
}

// ---------------------------------------------------------------------------
// Fixed command templates. Every UDID, devicectl id and bundle id is validated
// before it gets here; each is one argv element.
// ---------------------------------------------------------------------------

const UDID = /^[0-9A-Fa-f-]{20,64}$/;
const DEVICECTL_ID = /^[0-9A-Fa-f-]{20,64}$/;
const BUNDLE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const check = (re: RegExp, v: string, what: string) => {
  if (!re.test(v)) throw new Error(`refusing unexpected ${what} ${JSON.stringify(v)}`);
  return v;
};

export const IOS_LAUNCH_ARGUMENTS = ["-FIRDebugEnabled", "-FIRDebugDisabled"] as const;
export type IosLaunchArgument = (typeof IOS_LAUNCH_ARGUMENTS)[number];

export const iosCmd = {
  listUdids: () => ["-l"],
  validatePairing: (udid: string) => ["-u", check(UDID, udid, "UDID"), "validate"],
  deviceInfoKey: (udid: string, key: "ProductType" | "ProductVersion" | "TimeIntervalSince1970" | "TimeZoneOffsetFromUTC" | "TimeZone") => [
    "-u", check(UDID, udid, "UDID"), "-k", key,
  ],
  /**
   * The collector (spike doc §3.3). `-m FirebaseAnalytics` keeps whole
   * multi-line records; `-p <process>` printed nothing and is never used.
   * `-x` makes it exit when the device disconnects, so the agent (not
   * idevicesyslog) owns reconnection and records the gap.
   */
  syslog: (udid: string) => ["-u", check(UDID, udid, "UDID"), "--no-colors", "-m", "FirebaseAnalytics", "-x"],
  listDevices: () => ["list", "devices"],
  apps: (id: string) => ["device", "info", "apps", "--device", check(DEVICECTL_ID, id, "devicectl id"), "--include-all-apps"],
  processes: (id: string) => ["device", "info", "processes", "--device", check(DEVICECTL_ID, id, "devicectl id")],
  /** The `--` is required: without it devicectl parses -FIR… as its own options (spike doc §3.3 Q2). */
  launch: (id: string, bundleId: string, arg: IosLaunchArgument) => {
    if (!IOS_LAUNCH_ARGUMENTS.includes(arg)) throw new Error(`refusing launch argument ${JSON.stringify(arg)}`);
    return ["device", "process", "launch", "--terminate-existing", "--device", check(DEVICECTL_ID, id, "devicectl id"), check(BUNDLE, bundleId, "bundle id"), "--", arg];
  },
};

/** Display form of a devicectl command, with DEVELOPER_DIR when the agent sets it. */
export function devicectlDisplay(args: string[], avail: DevicectlAvailability): string {
  return `${avail.developerDir ? `DEVELOPER_DIR=${avail.developerDir} ` : ""}xcrun devicectl ${args.join(" ")}`;
}
