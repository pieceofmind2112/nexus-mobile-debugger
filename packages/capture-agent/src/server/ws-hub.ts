/**
 * WebSocket fan-out (spec §9). Every connection gets `hello` first, then the
 * typed, versioned AgentMessages published on the bus.
 *
 * The WebSocket only makes the UI faster; it is never the record. A slow
 * client is disconnected rather than buffered without bound, and the UI
 * re-reads the REST API after every reconnect.
 *
 * While at least one browser is connected the hub also:
 *  - polls `adb devices` (cheap) and sends `devices.updated` with the full
 *    listing when the device set or a device state changes;
 *  - sends `capture.status` at most once per interval when counts change
 *    (state changes are pushed immediately by the CaptureManager).
 */
import {
  PROTOCOL_VERSION,
  type AgentMessage,
  type AgentNotification,
  type CaptureStatus,
  type DeviceListing,
  type RecoveredSession,
} from "@nexus-mobile/event-engine";

/** The part of a `ws` socket the hub uses (structural, so it needs no direct `ws` dependency). */
export interface HubSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(event: "close" | "error", listener: () => void): unknown;
}

export type Listener = (n: AgentNotification) => void;

/** In-process publish/subscribe between the capture services and the hub. */
export class AgentBus {
  private readonly listeners = new Set<Listener>();
  publish = (n: AgentNotification) => {
    for (const l of this.listeners) {
      try {
        l(n);
      } catch {
        // A failing listener must not affect capture or other listeners.
      }
    }
  };
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export interface HubDeps {
  bus: AgentBus;
  agentVersion: string;
  agentStartedAt: string;
  status: () => CaptureStatus;
  /** Cheap change detector: e.g. the raw `adb devices -l` output. */
  deviceSignature: () => Promise<string>;
  listDevices: () => Promise<DeviceListing>;
  statusIntervalMs?: number;
  deviceIntervalMs?: number;
  /** Disconnect a client whose unsent data exceeds this (it resyncs over REST). */
  maxBufferedBytes?: number;
  /** Sessions closed at this agent's start (crash recovery), sent in `hello`. */
  recoveredSessions?: () => readonly RecoveredSession[];
}

const OPEN = 1;

export class WsHub {
  private readonly clients = new Map<HubSocket, { seq: number }>();
  private readonly deps: HubDeps;
  private readonly unsubscribe: () => void;
  private statusTimer: NodeJS.Timeout | null = null;
  private deviceTimer: NodeJS.Timeout | null = null;
  private lastStatusJson = "";
  private lastDeviceSig: string | null = null;
  private lastDevicesJson = "";
  private lastDevices: DeviceListing | null = null;
  /** Bumped when polling stops, so a poll still in flight cannot refill the cache afterwards. */
  private pollGeneration = 0;
  private lastPollError = "";
  private polling = false;
  private closed = false;

  constructor(deps: HubDeps) {
    this.deps = deps;
    this.unsubscribe = deps.bus.subscribe((n) => this.onNotification(n));
  }

  get clientCount() {
    return this.clients.size;
  }

  add(socket: HubSocket) {
    if (this.closed) {
      socket.close(1001, "agent shutting down");
      return;
    }
    this.clients.set(socket, { seq: 0 });
    const recovered = this.deps.recoveredSessions?.() ?? [];
    this.sendTo(socket, {
      type: "hello",
      payload: {
        protocolVersion: PROTOCOL_VERSION, agentVersion: this.deps.agentVersion, agentStartedAt: this.deps.agentStartedAt,
        ...(recovered.length > 0 ? { recoveredSessions: [...recovered] } : {}),
      },
    });
    // A client that joins while others are connected gets the listing it would otherwise wait for.
    if (this.lastDevices) this.sendTo(socket, { type: "devices.updated", payload: this.lastDevices });
    // Clients send nothing meaningful; any message is ignored.
    socket.on("close", () => {
      this.clients.delete(socket);
      if (this.clients.size === 0) this.stopTimers();
    });
    socket.on("error", () => socket.terminate());
    if (this.clients.size === 1) this.startTimers();
  }

  close() {
    this.closed = true;
    this.unsubscribe();
    this.stopTimers();
    for (const s of this.clients.keys()) s.close(1001, "agent shutting down");
    this.clients.clear();
  }

  private onNotification(n: AgentNotification) {
    if (n.type === "capture.status") this.lastStatusJson = JSON.stringify(n.payload);
    this.broadcast(n);
  }

  private broadcast(n: AgentNotification) {
    for (const s of this.clients.keys()) this.sendTo(s, n);
  }

  private sendTo(socket: HubSocket, n: AgentNotification) {
    const c = this.clients.get(socket);
    if (!c || socket.readyState !== OPEN) return;
    if (socket.bufferedAmount > (this.deps.maxBufferedBytes ?? 8 * 1024 * 1024)) {
      // 1013 "try again later": the client reconnects and re-reads history over REST.
      socket.close(1013, "client too slow; reconnect and resync");
      this.clients.delete(socket);
      return;
    }
    const msg = { v: PROTOCOL_VERSION, seq: c.seq++, at: new Date().toISOString(), ...n } as AgentMessage;
    socket.send(JSON.stringify(msg));
  }

  private startTimers() {
    this.statusTimer = setInterval(() => this.pollStatus(), this.deps.statusIntervalMs ?? 1_000);
    this.deviceTimer = setInterval(() => void this.pollDevices(), this.deps.deviceIntervalMs ?? 2_000);
    void this.pollDevices();
  }

  private stopTimers() {
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.deviceTimer) clearInterval(this.deviceTimer);
    this.statusTimer = this.deviceTimer = null;
    // Next client gets a fresh devices.updated.
    this.pollGeneration++;
    this.lastDeviceSig = null;
    this.lastDevicesJson = "";
    this.lastDevices = null;
  }

  private pollStatus() {
    try {
      const status = this.deps.status();
      const json = JSON.stringify(status);
      if (json === this.lastStatusJson) return;
      this.lastStatusJson = json;
      this.broadcast({ type: "capture.status", payload: status });
    } catch (e) {
      this.pollError("status_poll_failed", e);
    }
  }

  private async pollDevices() {
    if (this.polling || this.clients.size === 0) return;
    this.polling = true;
    const gen = this.pollGeneration;
    try {
      const sig = await this.deps.deviceSignature();
      if (sig === this.lastDeviceSig) return;
      const listing = await this.deps.listDevices();
      if (gen !== this.pollGeneration) return;
      this.lastDeviceSig = sig;
      this.lastDevices = listing;
      const json = JSON.stringify(listing);
      this.lastPollError = "";
      if (json === this.lastDevicesJson) return;
      this.lastDevicesJson = json;
      this.broadcast({ type: "devices.updated", payload: listing });
    } catch (e) {
      this.pollError("device_poll_failed", e);
    } finally {
      this.polling = false;
    }
  }

  private pollError(code: string, e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    if (message === this.lastPollError) return;
    this.lastPollError = message;
    this.broadcast({ type: "agent.error", payload: { code, message } });
  }
}
