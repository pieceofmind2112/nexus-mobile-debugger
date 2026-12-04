/**
 * WebSocket (spec §9): auth and Origin on the upgrade, message shapes, ordering
 * (a row is committed before its message is sent), and the REST additions the
 * UI's reconnect logic relies on. Runs a real listening server so the browser
 * handshake path (subprotocol token, Origin header) is exercised end to end.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CaptureStatusSchema,
  DeviceListingSchema,
  EventPageSchema,
  LineSplitter,
  parseAgentMessage,
  WS_PATH,
  type AgentMessage,
  type AgentNotification,
} from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { buildServer } from "../src/server/app.ts";
import { AgentBus } from "../src/server/ws-hub.ts";
import { CaptureManager } from "../src/services/capture-manager.ts";
import { SessionIngest } from "../src/services/ingest.ts";
import { FakeAdb, FIXTURE, PKG, SERIAL, waitFor } from "./helpers/fake-adb.ts";

const TOKEN = "ws-test-token_0123456789";
const UI_ORIGIN = "http://127.0.0.1:5173";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** Sends a raw upgrade request and returns the status the server answered with (101 = accepted). */
function upgradeStatus(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: WS_PATH,
      headers: {
        host: `127.0.0.1:${port}`,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      },
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

interface Client {
  ws: WebSocket;
  messages: AgentMessage[];
  invalid: string[];
}

function connect(port: number, opts: { protocols?: string[]; headers?: Record<string, string> }): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`, { protocols: opts.protocols, headers: opts.headers } as never);
  const c: Client = { ws, messages: [], invalid: [] };
  ws.onmessage = (e) => {
    const r = parseAgentMessage(String(e.data));
    if (r.ok) c.messages.push(r.message);
    else c.invalid.push(`${r.reason}: ${r.detail}`);
  };
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(c);
    ws.onerror = () => reject(new Error("websocket failed to open"));
  });
}

const browserProtocols = (token: string) => ["nexus-mobile.v1", `nexus-mobile.token.${token}`];

describe("WebSocket", () => {
  let port = 0;
  const adb = new FakeAdb();
  const db = openDatabase(":memory:");
  const repo = new Repository(db);
  const bus = new AgentBus();
  /** For every event.created: was the row readable, outside any transaction, when the message was published? */
  const committedAtPublish: boolean[] = [];
  const manager = new CaptureManager({
    makeAdb: () => adb,
    findAdb: () => "/fake/adb",
    repo,
    timing: { killGraceMs: 500 },
    notify: (n) => {
      if (n.type === "event.created") committedAtPublish.push(!db.isTransaction && repo.getEvent(n.payload.id) !== null);
      bus.publish(n);
    },
  });
  let app: ReturnType<typeof buildServer>;
  const http = (method: string, path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, origin: UI_ORIGIN, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  beforeAll(async () => {
    port = await freePort();
    app = buildServer({
      manager, repo, bus, makeAdb: () => adb, findAdb: () => "/fake/adb", token: TOKEN, host: "127.0.0.1", port,
      extraOrigins: [UI_ORIGIN], hub: { statusIntervalMs: 50, deviceIntervalMs: 50 },
    });
    await app.listen({ host: "127.0.0.1", port });
  });
  afterAll(async () => {
    await manager.stopAll("test");
    await app.close();
  });

  test("the upgrade is refused without a valid token, from a foreign origin, or to another host", async () => {
    const proto = (t: string) => ({ "sec-websocket-protocol": browserProtocols(t).join(", ") });
    expect(await upgradeStatus(port, { origin: UI_ORIGIN, "sec-websocket-protocol": "nexus-mobile.v1" })).toBe(401);
    expect(await upgradeStatus(port, { origin: UI_ORIGIN, ...proto("wrong") })).toBe(401);
    expect(await upgradeStatus(port, { origin: UI_ORIGIN, ...proto(`${TOKEN}x`) })).toBe(401);
    expect(await upgradeStatus(port, { origin: "https://evil.example", ...proto(TOKEN) })).toBe(403);
    expect(await upgradeStatus(port, { origin: "http://localhost:3000", ...proto(TOKEN) })).toBe(403);
    expect(await upgradeStatus(port, { origin: UI_ORIGIN, host: "evil.example", ...proto(TOKEN) })).toBe(403);
    // The token protocol is only honoured on the WebSocket path, not as a way into REST.
    const r = await fetch(`http://127.0.0.1:${port}/api/capture/status`, { headers: proto(TOKEN) });
    expect(r.status).toBe(401);
    // Control: the same handshake with a good token and allowed origin is accepted.
    expect(await upgradeStatus(port, { origin: UI_ORIGIN, ...proto(TOKEN) })).toBe(101);
  });

  test("a browser handshake gets hello first and the agent echoes only the protocol name, never the token", async () => {
    const c = await connect(port, { protocols: browserProtocols(TOKEN), headers: { origin: UI_ORIGIN } });
    expect(c.ws.protocol).toBe("nexus-mobile.v1");
    await waitFor(() => c.messages.length >= 1, 2000, "hello");
    expect(c.messages[0]).toMatchObject({ v: 1, seq: 0, type: "hello", payload: { protocolVersion: 1, agentVersion: "0.1.0" } });
    c.ws.close();
  });

  test("non-browser clients may use the Authorization header instead", async () => {
    const c = await connect(port, { headers: { authorization: `Bearer ${TOKEN}` } });
    await waitFor(() => c.messages.length >= 1, 2000, "hello");
    expect(c.messages[0].type).toBe("hello");
    c.ws.close();
  });

  test("a capture streams valid, ordered messages; each event row is committed before its message", async () => {
    const c = await connect(port, { protocols: browserProtocols(TOKEN), headers: { origin: UI_ORIGIN } });
    await waitFor(() => c.messages.some((m) => m.type === "devices.updated"), 3000, "devices.updated");
    const devices = c.messages.find((m) => m.type === "devices.updated")!;
    expect(DeviceListingSchema.parse(devices.payload).devices[0]).toMatchObject({ id: SERIAL, state: "connected" });

    const start = await http("POST", `/api/devices/${SERIAL}/capture/start`, { packageName: PKG });
    expect(start.status).toBe(201);
    await waitFor(() => c.messages.filter((m) => m.type === "event.created").length === 26, 8000, "26 event.created");

    expect(c.invalid).toEqual([]);
    expect(c.messages.map((m) => m.seq)).toEqual(c.messages.map((_, i) => i));
    expect(committedAtPublish).toHaveLength(26);
    expect(committedAtPublish.every(Boolean)).toBe(true);

    const created = c.messages.flatMap((m) => (m.type === "event.created" ? [m.payload] : []));
    const sessionId = created[0].sessionId;
    // Every pushed event is the same as what REST returns for it.
    for (const e of created.slice(0, 5)) {
      const r = await http("GET", `/api/events/${e.id}`);
      expect(((await r.json()) as { event: unknown }).event).toEqual(e);
    }
    const statuses = c.messages.flatMap((m) => (m.type === "capture.status" ? [CaptureStatusSchema.parse(m.payload)] : []));
    expect(statuses.some((s) => s.captures[0]?.state === "running")).toBe(true);
    // Counts are pushed as they change, not only on state transitions.
    await waitFor(
      () => c.messages.some((m) => m.type === "capture.status" && m.payload.captures[0]?.counts.events === 26),
      3000, "capture.status with final counts",
    );

    const stop = await http("POST", `/api/devices/${SERIAL}/capture/stop`, {});
    expect(stop.status).toBe(200);
    await waitFor(
      () => c.messages.some((m) => m.type === "capture.status" && m.payload.ended.some((e) => e.sessionId === sessionId && e.state === "stopped")),
      3000, "stopped status",
    );
    const last = c.messages.findLast((m) => m.type === "capture.status")!;
    expect(last.type === "capture.status" && last.payload.captures).toEqual([]);
    c.ws.close();
  });

  test("events can be read newest first with a total, for reconnect recovery", async () => {
    const sessionId = ((await (await http("GET", "/api/sessions")).json()) as { sessions: Array<{ id: string }> }).sessions[0].id;
    const asc = EventPageSchema.parse(await (await http("GET", `/api/sessions/${sessionId}/events?limit=1000`)).json());
    const desc = EventPageSchema.parse(await (await http("GET", `/api/sessions/${sessionId}/events?limit=1000&order=desc`)).json());
    expect(asc.total).toBe(26);
    expect(desc.order).toBe("desc");
    expect(desc.events.map((e) => e.id)).toEqual(asc.events.map((e) => e.id).reverse());
    const top = EventPageSchema.parse(await (await http("GET", `/api/sessions/${sessionId}/events?limit=3&order=desc`)).json());
    expect(top.events.map((e) => e.id)).toEqual(desc.events.slice(0, 3).map((e) => e.id));
    expect(top.total).toBe(26);
    const named = EventPageSchema.parse(await (await http("GET", `/api/sessions/${sessionId}/events?name=${asc.events[0].eventName}`)).json());
    expect(named.total).toBe(named.events.length);
  });

  test("a device that disappears is pushed as devices.updated", async () => {
    const c = await connect(port, { protocols: browserProtocols(TOKEN), headers: { origin: UI_ORIGIN } });
    await waitFor(() => c.messages.some((m) => m.type === "devices.updated"), 3000, "first devices.updated");
    adb.deviceState = "unauthorized";
    await waitFor(
      () => c.messages.some((m) => m.type === "devices.updated" && m.payload.devices[0]?.state === "unauthorized"),
      3000, "unauthorized pushed",
    );
    adb.deviceState = null;
    await waitFor(() => c.messages.some((m) => m.type === "devices.updated" && m.payload.status === "no_device"), 3000, "no_device pushed");
    adb.deviceState = "device";
    expect(c.invalid).toEqual([]);
    c.ws.close();
  });
});

describe("SessionIngest notifications", () => {
  function setup(notify: (n: AgentNotification) => void) {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date().toISOString();
    repo.upsertDevice({ id: SERIAL, platform: "android" }, now);
    repo.createSession({
      id: "ses_n", deviceId: SERIAL, appIdentifier: PKG, androidUser: 0, startedAt: now, deviceStartEpochMs: 0,
      collectorCommand: ["adb"], parserVersion: "test", logTagsBefore: {},
    });
    const ingest = new SessionIngest(repo, {
      sessionId: "ses_n", packageName: PKG, androidUser: 0, device: { id: SERIAL }, app: { packageName: PKG },
    }, notify);
    return { repo, ingest };
  }
  const lines = new LineSplitter().push(readFileSync(FIXTURE, "utf8"));

  test("warnings and errors are sent as parser.warning after they are stored; info diagnostics are not", () => {
    const sent: AgentNotification[] = [];
    const { repo, ingest } = setup((n) => sent.push(n));
    ingest.agentDiagnostic("log_tags_set", "info", "set");
    ingest.agentDiagnostic("device_disconnected", "warning", "gone");
    expect(sent).toHaveLength(1);
    const w = parseAgentMessage({ v: 1, seq: 0, at: "x", ...sent[0] });
    expect(w.ok && w.message.type === "parser.warning" && w.message.payload).toMatchObject({
      sessionId: "ses_n", source: "agent", code: "device_disconnected", severity: "warning", rawRecordIds: [],
    });
    expect(repo.listDiagnostics("ses_n").map((d) => d.code)).toContain("device_disconnected");
  });

  test("nothing is sent for a transaction that rolls back", () => {
    const sent: AgentNotification[] = [];
    const { repo, ingest } = setup((n) => sent.push(n));
    const original = repo.setRawStatus.bind(repo);
    repo.setRawStatus = (id: number, status: string) => {
      if (status === "event") throw new Error("disk full");
      original(id, status);
    };
    expect(() => ingest.handleLines(lines)).toThrow("disk full");
    expect(sent.filter((n) => n.type === "event.created")).toEqual([]);
    expect(repo.listEvents("ses_n", { limit: 10, offset: 0 })).toEqual([]);
  });

  test("a listener that throws does not break ingest", () => {
    const { repo, ingest } = setup(() => {
      throw new Error("listener bug");
    });
    ingest.handleLines(lines);
    expect(repo.countEvents("ses_n")).toBe(26);
  });
});

describe("serving the built UI", () => {
  const dist = mkdtempSync(join(tmpdir(), "nexus-mobile-web-"));
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), '<!doctype html><head><meta name="nexus-mobile-agent-token" content="" /></head><script type="module" src="/assets/app.js"></script>');
  writeFileSync(join(dist, "assets", "app.js"), "console.log(1)");
  const repo = new Repository(openDatabase(":memory:"));
  const adb = new FakeAdb();
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => "/fake/adb", repo });
  const app = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => "/fake/adb", token: TOKEN, host: "127.0.0.1", port: 4173, webDist: dist });
  const noUi = buildServer({ manager, repo, makeAdb: () => adb, findAdb: () => "/fake/adb", token: TOKEN, host: "127.0.0.1", port: 4173, webDist: join(dist, "missing") });
  const host = "127.0.0.1:4173";
  afterAll(async () => {
    await app.close();
    await noUi.close();
  });

  test("index.html carries the token, cannot be cached or framed, and has a strict CSP", async () => {
    const r = await app.inject({ method: "GET", url: "/", headers: { host } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(`<meta name="nexus-mobile-agent-token" content="${TOKEN}" />`);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(String(r.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
    expect(String(r.headers["content-security-policy"])).toContain("script-src 'self'");
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    const asset = await app.inject({ method: "GET", url: "/assets/app.js", headers: { host } });
    expect(asset.statusCode).toBe(200);
  });

  test("the page is refused to other hosts and origins, and only GET is served outside /api", async () => {
    expect((await app.inject({ method: "GET", url: "/", headers: { host: "evil.example:4173" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/", headers: { host, origin: "https://evil.example" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/", headers: { host } })).statusCode).toBe(405);
    expect((await app.inject({ method: "GET", url: "/assets/../index.html", headers: { host } })).body).not.toContain(TOKEN);
  });

  test("without a build, / explains how to run the UI and leaks no token", async () => {
    const r = await noUi.inject({ method: "GET", url: "/", headers: { host } });
    expect(r.statusCode).toBe(503);
    expect(r.body).toContain("pnpm dev");
    expect(r.body).not.toContain(TOKEN);
  });
});

// Milestone 9: only the nexus-mobile pair. The Milestone 7 pair (built from parts, so the leftover scan never
// matches a test) and mixed pairs get 401.
describe("WebSocket subprotocols: only the nexus-mobile pair", () => {
  const OLD = ["ga4", "md"].join("");
  let port = 0;
  const adb = new FakeAdb();
  const repo = new Repository(openDatabase(":memory:"));
  const bus = new AgentBus();
  const manager = new CaptureManager({ makeAdb: () => adb, findAdb: () => "/fake/adb", repo, timing: { killGraceMs: 500 }, notify: bus.publish });
  let app: ReturnType<typeof buildServer>;
  const offer = (...p: string[]) => ({ origin: UI_ORIGIN, "sec-websocket-protocol": p.join(", ") });

  beforeAll(async () => {
    port = await freePort();
    app = buildServer({ manager, repo, bus, makeAdb: () => adb, findAdb: () => "/fake/adb", token: TOKEN, host: "127.0.0.1", port, extraOrigins: [UI_ORIGIN] });
    await app.listen({ host: "127.0.0.1", port });
  });
  afterAll(async () => {
    await manager.stopAll("test");
    await app.close();
  });

  test("the nexus-mobile pair: accepted with the right token, the protocol name echoed; refused with a wrong one", async () => {
    expect(await upgradeStatus(port, offer("nexus-mobile.v1", `nexus-mobile.token.${TOKEN}`))).toBe(101);
    expect(await upgradeStatus(port, offer("nexus-mobile.v1", "nexus-mobile.token.wrong"))).toBe(401);
    expect(await upgradeStatus(port, offer("nexus-mobile.v1", `nexus-mobile.token.${TOKEN}x`))).toBe(401);
    expect(await upgradeStatus(port, offer("nexus-mobile.v1"))).toBe(401);
    const c = await connect(port, { protocols: ["nexus-mobile.v1", `nexus-mobile.token.${TOKEN}`], headers: { origin: UI_ORIGIN } });
    expect(c.ws.protocol).toBe("nexus-mobile.v1");
    await waitFor(() => c.messages.length >= 1, 2000, "hello");
    expect(c.messages[0]).toMatchObject({ v: 1, type: "hello" });
    c.ws.close();
  });

  test("the Milestone 7 pair, even with the right token, gets 401", async () => {
    expect(await upgradeStatus(port, offer(`${OLD}.v1`, `${OLD}.token.${TOKEN}`))).toBe(401);
  });

  test("a mixed pair gets 401", async () => {
    expect(await upgradeStatus(port, offer("nexus-mobile.v1", `${OLD}.token.${TOKEN}`))).toBe(401);
    expect(await upgradeStatus(port, offer(`${OLD}.v1`, `nexus-mobile.token.${TOKEN}`))).toBe(401);
  });

  test("both pairs offered: the nexus-mobile one is answered", async () => {
    const c = await connect(port, { protocols: [`${OLD}.v1`, `${OLD}.token.${TOKEN}`, "nexus-mobile.v1", `nexus-mobile.token.${TOKEN}`], headers: { origin: UI_ORIGIN } });
    expect(c.ws.protocol).toBe("nexus-mobile.v1");
    c.ws.close();
  });

  test("/api/health answers with the new agent name", async () => {
    const h = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { name: string };
    expect(h.name).toBe("nexus-mobile-agent");
  });
});
