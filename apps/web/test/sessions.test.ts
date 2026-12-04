/** Routes, session history helpers, import pre-checks and deleting the session the Live view follows. */
import { describe, expect, test } from "vitest";
import { EVENT_MODEL_VERSION, type SessionExport } from "@nexus-mobile/event-engine/protocol";
import { createActions } from "../src/app/actions.ts";
import { href, navSection, parseRoute } from "../src/app/route.ts";
import { initialState, type AppState } from "../src/app/state.ts";
import { applySnapshot } from "../src/features/live-events/stream.ts";
import { captureListKey, isSessionActive, MAX_IMPORT_BYTES, precheckImport, statusTone } from "../src/features/sessions/history.ts";
import { ApiError, type Api } from "../src/lib/api.ts";
import { createStore } from "../src/lib/store.ts";
import { captureInfo, status } from "./fixtures-state.ts";
import { realEvents, realEvidence } from "./helpers.ts";

describe("routes", () => {
  test("parse", () => {
    // Milestone 7: the default page is the Live debugger.
    expect(parseRoute("")).toEqual({ page: "live" });
    expect(parseRoute("#/live")).toEqual({ page: "live" });
    expect(parseRoute("#/sessions")).toEqual({ page: "sessions" });
    expect(parseRoute("#/sessions/ses_abc-1")).toEqual({ page: "session", sessionId: "ses_abc-1", eventId: null });
    expect(parseRoute("#/sessions/ses_a/events/evt_b")).toEqual({ page: "session", sessionId: "ses_a", eventId: "evt_b" });
    expect(parseRoute("#/events/evt_b")).toEqual({ page: "event", eventId: "evt_b" });
  });

  test("anything else, including hostile ids, falls back to the Live debugger (M7; was Devices)", () => {
    for (const h of ["#/sessions/../x", "#/sessions/<img src=x>", "#/events/", "#/sessions/a/events/b/c", "#/nope", `#/events/${"a".repeat(101)}`]) {
      expect(parseRoute(h)).toEqual({ page: "live" });
    }
  });

  test("href round-trips and nav sections", () => {
    expect(parseRoute(href.session("ses_a", "evt_b"))).toEqual({ page: "session", sessionId: "ses_a", eventId: "evt_b" });
    expect(parseRoute(href.event("evt_b"))).toEqual({ page: "event", eventId: "evt_b" });
    expect(navSection(parseRoute(href.event("evt_b")))).toBe("sessions");
    expect(navSection(parseRoute("#/live"))).toBe("live");
  });
});

describe("history helpers", () => {
  test("a session is active while its status or the capture status says so", () => {
    expect(isSessionActive({ id: "ses_a", status: "running" }, null)).toBe(true);
    expect(isSessionActive({ id: "ses_a", status: "stopped" }, null)).toBe(false);
    // The list was read just before the capture stopped: trust the newer capture status either way.
    expect(isSessionActive({ id: "ses_a", status: "stopped" }, status([captureInfo({ sessionId: "ses_a", state: "stopping" })]))).toBe(true);
    expect(statusTone("aborted")).toBe("warn");
  });

  test("the list re-reads when a capture starts or ends, not on every count update", () => {
    const a = status([captureInfo({ counts: { ...captureInfo().counts, events: 1 } })]);
    const b = status([captureInfo({ counts: { ...captureInfo().counts, events: 99 } })]);
    expect(captureListKey(a)).toBe(captureListKey(b));
    expect(captureListKey(status([captureInfo({ state: "stopping" })]))).not.toBe(captureListKey(a));
  });
});

function minimalExport(): SessionExport {
  const e = realEvents("ses_x", "evt_x")[0];
  const ev = realEvidence(e);
  return {
    format: "nexus-mobile.session", formatVersion: 1, eventModelVersion: EVENT_MODEL_VERSION, exportedAt: "2026-12-03T18:00:00.000Z", agentVersion: "0.1.0",
    parserVersions: { android: "1.0.0", ios: "0.1.0" }, redaction: null,
    session: {
      id: "ses_x", device_id: e.device.id, platform: "android", app_identifier: e.app.packageName, app_version: null, app_version_code: null, gmp_app_id: null,
      android_user: 0, started_at: "2026-12-03T17:15:39.000Z", ended_at: "2026-12-03T17:20:00.000Z", status: "stopped", end_reason: "user_stop",
      device_start_epoch_ms: null, collector_command: ["adb"], parser_version: "1.0.0", log_tags_before: null, log_tags_after: null, log_tags_restored: 1, cleanup_pending: 0,
    },
    device: null,
    rawRecords: ev.map((l, i) => ({ id: l.rawRecordId, seq: i + 1, received_at: e.timestamps.received, source: "logcat", raw_text: l.rawText, parse_status: l.parseStatus })),
    events: [{ event: e, typesUpgraded: false, evidence: ev.map((l) => ({ rawRecordId: l.rawRecordId, role: l.role })) }],
    rejectedEvents: [],
    diagnostics: [],
  };
}

describe("import pre-check (the agent validates again)", () => {
  test("a valid export passes", () => {
    const text = JSON.stringify(minimalExport());
    expect(precheckImport(text, text.length)).toEqual({ ok: true, text, sessionId: "ses_x", events: 1 });
  });

  test("not JSON, too large, a single-event export, a broken reference", () => {
    expect(precheckImport("{nope", 5)).toMatchObject({ ok: false, message: expect.stringMatching(/not JSON/) });
    expect(precheckImport("{}", MAX_IMPORT_BYTES + 1)).toMatchObject({ ok: false, message: expect.stringMatching(/limit is 64 MiB/) });
    const ev = JSON.stringify({ ...minimalExport(), format: "nexus-mobile.event" });
    expect(precheckImport(ev, ev.length)).toMatchObject({ ok: false, issues: [expect.stringMatching(/single-event export/)] });
    const x = minimalExport();
    x.events[0].evidence.push({ rawRecordId: 424242, role: "context" });
    const bad = JSON.stringify(x);
    expect(precheckImport(bad, bad.length)).toMatchObject({ ok: false, issues: [expect.stringMatching(/raw record 424242/)] });
  });
});

describe("deleting a session", () => {
  function setup(deleteImpl: () => Promise<void>) {
    const events = realEvents("ses_a");
    const store = createStore<AppState>(initialState());
    store.set((s) => ({ ...s, stream: applySnapshot(s.stream, "ses_a", events, events.length), selectedEventId: events[0].id }));
    let refreshed = 0;
    const api = { deleteSession: deleteImpl } as unknown as Api;
    const actions = createActions({ store, api, refresh: () => refreshed++ });
    return { store, actions, refreshes: () => refreshed };
  }

  test("deleting the session the Live view follows lets go of it", async () => {
    const { store, actions, refreshes } = setup(async () => {});
    expect(await actions.deleteSession("ses_a")).toEqual({ ok: true });
    expect(store.get().stream.sessionId).toBeNull();
    expect(store.get().stream.byId.size).toBe(0);
    expect(store.get().selectedEventId).toBeNull();
    expect(refreshes()).toBe(1);
  });

  test("another session: the Live view is untouched", async () => {
    const { store, actions, refreshes } = setup(async () => {});
    const before = store.get().stream;
    expect(await actions.deleteSession("ses_other")).toEqual({ ok: true });
    expect(store.get().stream).toBe(before);
    expect(refreshes()).toBe(0);
  });

  test("the agent's 409 while capturing is reported and nothing changes", async () => {
    const { store, actions } = setup(async () => {
      throw new ApiError(409, "session_active", "stop the capture before deleting its session");
    });
    const before = store.get().stream;
    expect(await actions.deleteSession("ses_a")).toEqual({ ok: false, code: "session_active", message: "stop the capture before deleting its session" });
    expect(store.get().stream).toBe(before);
  });
});
