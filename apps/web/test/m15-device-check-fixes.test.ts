/**
 * Milestone 15, page side:
 * - the Live hero card describes the shown session's device, and names the
 *   selected device below it when they differ;
 * - `saved.changed` re-reads the saved state (nav counts, row marks) in every tab;
 * - count text says "1 event", not "1 events".
 * Devices and models are the redacted Galaxy S21 and iPhone 16 Pro of the fixtures.
 */
import { describe, expect, test, vi } from "vitest";
import type { ListedDevice } from "@nexus-mobile/event-engine/protocol";
import { createActions } from "../src/app/actions.ts";
import { savedSyncKey, watchSaved } from "../src/app/saved-sync.ts";
import { applyMessage, initialState, type AppState } from "../src/app/state.ts";
import { AgentClient } from "../src/app/sync.ts";
import { heroIdentity } from "../src/features/live/model.ts";
import { summaryParts } from "../src/features/sessions/summary.ts";
import type { Api } from "../src/lib/api.ts";
import { plural } from "../src/lib/plural.ts";
import { createStore } from "../src/lib/store.ts";
import { listing, SERIAL, status } from "./fixtures-state.ts";
import { msg, PKG } from "./helpers.ts";
import { iosListing, UDID } from "./ios-helpers.ts";

const s21 = listing().devices[0];
const iphone = iosListing().devices.find((d) => d.platform === "ios") as ListedDevice;
/** A stored Galaxy S21 session, as the agent lists it. */
const s21Session = { device_id: SERIAL, platform: "android", device_model: "SM-G991U1", device_os_version: "Android 15" };
const iphoneSession = { device_id: UDID, platform: "ios", device_model: "iPhone 16 Pro (iPhone17,1)", device_os_version: "iOS 27.2.1" };

describe("the hero card's device identity", () => {
  test("an S21 session shown while the iPhone is selected (not capturing): the session's model, OS and platform, and the selected device named", () => {
    expect(heroIdentity(iphone, null, s21Session)).toEqual({ model: "SM-G991U1", os: "Android 15", platform: "android", selectedOther: "iPhone 16 Pro (iPhone17,1)" });
    expect(heroIdentity(s21, null, iphoneSession)).toEqual({ model: "iPhone 16 Pro (iPhone17,1)", os: "iOS 27.2.1", platform: "ios", selectedOther: "SM-G991U1" });
  });

  test("a selected device with no model is named by its id", () => {
    expect(heroIdentity({ ...iphone, model: undefined }, null, s21Session).selectedOther).toBe(UDID);
  });

  test("the selected device while it captures: unchanged", () => {
    expect(heroIdentity(iphone, { deviceId: UDID }, s21Session)).toEqual({ model: "iPhone 16 Pro (iPhone17,1)", os: "iOS 27.2.1", platform: "ios", selectedOther: null });
  });

  test("a session on the selected device, or no session: the selected device, as before", () => {
    expect(heroIdentity(s21, null, s21Session)).toEqual({ model: "SM-G991U1", os: "Android 15", platform: "android", selectedOther: null });
    expect(heroIdentity(iphone, null, null)).toEqual({ model: "iPhone 16 Pro (iPhone17,1)", os: "iOS 27.2.1", platform: "ios", selectedOther: null });
  });

  test("no device selected: the session's identity, with no selected-device line", () => {
    expect(heroIdentity(null, null, s21Session)).toEqual({ model: "SM-G991U1", os: "Android 15", platform: "android", selectedOther: null });
    expect(heroIdentity(null, null, null)).toEqual({ model: null, os: null, platform: null, selectedOther: null });
  });
});

describe("saved.changed", () => {
  test("bumps savedChangedAt and nothing else", () => {
    const s = initialState({ packageName: PKG });
    const next = applyMessage(s, msg({ type: "saved.changed", payload: { events: 2, runs: 1 } }));
    expect(next.savedChangedAt).toMatch(/#\d+$/);
    expect({ ...next, savedChangedAt: null }).toEqual(s);
    const again = applyMessage(next, msg({ type: "saved.changed", payload: { events: 2, runs: 1 } }));
    expect(again.savedChangedAt).not.toBe(next.savedChangedAt);
  });

  test("savedSyncKey: null while not connected; changes with a saved change, a session delete and an agent restart", () => {
    const s = initialState({ packageName: PKG });
    expect(savedSyncKey(s)).toBeNull();
    const live: AppState = { ...s, connection: { kind: "live" } as AppState["connection"] };
    const k = savedSyncKey(live);
    expect(k).not.toBeNull();
    expect(savedSyncKey({ ...live, savedChangedAt: "x#1" })).not.toBe(k);
    expect(savedSyncKey({ ...live, sessionsChangedAt: "x#1" })).not.toBe(k);
    expect(savedSyncKey({ ...live, agent: { version: "0.1.0", startedAt: "2026-12-08T18:00:00.000Z" } })).not.toBe(k);
  });

  test("another tab's save reaches this page: the ids and run count are re-read (row marks and nav counts)", async () => {
    let ids = ["evt_1"];
    let runs = 0;
    const calls = { ids: 0, runs: 0 };
    const api = {
      devices: async () => listing(),
      captureStatus: async () => status(),
      sessions: async () => ({ sessions: [] }),
      savedEventIds: async () => {
        calls.ids++;
        return { ids: [...ids] };
      },
      savedRuns: async () => {
        calls.runs++;
        return { runs: Array.from({ length: runs }, (_, i) => ({ id: `run_${i}` })) };
      },
    } as unknown as Api;
    const store = createStore<AppState>(initialState({ packageName: PKG }));
    class FakeSocket extends EventTarget {
      readyState = 1;
      receive(m: unknown) {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(m) }));
      }
      close() {}
    }
    const socket = new FakeSocket();
    const client = new AgentClient({ store, api, token: "tok_123", wsUrl: "ws://127.0.0.1:4173/api/ws", batchMs: 0, createSocket: () => socket as unknown as WebSocket });
    const actions = createActions({ store, api, refresh: () => client.refresh() });
    const stop = watchSaved(store, actions.loadSaved);
    client.start();
    socket.receive(msg({ type: "hello", payload: { protocolVersion: 1, agentVersion: "0.1.0", agentStartedAt: "2026-12-08T18:31:32.000Z" } }));
    await vi.waitFor(() => expect(store.get().saved).toEqual({ eventIds: new Set(["evt_1"]), runs: 0 }));
    const read = calls.ids;

    // Another tab saves an event and a run: the agent announces it to every page.
    ids = ["evt_2", "evt_1"];
    runs = 1;
    socket.receive(msg({ type: "saved.changed", payload: { events: 2, runs: 1 } }));
    await vi.waitFor(() => expect(store.get().saved).toEqual({ eventIds: new Set(["evt_1", "evt_2"]), runs: 1 }));
    expect(calls.ids).toBe(read + 1);
    expect(store.get().savedChangedAt).not.toBeNull();

    // And removes them again.
    ids = [];
    runs = 0;
    socket.receive(msg({ type: "saved.changed", payload: { events: 0, runs: 0 } }));
    await vi.waitFor(() => expect(store.get().saved).toEqual({ eventIds: new Set(), runs: 0 }));
    stop();
    client.stop();
  });
});

describe("count text", () => {
  test("0, 1 and 2", () => {
    expect([0, 1, 2].map((n) => plural(n, "event"))).toEqual(["0 events", "1 event", "2 events"]);
    expect([0, 1, 2].map((n) => plural(n, "rejected event"))).toEqual(["0 rejected events", "1 rejected event", "2 rejected events"]);
    expect([0, 1, 2].map((n) => plural(n, "diagnostic"))).toEqual(["0 diagnostics", "1 diagnostic", "2 diagnostics"]);
    expect([0, 1, 2].map((n) => plural(n, "raw log line"))).toEqual(["0 raw log lines", "1 raw log line", "2 raw log lines"]);
    expect(plural(1234, "event")).toBe("1,234 events");
    expect(plural(1, "box", "boxes")).toBe("1 box");
    expect(plural(3, "box", "boxes")).toBe("3 boxes");
  });

  test("the session summary uses it (moved from summary.ts)", () => {
    const parts = summaryParts({
      id: "ses_a", device_id: SERIAL, platform: "android", app_identifier: PKG, app_version: "2026.6.1", app_version_code: "422",
      started_at: "2026-12-03T17:15:39.000Z", ended_at: "2026-12-03T17:16:39.000Z", status: "stopped", end_reason: "user_requested",
      parser_version: "x", collector_command: [], device_model: "SM-G991U1", device_os_version: "Android 15",
      event_count: 1, rejected_count: 1, raw_count: 1, diagnostic_count: 1, imported_at: null, rawRecordStatus: {}, eventCount: 1,
    } as Parameters<typeof summaryParts>[0]);
    const events = parts.find((p) => p.label === "Events")!;
    expect(events.text).toBe("1 event");
    expect(events.title).toBe("1 rejected · 1 diagnostic · 1 raw line");
  });
});
