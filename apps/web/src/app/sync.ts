/**
 * Keeps the store in step with the agent.
 *
 * The REST API is the source of truth; the WebSocket only makes updates fast.
 * On every (re)connect, after `hello`:
 *   1. buffer incoming messages;
 *   2. read devices, capture status and the displayed session's newest events over REST;
 *   3. apply that, then the buffered messages in order (de-duplicated by event id);
 *   4. go live, applying messages in small batches.
 * The same buffered resync runs whenever the stream switches to another session.
 * A dropped socket is retried with backoff; a refused token stops retrying and
 * asks for a reload (the agent issues a new token on every launch).
 */
import {
  parseAgentMessage,
  WS_PATH,
  WS_SUBPROTOCOL,
  WS_TOKEN_PROTOCOL_PREFIX,
  type AgentMessage,
  type EventPage,
} from "@nexus-mobile/event-engine/protocol";
import { ApiError, type Api } from "../lib/api.ts";
import { reconnectDelayMs } from "../lib/backoff.ts";
import type { Store } from "../lib/store.ts";
import { applyMessages, applySync, chooseSession, isStartingSession, type AppState } from "./state.ts";

export interface ClientDeps {
  store: Store<AppState>;
  api: Api;
  token: string;
  /**
   * After a refused token: fetch the agent's index page again and return the
   * token in it (the agent issues a new one on every start). Absent: ask for a reload.
   */
  refreshToken?: () => Promise<string | null>;
  /** Called with the new token, so the REST client uses it too. */
  onTokenChanged?: (token: string) => void;
  /** e.g. ws://127.0.0.1:5173/api/ws */
  wsUrl: string;
  createSocket?: (url: string, protocols: string[]) => WebSocket;
  /** How often live messages are flushed into the store. */
  batchMs?: number;
  events?: { limit: number };
}

export function wsUrlFor(loc: Location): string {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}${WS_PATH}`;
}

export class AgentClient {
  private readonly d: ClientDeps;
  private socket: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  /** Non-null while a REST resync runs: messages wait here. */
  private buffer: AgentMessage[] | null = null;
  private pending: AgentMessage[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private resyncSeq = 0;
  private token: string;
  /** One refresh per refusal: a token that is refused right after a refresh means a reload is needed. */
  private refreshing = false;
  private refreshedSinceLive = false;

  constructor(deps: ClientDeps) {
    this.d = deps;
    this.token = deps.token;
  }

  start() {
    if (!this.token) {
      this.setConnection({
        kind: "auth_failed",
        message: "This page has no agent token. Open the UI from the agent (http://127.0.0.1:4173) or start it with `pnpm dev`, then reload.",
      });
      return;
    }
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.socket?.close(1000, "page closed");
    this.socket = null;
  }

  /** Re-read the displayed session (e.g. after this page started a capture). */
  refresh() {
    if (this.socket && this.socket.readyState === 1) void this.resync();
  }

  /** Test hook / manual retry button. */
  reconnectNow() {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    this.socket?.close();
    this.setConnection({ kind: "connecting", attempt: this.attempt });
    const create = this.d.createSocket ?? ((url, protocols) => new WebSocket(url, protocols));
    // The token travels as a second offered subprotocol; the agent only echoes WS_SUBPROTOCOL.
    const ws = create(this.d.wsUrl, [WS_SUBPROTOCOL, `${WS_TOKEN_PROTOCOL_PREFIX}${this.token}`]);
    this.socket = ws;
    this.buffer = [];
    ws.addEventListener("message", (e) => {
      if (this.socket === ws) this.onMessage(ws, e.data);
    });
    ws.addEventListener("close", () => {
      if (this.socket === ws) void this.onClose();
    });
  }

  private onMessage(ws: WebSocket, data: unknown) {
    const r = parseAgentMessage(typeof data === "string" ? data : String(data));
    if (!r.ok) {
      if (r.reason === "version_mismatch") {
        this.stopped = true;
        ws.close(1000, "protocol mismatch");
        this.setConnection({ kind: "protocol_mismatch", message: `${r.detail}. Restart the agent and the UI from the same checkout.` });
        return;
      }
      this.d.store.set((s) => ({
        ...s,
        agentErrors: [{ code: "invalid_message", message: r.detail, at: new Date().toISOString() }, ...s.agentErrors].slice(0, 20),
      }));
      return;
    }
    const m = r.message;
    if (m.type === "hello") {
      this.d.store.set((s) => applyMessages(s, [m]));
      void this.resync();
      return;
    }
    if (this.buffer) {
      this.buffer.push(m);
      return;
    }
    this.pending.push(m);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), this.d.batchMs ?? 50);
  }

  private flush() {
    this.flushTimer = null;
    const batch = this.pending;
    this.pending = [];
    if (batch.length === 0) return;
    const prev = this.d.store.get();
    const before = prev.stream.sessionId;
    const wasStarting = isStartingSession(prev.capture, before);
    this.d.store.set((s) => applyMessages(s, batch));
    const now = this.d.store.get();
    // Followed a new capture: read what it already stored before we saw it.
    // Also once the shown capture has finished starting: its session could not be read before.
    if (now.stream.sessionId !== before || (wasStarting && !isStartingSession(now.capture, before))) void this.resync();
  }

  private async resync() {
    const seq = ++this.resyncSeq;
    const ws = this.socket;
    if (!this.buffer) this.buffer = [];
    // Anything waiting for the batch timer is older than the REST read: apply it first.
    if (this.pending.length > 0) {
      const p = this.pending;
      this.pending = [];
      this.d.store.set((s) => applyMessages(s, p));
    }
    if (this.d.store.get().connection.kind !== "live") this.setConnection({ kind: "syncing" });
    try {
      const [devices, capture] = await Promise.all([this.d.api.devices(), this.d.api.captureStatus()]);
      const probe = applySync(this.d.store.get(), { devices, capture, sessionId: this.d.store.get().stream.sessionId, page: null });
      let sessionId = chooseSession(probe, null);
      if (!sessionId) sessionId = (await this.d.api.sessions()).sessions[0]?.id ?? null;
      const limit = this.d.events?.limit ?? 1000;
      let page: EventPage | null = null;
      // A capture that is still starting has no session to read yet: its events arrive over the socket,
      // and flush() resyncs once it has started.
      if (sessionId && !isStartingSession(probe.capture, sessionId)) {
        try {
          page = await this.d.api.recentEvents(sessionId, limit);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          // The shown session is gone (deleted, or a capture whose start failed): show the newest stored one.
          const gone = sessionId;
          sessionId = (await this.d.api.sessions()).sessions.find((s) => s.id !== gone)?.id ?? null;
          page = sessionId ? await this.d.api.recentEvents(sessionId, limit) : null;
        }
      }
      // A newer resync owns the buffer, or the socket closed meanwhile (onClose reconnects and resyncs).
      if (seq !== this.resyncSeq || ws !== this.socket) return;
      const buffered = this.buffer ?? [];
      this.buffer = null;
      const before = sessionId;
      this.d.store.set((s) => ({ ...applyMessages(applySync(s, { devices, capture, sessionId, page }), buffered, { afterSnapshot: true }), connection: { kind: "live" } }));
      this.attempt = 0;
      this.refreshedSinceLive = false;
      if (this.d.store.get().stream.sessionId !== before) void this.resync();
    } catch (e) {
      if (seq !== this.resyncSeq || ws !== this.socket) return;
      if (e instanceof ApiError && e.status === 401) return void this.authFailed();
      // Drop the socket; onClose schedules a retry and the next connect resyncs from scratch.
      this.socket?.close(4000, "resync failed");
    }
  }

  private async onClose() {
    this.socket = null;
    this.buffer = null;
    if (this.stopped) return;
    // Was the socket refused because the token is stale, or is the agent gone?
    let agentReachable = false;
    let reason = "Connection to the agent was lost.";
    try {
      await this.d.api.captureStatus();
      agentReachable = true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return void this.authFailed();
      reason = e instanceof ApiError && e.status === 0 ? "The agent is not running or not reachable." : `The agent answered with an error: ${String(e)}`;
    }
    if (this.stopped) return;
    const delay = reconnectDelayMs(this.attempt);
    this.setConnection({ kind: "waiting", attempt: this.attempt, retryAt: Date.now() + delay, reason, agentReachable });
    this.attempt++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  /**
   * The token was refused. The agent restarted (a new token) unless this page
   * never had a valid one. Try once to read the new token from the agent's
   * index page and reconnect; otherwise ask for a reload.
   */
  private async authFailed() {
    if (this.refreshing) return;
    this.socket?.close(1000, "unauthorized");
    if (this.d.refreshToken && !this.refreshedSinceLive) {
      this.refreshing = true;
      this.setConnection({ kind: "connecting", attempt: this.attempt });
      const next = await this.d.refreshToken().catch(() => null);
      this.refreshing = false;
      if (this.stopped) return;
      if (next && next !== this.token) {
        this.token = next;
        this.refreshedSinceLive = true;
        this.d.onTokenChanged?.(next);
        this.d.store.set((s) => ({ ...s, tokenRenewed: true }));
        this.connect();
        return;
      }
    }
    this.stopped = true;
    this.setConnection({
      kind: "auth_failed",
      message: "The agent refused this page's token. The agent creates a new token each time it starts: reload the page.",
    });
  }

  private setConnection(c: AppState["connection"]) {
    this.d.store.set((s) => ({ ...s, connection: c }));
  }
}
