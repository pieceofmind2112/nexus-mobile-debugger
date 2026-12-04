/** Milestone 7: Devices is no longer a page; its route opens the Live debugger with the Change device drawer. */
import { describe, expect, test } from "vitest";
import { restartBannerText } from "../src/app/restart.ts";
import { deviceDrawerOpen, href, navSection, parseRoute } from "../src/app/route.ts";

describe("the devices route", () => {
  test("opens Live with the device drawer open; Live alone has it closed", () => {
    const r = parseRoute(href.devices());
    expect(r).toEqual({ page: "devices" });
    expect(deviceDrawerOpen(r)).toBe(true);
    expect(navSection(r)).toBe("live");
    expect(deviceDrawerOpen(parseRoute(href.live()))).toBe(false);
    expect(deviceDrawerOpen(parseRoute(""))).toBe(false);
    expect(deviceDrawerOpen(parseRoute("#/sessions"))).toBe(false);
  });

  test("the nav has four sections and none is Devices", () => {
    const sections = new Set(["#/devices", "#/live", "#/sessions", "#/sessions/ses_a", "#/events/evt_a", "#/rules", "#/settings", "#/nope"].map((h) => navSection(parseRoute(h))));
    expect([...sections].sort()).toEqual(["live", "rules", "sessions", "settings"]);
  });
});

describe("the restart banner after a kill while paused", () => {
  const rec = { sessionId: "ses_p", deviceId: "R5CR206FTHB", platform: "android" as const, previousStatus: "paused" as const, endedAt: "2026-12-04T00:46:22.671Z", endReason: "agent_exited_without_stopping" };
  test("says a paused capture ends where its pause began", () => {
    const t = restartBannerText({ previousStartedAt: "2026-12-04T00:41:37.480Z", startedAt: "2026-12-04T00:46:53.150Z", tokenChanged: true, recoveredSessions: [rec] });
    expect(t.details[0]).toMatch(/last stored line \(a paused one where its pause began\)/);
    const running = restartBannerText({ previousStartedAt: null, startedAt: "2026-12-04T00:46:53.150Z", tokenChanged: false, recoveredSessions: [{ ...rec, previousStatus: "running" as const }] });
    expect(running.details[0]).not.toMatch(/paused/);
  });
});
