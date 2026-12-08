/**
 * Found in the Milestone 12 device checks (2026-12-08):
 * - every capture start logged 404s: the capture status names the new session
 *   before the agent has written it, and the page read it at once;
 * - after an iPhone start failed (`app_not_installed`), the page kept reading a
 *   session that never existed: each 404 aborted the resync before the fresh
 *   capture status was applied, so it retried for ever;
 * - choosing another device kept the last app, so the iPhone was started with
 *   the S21's Android package.
 */
import { describe, expect, test, vi } from "vitest";
import type { CaptureStatus, EventPage, NormalizedEvent } from "@nexus-mobile/event-engine/protocol";
import { createActions } from "../src/app/actions.ts";
import { initialState, isStartingSession, type AppState } from "../src/app/state.ts";
import { AgentClient } from "../src/app/sync.ts";
import { ApiError, type Api } from "../src/lib/api.ts";
import { loadPrefs, savePrefs } from "../src/lib/prefs.ts";
import { createStore } from "../src/lib/store.ts";
import { captureInfo, listing, status } from "./fixtures-state.ts";
import { msg, PKG, realEvents } from "./helpers.ts";

class FakeSocket extends EventTarget {
  readyState = 1;
  receive(m: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(m) }));
  }
  hello() {
    this.receive(msg({ type: "hello", payload: { protocolVersion: 1, agentVersion: "0.1.0", agentStartedAt: "2026-12-08T18:31:32.000Z" } }));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.dispatchEvent(new Event("close")));
  }
}

const page = (evts: NormalizedEvent[]): EventPage => ({ events: [...evts].reverse(), limit: 1000, offset: 0, order: "desc", total: evts.length });

/** A fake agent: `stored` holds the sessions that exist; any other session id answers 404. */
function setup() {
  const store = createStore<AppState>(initialState({ packageName: PKG }));
  const sockets: FakeSocket[] = [];
  const stored = new Map<string, NormalizedEvent[]>();
  let capture: CaptureStatus = status();
  const reads: string[] = [];
  const api = {
    devices: async () => listing(),
    captureStatus: async () => capture,
    sessions: async () => ({ sessions: [...stored.keys()].reverse().map((id) => ({ id })) }),
    recentEvents: async (id: string) => {
      reads.push(id);
      const e = stored.get(id);
      if (!e) throw new ApiError(404, "not_found", "no such session");
      return page(e);
    },
  } as unknown as Api;
  const client = new AgentClient({
    store, api, token: "tok_123", wsUrl: "ws://127.0.0.1:4173/api/ws", batchMs: 0,
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s as unknown as WebSocket;
    },
  });
  return {
    store, client, reads, stored,
    socket: () => sockets.at(-1)!,
    sockets,
    setCapture: (c: CaptureStatus) => (capture = c),
    /** What the agent publishes over the socket. */
    publish: (c: CaptureStatus) => {
      capture = c;
      sockets.at(-1)!.receive(msg({ type: "capture.status", payload: c }));
    },
  };
}

async function live(t: ReturnType<typeof setup>) {
  t.client.start();
  t.socket().hello();
  await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
}

describe("a capture that is still starting", () => {
  test("isStartingSession only for the session of a starting capture", () => {
    const c = status([captureInfo({ sessionId: "ses_new", state: "starting" }), captureInfo({ sessionId: "ses_run", deviceId: "other" })]);
    expect(isStartingSession(c, "ses_new")).toBe(true);
    expect(isStartingSession(c, "ses_run")).toBe(false);
    expect(isStartingSession(c, null)).toBe(false);
    expect(isStartingSession(null, "ses_new")).toBe(false);
  });

  test("its session is not read until it has started; then it is read once", async () => {
    const t = setup();
    t.stored.set("ses_old", realEvents("ses_old", "evt_o").slice(0, 3));
    await live(t);
    expect(t.store.get().stream.sessionId).toBe("ses_old");

    // The agent lists the new capture before writing its session.
    t.publish(status([captureInfo({ sessionId: "ses_new", state: "starting" })]));
    await vi.waitFor(() => expect(t.store.get().stream.sessionId).toBe("ses_new"));
    await new Promise((r) => setTimeout(r, 20));
    expect(t.reads).not.toContain("ses_new");
    expect(t.store.get().connection.kind).toBe("live");

    // Written and running: now it is read, with what it stored meanwhile.
    t.stored.set("ses_new", realEvents("ses_new", "evt_n").slice(0, 4));
    t.publish(status([captureInfo({ sessionId: "ses_new", state: "running" })]));
    await vi.waitFor(() => expect(t.store.get().stream.byId.size).toBe(4));
    expect(t.reads.filter((id) => id === "ses_new")).toHaveLength(1);
    expect(t.sockets).toHaveLength(1);
  });
});

describe("a shown session that does not exist", () => {
  test("after a failed start the page falls back to the newest stored session instead of retrying for ever", async () => {
    const t = setup();
    t.stored.set("ses_old", realEvents("ses_old", "evt_o").slice(0, 3));
    await live(t);
    // The starting capture was published (and followed); then its start failed.
    t.publish(status([captureInfo({ sessionId: "ses_ghost", state: "starting" })]));
    await vi.waitFor(() => expect(t.store.get().stream.sessionId).toBe("ses_ghost"));
    // The agent dropped it without saying so (the agent now does; the page must cope either way).
    t.setCapture(status());
    t.client.refresh();
    await vi.waitFor(() => expect(t.store.get().stream.sessionId).toBe("ses_old"));
    expect(t.store.get().capture?.captures).toEqual([]);
    expect(t.store.get().stream.byId.size).toBe(3);
    expect(t.store.get().connection.kind).toBe("live");
    expect(t.sockets).toHaveLength(1);
  });

  test("with nothing stored at all it shows no session", async () => {
    const t = setup();
    await live(t);
    t.publish(status([captureInfo({ sessionId: "ses_ghost", state: "starting" })]));
    await vi.waitFor(() => expect(t.store.get().stream.sessionId).toBe("ses_ghost"));
    t.setCapture(status());
    t.client.refresh();
    await vi.waitFor(() => expect(t.store.get().stream.sessionId).toBeNull());
    expect(t.store.get().connection.kind).toBe("live");
  });
});

describe("the app follows the device", () => {
  type Start = () => Promise<{ capture: ReturnType<typeof captureInfo> }>;
  function actionsFor(store: ReturnType<typeof createStore<AppState>>, startCapture = vi.fn<Start>(async () => ({ capture: captureInfo() }))) {
    const api = { startCapture, debugMode: vi.fn<() => Promise<never>>(async () => { throw new Error("not needed"); }) } as unknown as Api;
    return createActions({ store, api, refresh: () => {} });
  }
  const twoDevices = {
    status: "ok",
    adb: { available: true, path: "/opt/homebrew/bin/adb", version: "1.0.41" },
    devices: [
      { id: "R5CR206FTHB", platform: "android", state: "connected", rawState: "device", model: "SM-G991U1", osVersion: "Android 15", capture: null },
      { id: "00008140-001C05361AE2801C", platform: "ios", state: "connected", rawState: "ok", model: "iPhone 16 Pro (iPhone17,1)", osVersion: "iOS 27.2.1", capture: null },
    ],
  } as unknown as AppState["devices"];

  test("each device gets back the app last started on it; a device never started keeps the current app", async () => {
    const store = createStore<AppState>({ ...initialState({ packageName: PKG, deviceId: "R5CR206FTHB" }), devices: twoDevices });
    const a = actionsFor(store);
    await a.startCapture();
    expect(store.get().packageByDevice).toEqual({ R5CR206FTHB: PKG });

    a.selectDevice("00008140-001C05361AE2801C");
    expect(store.get().packageName).toBe(PKG); // nothing remembered for the iPhone yet
    a.setPackageName("com.tactic.cfaplaypilot");
    await a.startCapture();
    expect(store.get().packageByDevice).toEqual({ R5CR206FTHB: PKG, "00008140-001C05361AE2801C": "com.tactic.cfaplaypilot" });

    a.selectDevice("R5CR206FTHB");
    expect(store.get().packageName).toBe(PKG);
    a.selectDevice("00008140-001C05361AE2801C");
    expect(store.get().packageName).toBe("com.tactic.cfaplaypilot");
  });

  test("a refused start remembers nothing", async () => {
    const store = createStore<AppState>({ ...initialState({ packageName: PKG, deviceId: "00008140-001C05361AE2801C" }), devices: twoDevices });
    const a = actionsFor(store, vi.fn<Start>(async () => { throw new ApiError(404, "app_not_installed", "not installed"); }));
    await a.startCapture();
    expect(store.get().packageByDevice).toEqual({});
  });

  test("prefs keep the per-device apps (at most 20, only strings)", () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`dev${i}`, `com.example.app${i}`]));
    savePrefs({ packageName: PKG, deviceId: null, recentPackages: [], packageByDevice: { ...many, bad: 7 as unknown as string } });
    const p = loadPrefs();
    expect(Object.keys(p.packageByDevice ?? {})).toHaveLength(20);
    expect(p.packageByDevice?.bad).toBeUndefined();
    expect(p.packageByDevice?.dev24).toBe("com.example.app24");
    vi.unstubAllGlobals();
  });
});
