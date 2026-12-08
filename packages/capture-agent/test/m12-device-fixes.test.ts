/**
 * Found in the Milestone 12 device checks (2026-12-08): an iPhone start refused
 * with `app_not_installed` had already been listed in a published capture status
 * (its devicectl app listing takes seconds). The agent dropped it without
 * publishing again, so the Live page kept a capture that never ran.
 */
import { afterEach, describe, expect, test } from "vitest";
import type { AgentNotification, CaptureStatus } from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { FakeAdb, SERIAL } from "./helpers/fake-adb.ts";
import { FakeIos, TF_BUNDLE, UDID } from "./helpers/fake-ios.ts";

const FAST = { reconnectPollMs: 30, restartBaseDelayMs: 20, killGraceMs: 500, maxRestarts: 3, restartWindowMs: 60_000 };

let cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

function setup() {
  const ios = new FakeIos();
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const notes: AgentNotification[] = [];
  const manager = new CaptureManager({
    makeAdb: () => adb, findAdb: () => adb.path, repo, timing: FAST, ios, resolverTiming: { retryMs: 20, maxAttempts: 3 }, notify: (n) => notes.push(n),
  });
  cleanup.push(() => manager.stopAll("test_cleanup"));
  const lastStatus = () => (notes.filter((n) => n.type === "capture.status").at(-1)?.payload ?? null) as CaptureStatus | null;
  return { ios, adb, repo, manager, notes, lastStatus };
}

describe("a start that fails after it was listed", () => {
  test("iOS app_not_installed: the last published status no longer lists the capture", async () => {
    const t = setup();
    t.ios.installed = ["com.cfahome.play"];
    const p = t.manager.start({ platform: "ios", serial: UDID, packageName: TF_BUNDLE, mode: "stream" });
    // Something else publishes while the start is still checking the iPhone (on the device: a cleanup tick, another capture).
    t.manager.publishStatus();
    expect(t.lastStatus()?.captures.map((c) => [c.deviceId, c.state])).toEqual([[UDID, "starting"]]);
    await expect(p).rejects.toMatchObject({ code: "app_not_installed" });
    expect(t.lastStatus()?.captures).toEqual([]);
    expect(t.manager.status().captures).toEqual([]);
    expect(t.repo.listSessions()).toHaveLength(0);
  });

  test("Android package_not_installed: the same", async () => {
    const t = setup();
    const p = t.manager.start({ serial: SERIAL, packageName: "com.example.absent", relaunch: false });
    t.manager.publishStatus();
    await expect(p).rejects.toMatchObject({ code: "package_not_installed" });
    expect(t.lastStatus()?.captures).toEqual([]);
  });
});
