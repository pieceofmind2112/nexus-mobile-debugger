/**
 * In-memory stand-in for adb. Command outputs below are copied from the real
 * Galaxy S21 (R5CR206FTHB) during this milestone; logcat is replaced by
 * fake-logcat.mjs replaying the real fixture.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Adb, AdbResult } from "../../src/adb/adb.ts";

export const SERIAL = "R5CR206FTHB";
export const PKG = "com.chickfila.play";
export const FIXTURE = fileURLToPath(new URL("../../../../fixtures/android/cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log", import.meta.url));
const FAKE_LOGCAT = fileURLToPath(new URL("./fake-logcat.mjs", import.meta.url));
/** 1 s before the fixture's first line (2026-12-03 11:15:39.992 -0600). */
export const DEVICE_EPOCH_MS = Date.parse("2026-12-03T11:15:38.992-06:00");

export class FakeAdb implements Adb {
  readonly path = "/fake/adb";
  props: Record<string, string> = { "log.tag.FA": "", "log.tag.FA-SVC": "", "debug.firebase.analytics.app": "" };
  deviceState: string | null = "device";
  calls: string[][] = [];
  spawns: Array<{ args: string[]; child: ChildProcessWithoutNullStreams }> = [];
  /** Per spawn: exit after this many lines (-1 = stay alive). */
  logcatPlan: Array<{ exitAfter: number; code: number }> = [];
  /** The log file fake-logcat replays (tests may point it at a modified copy). */
  fixture = FIXTURE;
  /** Device clock `date +%s.%N` reports. */
  deviceEpochMs = DEVICE_EPOCH_MS;
  /** Milestone 7 tests: logcat echoes what the test writes to its stdin instead of replaying the fixture. */
  echoStdin = false;
  /** Milestone 15 tests: setprop fails and changes nothing (e.g. a shell that may not set the property). */
  setpropFails = false;

  async run(args: string[]): Promise<AdbResult> {
    this.calls.push(args);
    const ok = (stdout: string): AdbResult => ({ stdout, stderr: "", code: 0 });
    if (args[0] === "version") return ok("Android Debug Bridge version 1.0.41\nVersion 37.0.3-16887417\n");
    if (args[0] === "devices") {
      const line = this.deviceState ? `${SERIAL}            ${this.deviceState} usb:34603008X product:o1quew model:SM_G991U1 device:o1q transport_id:1\n` : "";
      return ok(`List of devices attached\n${line}\n`);
    }
    if (args[0] !== "-s" || args[2] !== "shell") throw new Error(`unexpected adb call ${args.join(" ")}`);
    if (this.deviceState !== "device") return { stdout: "", stderr: `adb: device '${SERIAL}' not found\n`, code: 1 };
    const sh = args.slice(3);
    switch (sh[0]) {
      case "getprop":
        if (sh[1] === "ro.product.model") return ok("SM-G991U1\n");
        if (sh[1] === "ro.build.version.release") return ok("15\n");
        return ok(`${this.props[sh[1]] ?? ""}\n`);
      case "setprop":
        if (this.setpropFails) return { stdout: "", stderr: "Failed to set property\n", code: 1 };
        // The device shell turns the literal '""' into an empty string.
        this.props[sh[1]] = sh[2] === '""' ? "" : sh[2];
        return ok("");
      case "pm":
        return sh.at(-1) === PKG ? ok("package:/data/app/~~x==/com.chickfila.play-y==/base.apk\n") : { stdout: "", stderr: "", code: 1 };
      case "dumpsys":
        return ok("    versionCode=422 minSdk=32 targetSdk=36\n    versionName=2026.6.1\n");
      case "cmd":
        return ok("priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false\ncom.chickfila.play/com.unity3d.player.UnityPlayerActivity\n");
      case "am":
        return ok(sh[1] === "start" ? "Starting: Intent { cmp=com.chickfila.play/com.unity3d.player.UnityPlayerActivity }\n" : "");
      case "date":
        return ok(`${Math.floor(this.deviceEpochMs / 1000)}.${String(this.deviceEpochMs % 1000).padStart(3, "0")}000000\n`);
    }
    throw new Error(`unexpected shell call ${sh.join(" ")}`);
  }

  spawn(args: string[]): ChildProcessWithoutNullStreams {
    const t = args[args.indexOf("-T") + 1];
    const [s, ms] = t.split(".");
    const from = Number(s) * 1000 + Number(ms);
    const plan = this.logcatPlan.shift() ?? { exitAfter: -1, code: 0 };
    const child = spawn(process.execPath, [FAKE_LOGCAT, this.fixture, String(from), String(plan.exitAfter), String(plan.code)], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, FAKE_ECHO_STDIN: this.echoStdin ? "1" : "0" },
    });
    this.spawns.push({ args, child });
    return child;
  }

  setpropCalls() {
    return this.calls.filter((c) => c[3] === "setprop").map((c) => c.slice(4).join(" "));
  }
}

export async function waitFor(cond: () => boolean, timeoutMs = 8_000, what = "condition") {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
