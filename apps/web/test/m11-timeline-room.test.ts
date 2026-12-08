/**
 * Milestone 11: room for the Session Timeline at short window heights. The
 * one-line session summary (`sessions/summary.ts`), the diagnostics heading
 * that always shows the count, and the remembered "Details" choice
 * (`lib/layout-prefs.ts`, under the same key as the panel widths).
 *
 * The session values mirror the redacted Galaxy S21 session (M10 pause run):
 * same model, OS, app version and counts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SessionDetail, SessionDiagnostic } from "@nexus-mobile/event-engine/protocol";
import { loadWidth, saveWidth } from "../src/components/SplitView.tsx";
import { loadLayoutFlag, saveLayoutFlag } from "../src/lib/layout-prefs.ts";
import { LAYOUT_KEY } from "../src/lib/storage-keys.ts";
import { diagnosticsCount, osText, shortLocal, summaryParts } from "../src/features/sessions/summary.ts";

const session: SessionDetail = {
  id: "ses_e1168b40-a2ea-499c-96f7-4e6135170aee",
  device_id: "R5CR206FTHB",
  platform: "android",
  app_identifier: "com.chickfila.play",
  app_version: "2026.6.1",
  app_version_code: "422",
  started_at: "2026-12-04T02:28:35.000Z",
  ended_at: "2026-12-04T02:29:55.000Z",
  status: "stopped",
  end_reason: "user_requested",
  parser_version: "1.0.0",
  collector_command: ["adb", "-s", "R5CR206FTHB", "logcat"],
  device_model: "SM-G991U1",
  device_os_version: "Android 15",
  event_count: 1040,
  rejected_count: 40,
  raw_count: 23241,
  diagnostic_count: 5,
  imported_at: null,
  pauses: [{ startedAt: "2026-12-04T02:29:25.000Z", endedAt: "2026-12-04T02:29:40.000Z", endReason: "resumed" }],
  rawRecordStatus: {},
  eventCount: 1040,
};
const part = (label: string, s = session) => summaryParts(s).find((p) => p.label === label);

describe("one-line session summary", () => {
  test("device · app version · start · captured time · events · pauses, in that order", () => {
    expect(summaryParts(session).map((p) => p.label)).toEqual(["Device", "App version", "Capture start", "Captured time", "Events", "Pauses"]);
    expect(part("Device")).toMatchObject({ text: "SM-G991U1 · Android 15", title: "R5CR206FTHB" });
    expect(part("App version")?.text).toBe("2026.6.1 (422)");
    expect(part("Captured time")?.text).toBe("1:05 captured (0:15 paused)");
    expect(part("Events")?.text).toBe("1,040 events");
    expect(part("Pauses")?.text).toBe("1 pause");
  });

  test("rejected, diagnostics and raw counts stay in the title (the toolbar shows rejected and diagnostics)", () => {
    expect(part("Events")?.title).toBe("40 rejected · 5 diagnostics · 23,241 raw lines");
  });

  test("the start is short; the full local time and ISO are the title", () => {
    const p = part("Capture start")!;
    expect(p.text).toBe(shortLocal(session.started_at));
    expect(p.text).not.toContain("2026");
    expect(p.title).toContain(session.started_at);
  });

  test("no pauses, one event, unknown version and model, still capturing", () => {
    const s = { ...session, pauses: [], event_count: 1, app_version: null, app_version_code: null, device_model: null, device_os_version: null, ended_at: null };
    expect(part("Pauses", s)?.text).toBe("no pauses");
    expect(part("Events", s)?.text).toBe("1 event");
    expect(part("App version", s)?.text).toBe("unknown version");
    expect(part("Device", s)?.text).toBe("unknown model · android");
    expect(part("Captured time", s)?.text).toBe("still capturing");
    // Older agents send no pauses at all.
    expect(part("Pauses", { ...session, pauses: undefined })?.text).toBe("no pauses");
  });

  test("OS text does not repeat the platform", () => {
    expect(osText("android", "Android 15")).toBe("Android 15");
    expect(osText("ios", "iOS 26.1")).toBe("iOS 26.1");
    expect(osText("ios", "26.1")).toBe("ios 26.1");
    expect(osText("android", null)).toBe("android");
  });

  test("an unreadable time is shown as stored", () => {
    expect(shortLocal("not a time")).toBe("not a time");
  });
});

describe("diagnostics heading count", () => {
  const diag = (severity: SessionDiagnostic["severity"], i: number): SessionDiagnostic => ({
    id: `diag_${i}`,
    capture_session_id: session.id,
    source: "agent",
    code: "log_tags_set",
    severity,
    message: "m",
    created_at: "2026-12-04T02:28:35.000Z",
    rawRecordIds: [],
  });
  test("total, then warnings and errors when there are any", () => {
    expect(diagnosticsCount([diag("info", 1), diag("warning", 2), diag("info", 3)])).toBe("3 · 1 warning");
    expect(diagnosticsCount([...Array(10)].map((_, i) => diag(i < 4 ? "warning" : i === 9 ? "error" : "info", i)))).toBe("10 · 4 warnings · 1 error");
    expect(diagnosticsCount([diag("info", 1)])).toBe("1");
  });
});

describe("remembered Details choice", () => {
  const m = new Map<string, string>();
  beforeEach(() => {
    m.clear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  test("closed by default; saved and read back", () => {
    expect(loadLayoutFlag("sessionDetails", false)).toBe(false);
    saveLayoutFlag("sessionDetails", true);
    expect(loadLayoutFlag("sessionDetails", false)).toBe(true);
    saveLayoutFlag("sessionDetails", false);
    expect(loadLayoutFlag("sessionDetails", true)).toBe(false);
  });

  test("kept with the panel widths: neither overwrites the other", () => {
    saveWidth("timeline", 512);
    saveLayoutFlag("sessionDetails", true);
    saveWidth("live", 600);
    expect(JSON.parse(m.get(LAYOUT_KEY)!)).toEqual({ timeline: 512, sessionDetails: true, live: 600 });
    expect(loadWidth("timeline")).toBe(512);
    expect(loadLayoutFlag("sessionDetails", false)).toBe(true);
  });

  test("a bad stored value or no storage falls back to the default", () => {
    for (const raw of ["{", "null", "[]", '{"sessionDetails":"yes"}', '{"sessionDetails":1}']) {
      m.set(LAYOUT_KEY, raw);
      expect(loadLayoutFlag("sessionDetails", false)).toBe(false);
    }
    vi.stubGlobal("localStorage", undefined);
    expect(loadLayoutFlag("sessionDetails", false)).toBe(false);
    expect(() => saveLayoutFlag("sessionDetails", true)).not.toThrow();
  });
});

describe("timeline layout in SessionTimeline.tsx", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/features/sessions/SessionTimeline.tsx", import.meta.url)), "utf8");
  test("the diagnostics list scrolls on its own and the heading carries the count", () => {
    expect(src).toMatch(/aria-label="Session diagnostics" className="[^"]*max-h-\[76px\][^"]*overflow-y-auto/);
    expect(src).toContain("Session diagnostics ({diagnosticsCount(timeline.sessionDiagnostics)})");
  });
  test("the box fills the window below its top, between 400 and 1100 px", () => {
    expect(src).toContain("const BOX_MIN = 400;");
    expect(src).toContain("const BOX_MAX = 1100;");
    expect(src).not.toContain("100vh-140px");
  });
});
