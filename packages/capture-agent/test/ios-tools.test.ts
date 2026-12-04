/**
 * IosCli against stand-in executables in a temp folder (NEXUS_MOBILE_IDEVICE_DIR):
 * each tool is found under its own name, and the idevicesyslog version is read
 * from `idevicesyslog --version` ("idevicesyslog 1.4.0", as libimobiledevice
 * 1.4.0 prints it). devicectl is not run here.
 */
import { afterAll, describe, expect, test } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IosCli, iosCmd } from "../src/adapters/ios/tools.ts";
import { DEVICECTL_ID, UDID } from "./helpers/fake-ios.ts";

const dir = mkdtempSync(join(tmpdir(), "nexus-mobile-idevice-"));
for (const name of ["idevice_id", "idevicepair", "ideviceinfo", "idevicesyslog"]) {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\necho "${name} 1.4.0"\n`);
  chmodSync(p, 0o755);
}
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const env = { NEXUS_MOBILE_IDEVICE_DIR: dir, PATH: "" };

describe("IosCli tool lookup", () => {
  test("each tool path is the tool of that name, and the syslog version is read", async () => {
    const t = await new IosCli(env).tools();
    expect(t).toEqual({
      idevicesyslog: join(dir, "idevicesyslog"), ideviceId: join(dir, "idevice_id"), idevicepair: join(dir, "idevicepair"), ideviceinfo: join(dir, "ideviceinfo"), version: "1.4.0",
    });
  });

  test("run executes the named tool with an argument array", async () => {
    const r = await new IosCli(env).run("idevicepair", iosCmd.validatePairing(UDID));
    expect(r).toEqual({ stdout: "idevicepair 1.4.0\n", stderr: "", code: 0 });
  });

  test("command templates refuse anything that is not a UDID / bundle id / known launch argument", () => {
    expect(() => iosCmd.syslog("-p CFAPlay")).toThrow(/refusing unexpected UDID/);
    expect(() => iosCmd.launch(DEVICECTL_ID, "com.tactic.cfaplaypilot", "-FIRAnalyticsVerboseLoggingEnabled" as never)).toThrow(/refusing launch argument/);
    expect(() => iosCmd.launch(DEVICECTL_ID, "com.x; rm", "-FIRDebugEnabled")).toThrow(/refusing unexpected bundle id/);
    expect(iosCmd.launch(DEVICECTL_ID, "com.tactic.cfaplaypilot", "-FIRDebugEnabled").slice(-2)).toEqual(["--", "-FIRDebugEnabled"]);
  });
});
