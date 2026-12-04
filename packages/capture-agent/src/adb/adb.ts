/**
 * Thin adb wrapper. Every command is a fixed template run with an argument
 * array (execFile / spawn, never a host shell).
 *
 * Note: `adb shell a b c` joins its arguments with spaces and the DEVICE's
 * shell interprets them. So every value we pass after `shell` is either a
 * fixed literal or validated by AndroidPackageSchema (package names), and the
 * device time is passed as plain digits.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { AndroidPackageSchema } from "@nexus-mobile/event-engine";
import { envValue } from "@nexus-mobile/event-engine/env";

export interface AdbResult {
  stdout: string;
  stderr: string;
  /** Exit code; null when the process was killed (e.g. timeout). */
  code: number | null;
}

export interface Adb {
  readonly path: string;
  run(args: string[], opts?: { timeoutMs?: number }): Promise<AdbResult>;
  spawn(args: string[]): ChildProcessWithoutNullStreams;
}

export class AdbNotFoundError extends Error {
  readonly code = "adb_missing";
}

/**
 * Finds adb: $NEXUS_MOBILE_ADB (read with envValue), then $PATH, then the usual install locations
 * (`fallbacks: false` skips those; the preflight tests use it).
 */
export function locateAdb(env: NodeJS.ProcessEnv = process.env, fallbacks = true): string | null {
  const candidates = [
    envValue(env, "ADB"),
    ...(env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "adb")),
    ...(fallbacks
      ? ["/opt/homebrew/bin/adb", "/usr/local/bin/adb", env.ANDROID_HOME && join(env.ANDROID_HOME, "platform-tools", "adb"), join(homedir(), "Library", "Android", "sdk", "platform-tools", "adb")]
      : []),
  ].filter((p): p is string => !!p);
  for (const p of candidates) {
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // keep looking
    }
  }
  return null;
}

export class AdbCli implements Adb {
  readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  run(args: string[], opts: { timeoutMs?: number } = {}): Promise<AdbResult> {
    return new Promise((resolve) => {
      execFile(
        this.path,
        args,
        { timeout: opts.timeoutMs ?? 15_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null) : 0;
          resolve({ stdout, stderr: stderr || (err && code === null ? String(err.message) : ""), code });
        },
      );
    });
  }

  spawn(args: string[]): ChildProcessWithoutNullStreams {
    return spawn(this.path, args, { stdio: ["pipe", "pipe", "pipe"] });
  }
}

// ---------------------------------------------------------------------------
// Fixed command templates
// ---------------------------------------------------------------------------

export const FA_TAGS = ["log.tag.FA", "log.tag.FA-SVC"] as const;
export const DEBUG_PROP = "debug.firebase.analytics.app";
/** Android user the target app is launched and filtered as (personal profile). */
export const TARGET_USER = 0;

const pkg = (p: string) => AndroidPackageSchema.parse(p);

export const cmd = {
  devices: () => ["devices", "-l"],
  version: () => ["version"],
  getprop: (serial: string, prop: string) => ["-s", serial, "shell", "getprop", prop],
  setVerbose: (serial: string, tag: (typeof FA_TAGS)[number]) => ["-s", serial, "shell", "setprop", tag, "VERBOSE"],
  /** Restores a log tag to empty: `setprop log.tag.FA '""'` as run from a host shell. */
  clearTag: (serial: string, tag: (typeof FA_TAGS)[number]) => ["-s", serial, "shell", "setprop", tag, '""'],
  enableDebug: (serial: string, p: string) => ["-s", serial, "shell", "setprop", DEBUG_PROP, pkg(p)],
  disableDebug: (serial: string) => ["-s", serial, "shell", "setprop", DEBUG_PROP, ".none."],
  /** `--user 0`: without it, pm throws a SecurityException on devices with a work profile. */
  pmPath: (serial: string, p: string) => ["-s", serial, "shell", "pm", "path", "--user", String(TARGET_USER), pkg(p)],
  dumpsysPackage: (serial: string, p: string) => ["-s", serial, "shell", "dumpsys", "package", pkg(p)],
  resolveLauncher: (serial: string, p: string) => [
    "-s", serial, "shell", "cmd", "package", "resolve-activity", "--brief", "--user", String(TARGET_USER),
    "-c", "android.intent.category.LAUNCHER", pkg(p),
  ],
  forceStop: (serial: string, p: string) => ["-s", serial, "shell", "am", "force-stop", "--user", String(TARGET_USER), pkg(p)],
  startActivity: (serial: string, component: string) => {
    if (!/^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(component)) throw new Error(`refusing unexpected component ${JSON.stringify(component)}`);
    return ["-s", serial, "shell", "am", "start", "--user", String(TARGET_USER), "-n", component];
  },
  deviceEpoch: (serial: string) => ["-s", serial, "shell", "date", "+%s.%N"],
  /**
   * The collector. `-T` (start time, or the last line seen when resuming) is
   * added to the documented command so logcat neither replays its whole ring
   * buffer into a new session nor repeats lines after a restart.
   */
  logcat: (serial: string, fromEpochMs: number) => [
    "-s", serial, "logcat", "-v", "threadtime,year,zone,uid", "-T", formatLogcatEpoch(fromEpochMs), "-s", "FA:V", "FA-SVC:V",
  ],
};

/** 1796320138587 -> "1796320138.587" (logcat -T's `sssss.mmm` form). */
export function formatLogcatEpoch(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${s}.${String(ms - s * 1000).padStart(3, "0")}`;
}

/** "1796320138.587015256" (date +%s.%N) -> 1796320138587 */
export function parseDeviceEpoch(stdout: string): number | null {
  const m = /^(\d+)\.(\d{3})/.exec(stdout.trim());
  return m ? Number(m[1]) * 1000 + Number(m[2]) : null;
}
