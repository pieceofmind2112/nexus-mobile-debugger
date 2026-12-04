/**
 * AgentClient: connect, buffered resync, reconnect recovery and the states
 * that must stop retrying. A fake socket and a fake REST API stand in for the
 * agent; the merge itself is the real code.
 */
import { describe, expect, test, vi } from "vitest";
import type { EventPage, NormalizedEvent } from "@nexus-mobile/event-engine/protocol";
import { initialState, type AppState } from "../src/app/state.ts";
import { AgentClient } from "../src/app/sync.ts";
import { displayedIds } from "../src/features/live-events/stream.ts";
import { ApiError, type Api } from "../src/lib/api.ts";
import { reconnectDelayMs } from "../src/lib/backoff.ts";
import { createStore } from "../src/lib/store.ts";
import { captureInfo, listing, status } from "./fixtures-state.ts";
import { msg, PKG, realEvents, typedVersion } from "./helpers.ts";

const events = realEvents("ses_a");
const newestFirst = [...events].reverse().map((e) => e.id);

class FakeSocket extends EventTarget {
  readyState = 1;
  closedWith: { code?: number; reason?: string } | null = null;
  readonly url: string;
  readonly protocols: string[];
  constructor(url: string, protocols: string[]) {
    super();
    this.url = url;
    this.protocols = protocols;
  }
  receive(m: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: typeof m === "string" ? m : JSON.stringify(m) }));
  }
  hello() {
    this.receive(msg({ type: "hello", payload: { protocolVersion: 1, agentVersion: "0.1.0", agentStartedAt: "2026-12-03T17:00:00.000Z" } }));
  }
  close(code?: number, reason?: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closedWith = { code, reason };
    queueMicrotask(() => this.dispatchEvent(new Event("close")));
  }
}

function page(evts: NormalizedEvent[], total = evts.length): EventPage {
  return { events: [...evts].sort((a, b) => (b.timestamps.deviceEpochMs ?? 0) - (a.timestamps.deviceEpochMs ?? 0)), limit: 1000, offset: 0, order: "desc", total };
}

function setup(opts: { token?: string } = {}) {
  const store = createStore<AppState>(initialState({ packageName: PKG }));
  const sockets: FakeSocket[] = [];
  let stored: NormalizedEvent[] = [];
  let gate: Promise<void> | null = null;
  let statusError: ApiError | null = null;
  let captureSession = "ses_a";
  const api = {
    devices: async () => listing(),
    captureStatus: async () => {
      if (statusError) throw statusError;
      return status([captureInfo({ sessionId: captureSession })]);
    },
    sessions: async () => ({ sessions: [] }),
    recentEvents: async () => {
      const snapshot = page(stored); // read happens now; the response may be delayed by `gate`
      if (gate) await gate;
      return snapshot;
    },
  } as unknown as Api;
  const client = new AgentClient({
    store,
    api,
    token: opts.token ?? "tok_123",
    wsUrl: "ws://127.0.0.1:5173/api/ws",
    batchMs: 0,
    createSocket: (url, protocols) => {
      const s = new FakeSocket(url, protocols);
      sockets.push(s);
      return s as unknown as WebSocket;
    },
  });
  return {
    store,
    api,
    client,
    sockets,
    last: () => sockets.at(-1)!,
    setStored: (e: NormalizedEvent[]) => (stored = e),
    holdNextRead: () => {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
    failStatus: (e: ApiError | null) => (statusError = e),
    setCaptureSession: (id: string) => (captureSession = id),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 10));

describe("AgentClient", () => {
  test("without a token it does not connect and asks for a reload", () => {
    const t = setup({ token: "" });
    t.client.start();
    expect(t.sockets).toHaveLength(0);
    expect(t.store.get().connection.kind).toBe("auth_failed");
  });

  test("offers the protocol and the token as subprotocols; hello triggers a REST resync, then live", async () => {
    const t = setup();
    t.setStored(events.slice(0, 5));
    t.client.start();
    expect(t.last().protocols).toEqual(["nexus-mobile.v1", "nexus-mobile.token.tok_123"]);
    expect(t.store.get().connection.kind).toBe("connecting");
    t.last().hello();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    expect(t.store.get().stream.sessionId).toBe("ses_a");
    expect(t.store.get().stream.byId.size).toBe(5);
  });

  test("messages that arrive during the resync are buffered and merged after it, de-duplicated", async () => {
    const t = setup();
    t.setStored(events.slice(0, 22));
    t.client.start();
    const release = t.holdNextRead();
    t.last().hello();
    await settle();
    expect(t.store.get().connection.kind).toBe("syncing");
    // While REST is in flight: an event the snapshot also has, an upgrade, and new events.
    t.last().receive(msg({ type: "event.created", payload: events[21] }));
    t.last().receive(msg({ type: "event.updated", payload: typedVersion(events[3]) }));
    for (const e of events.slice(22)) t.last().receive(msg({ type: "event.created", payload: e }));
    expect(t.store.get().stream.byId.size).toBe(0);
    release();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    const s = t.store.get().stream;
    expect(displayedIds(s)).toEqual(newestFirst);
    expect(s.byId.get(events[3].id)!.capture.typedFromRawRecordIds).toEqual([9999]);
  });

  test("after a dropped socket it reconnects and recovers every persisted event exactly once", async () => {
    const t = setup();
    t.setStored(events.slice(0, 10));
    t.client.start();
    t.last().hello();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    for (const e of events.slice(10, 12)) t.last().receive(msg({ type: "event.created", payload: e }));
    await vi.waitFor(() => expect(t.store.get().stream.byId.size).toBe(12));

    // The socket dies; the agent keeps storing events the page never receives.
    t.last().close(1006);
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("waiting"));
    const c = t.store.get().connection;
    expect(c.kind === "waiting" && c.agentReachable).toBe(true);
    t.setStored(events);

    t.client.reconnectNow();
    expect(t.sockets).toHaveLength(2);
    t.last().hello();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    expect(displayedIds(t.store.get().stream)).toEqual(newestFirst);
    expect(t.store.get().stream.byId.size).toBe(26);
  });

  test("an agent that is down is reported as unreachable and retried", async () => {
    const t = setup();
    t.client.start();
    t.failStatus(new ApiError(0, "agent_unreachable", "not reachable"));
    t.last().close(1006);
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("waiting"));
    const c = t.store.get().connection;
    expect(c.kind === "waiting" && !c.agentReachable).toBe(true);
    t.client.stop();
  });

  test("a refused token (agent restarted) stops retrying and asks for a reload", async () => {
    const t = setup();
    t.client.start();
    t.failStatus(new ApiError(401, "unauthorized", "missing or invalid agent token"));
    t.last().close(1006);
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("auth_failed"));
    await new Promise((r) => setTimeout(r, 600));
    expect(t.sockets).toHaveLength(1);
  });

  test("a different protocol version stops the client", async () => {
    const t = setup();
    t.client.start();
    t.last().receive({ v: 2, seq: 0, at: "x", type: "hello", payload: {} });
    expect(t.store.get().connection.kind).toBe("protocol_mismatch");
    expect(t.last().closedWith).not.toBeNull();
  });

  test("an invalid message is reported, not applied, and does not drop the connection", async () => {
    const t = setup();
    t.setStored([]);
    t.client.start();
    t.last().hello();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    t.last().receive({ v: 1, seq: 5, at: "x", type: "event.created", payload: { id: "evt_bad" } });
    expect(t.store.get().agentErrors[0].code).toBe("invalid_message");
    expect(t.store.get().stream.byId.size).toBe(0);
    expect(t.store.get().connection.kind).toBe("live");
  });

  test("live messages are applied in batches, not one store update per event", async () => {
    const t = setup();
    t.setStored([]);
    t.client.start();
    t.last().hello();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    let updates = 0;
    t.store.subscribe(() => updates++);
    for (const e of events) t.last().receive(msg({ type: "event.created", payload: e }));
    await vi.waitFor(() => expect(t.store.get().stream.byId.size).toBe(26));
    expect(updates).toBe(1);
  });

  test("following a new capture re-reads that session over REST", async () => {
    const t = setup();
    t.setStored(events.slice(0, 3));
    t.client.start();
    t.last().hello();
    await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("live"));
    const b = realEvents("ses_b", "evt_b");
    t.setStored(b.slice(0, 4)); // stored before this page saw the new session's first message
    t.setCaptureSession("ses_b");
    t.last().receive(msg({ type: "event.created", payload: b[3] }));
    await vi.waitFor(() => expect(t.store.get().stream.byId.size).toBe(4));
    expect(t.store.get().stream.sessionId).toBe("ses_b");
  });
});

describe("reconnect backoff", () => {
  test("doubles from 0.5 s to a 10 s cap, with jitter in the upper half", () => {
    expect(reconnectDelayMs(0, () => 0)).toBe(250);
    expect(reconnectDelayMs(0, () => 1)).toBe(500);
    expect(reconnectDelayMs(3, () => 1)).toBe(4000);
    expect(reconnectDelayMs(10, () => 1)).toBe(10_000);
    expect(reconnectDelayMs(10, () => 0)).toBe(5_000);
  });
});
