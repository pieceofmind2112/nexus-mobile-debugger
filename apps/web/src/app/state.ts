/**
 * Application state and the pure functions that apply agent data to it.
 * The AgentClient (sync.ts) feeds REST results and WebSocket messages through
 * these; the tests drive them directly.
 */
import type {
  AgentDiagnostic,
  AgentError,
  AgentMessage,
  CaptureStatus,
  AnyDebugModeStatus,
  CaptureStatusInfo,
  DeviceListing,
  IosCaptureMode,
  ListedDevice,
  EventPage,
  NormalizedEvent,
  RecoveredSession,
  StopReport,
} from "@nexus-mobile/event-engine/protocol";
import { ACTIVE_SESSION_STATUSES } from "@nexus-mobile/event-engine/protocol";
import { applySnapshot, capStream, emptyStream, eventsCreated, eventsReplayed, eventsUpdated, selectSession, type StreamState } from "../features/live-events/stream.ts";

export type Connection =
  | { kind: "connecting"; attempt: number }
  /** Socket open; re-reading state over REST. Messages are buffered meanwhile. */
  | { kind: "syncing" }
  | { kind: "live" }
  | { kind: "waiting"; attempt: number; retryAt: number; reason: string; agentReachable: boolean }
  /** The token was refused: the agent restarted (new token) or the page has none. Needs a reload. */
  | { kind: "auth_failed"; message: string }
  | { kind: "protocol_mismatch"; message: string };

export interface ActionError {
  action: string;
  code: string;
  message: string;
}

export interface AppState {
  connection: Connection;
  agent: { version: string; startedAt: string } | null;
  devices: DeviceListing | null;
  capture: CaptureStatus | null;
  selectedDeviceId: string | null;
  packageName: string;
  /** The app last started on each device (device id -> package or bundle id), restored when the device is chosen again. */
  packageByDevice: Record<string, string>;
  /** Android: force-stop and relaunch on start. */
  relaunch: boolean;
  /** iOS: "stream" (default; no relaunch) or "launch_debug" (opt-in, relaunches with -FIRDebugEnabled). */
  iosMode: IosCaptureMode;
  /** Android: the debug.firebase.analytics.app property. iOS: what the log showed, plus whether a relaunch is possible. */
  debugMode: { deviceId: string; status: AnyDebugModeStatus | null; error: string | null } | null;
  busy: null | "start" | "stop" | "pause" | "resume" | "debug_enable" | "debug_disable";
  actionError: ActionError | null;
  lastStop: StopReport | null;
  /** parser.warning messages for the displayed session, newest first. */
  warnings: AgentDiagnostic[];
  agentErrors: Array<AgentError & { at: string }>;
  stream: StreamState;
  selectedEventId: string | null;
  /**
   * Last `rules.updated` time per app package. Views that show findings
   * re-read the app's rules when its entry changes.
   */
  rulesChangedAt: Readonly<Record<string, string>>;
  /** Milestone 17: last `sequences.changed` per app package. Sequence lists re-read when their app's entry changes. */
  sequencesChangedAt: Readonly<Record<string, string>>;
  /**
   * The agent restarted while this page was open (another agentStartedAt in
   * `hello`), and/or it closed sessions a crashed agent left active. Shown as
   * a banner until dismissed.
   */
  agentRestart: AgentRestartNotice | null;
  /** The page fetched a new token after the old one was refused; reported in the next restart notice. */
  tokenRenewed: boolean;
  /** startedAt of the restart notice the user dismissed. */
  dismissedRestart: string | null;
  /** Changes whenever sessions are deleted (any trigger); session lists re-read when it does. */
  sessionsChangedAt: string | null;
  /**
   * Milestone 15: changes whenever the agent says something saved changed
   * (`saved.changed`, from this tab or any other); saved lists re-read when it does.
   */
  savedChangedAt: string | null;
  /**
   * Milestone 12: the ids of saved (bookmarked) events and how many saved runs
   * there are, as last read from the agent. Null until read. Re-read when the
   * page connects, when sessions are deleted, after each save or unsave, and
   * (Milestone 15) on every `saved.changed` (see saved-sync.ts).
   */
  saved: SavedState | null;
}

export interface SavedState {
  eventIds: ReadonlySet<string>;
  runs: number;
}

export interface AgentRestartNotice {
  previousStartedAt: string | null;
  startedAt: string;
  tokenChanged: boolean;
  recoveredSessions: RecoveredSession[];
}

export const MAX_WARNINGS = 100;

export function initialState(prefs: { packageName?: string; deviceId?: string | null; packageByDevice?: Record<string, string> } = {}): AppState {
  return {
    connection: { kind: "connecting", attempt: 0 },
    agent: null,
    devices: null,
    capture: null,
    selectedDeviceId: prefs.deviceId ?? null,
    packageName: prefs.packageName ?? "",
    packageByDevice: prefs.packageByDevice ?? {},
    relaunch: true,
    iosMode: "stream",
    debugMode: null,
    busy: null,
    actionError: null,
    lastStop: null,
    warnings: [],
    agentErrors: [],
    stream: emptyStream,
    selectedEventId: null,
    rulesChangedAt: {},
    sequencesChangedAt: {},
    agentRestart: null,
    tokenRenewed: false,
    dismissedRestart: null,
    sessionsChangedAt: null,
    savedChangedAt: null,
    saved: null,
  };
}

/** The `hello` part that concerns restarts: a new agentStartedAt, a renewed token, sessions closed by recovery. */
export function restartNotice(s: AppState, hello: { agentStartedAt: string; recoveredSessions?: RecoveredSession[] }): AgentRestartNotice | null {
  const restarted = s.agent !== null && s.agent.startedAt !== hello.agentStartedAt;
  const recovered = hello.recoveredSessions ?? [];
  if (s.dismissedRestart === hello.agentStartedAt) return null;
  if (!restarted && !s.tokenRenewed && recovered.length === 0) return s.agentRestart?.startedAt === hello.agentStartedAt ? s.agentRestart : null;
  return { previousStartedAt: restarted ? s.agent!.startedAt : (s.agentRestart?.previousStartedAt ?? null), startedAt: hello.agentStartedAt, tokenChanged: s.tokenRenewed || (s.agentRestart?.tokenChanged ?? false), recoveredSessions: recovered };
}

export function dismissRestartNotice(s: AppState): AppState {
  return s.agentRestart ? { ...s, agentRestart: null, dismissedRestart: s.agentRestart.startedAt } : s;
}

export function selectedDevice(s: Pick<AppState, "devices" | "selectedDeviceId">): ListedDevice | null {
  return s.devices?.devices.find((d) => d.id === s.selectedDeviceId) ?? null;
}

/** The platform of the selected device (Android when none is selected). */
export const selectedPlatform = (s: Pick<AppState, "devices" | "selectedDeviceId">) => selectedDevice(s)?.platform ?? "android";

export const isActive = (c: CaptureStatusInfo) => ACTIVE_SESSION_STATUSES.includes(c.state);

export function activeCaptureFor(capture: CaptureStatus | null, deviceId: string | null): CaptureStatusInfo | null {
  if (!capture || !deviceId) return null;
  return capture.captures.find((c) => c.deviceId === deviceId && isActive(c)) ?? null;
}

/**
 * True while the capture recording this session is still starting: the agent
 * lists it (with its session id) before the session row is written, so reading
 * the session then answers 404.
 */
export function isStartingSession(capture: CaptureStatus | null, sessionId: string | null): boolean {
  return sessionId !== null && (capture?.captures.some((c) => c.sessionId === sessionId && c.state === "starting") ?? false);
}

export function endedCaptureFor(capture: CaptureStatus | null, deviceId: string | null): CaptureStatusInfo | null {
  if (!capture || !deviceId) return null;
  return capture.ended.find((c) => c.deviceId === deviceId) ?? null;
}

/**
 * The device to show when none is chosen yet: one that is capturing, else
 * the first connected one, else the first listed.
 */
export function defaultDevice(s: AppState): string | null {
  const listed = s.devices?.devices ?? [];
  if (s.selectedDeviceId && listed.some((d) => d.id === s.selectedDeviceId)) return s.selectedDeviceId;
  const capturing = s.capture?.captures.find(isActive);
  if (capturing) return capturing.deviceId;
  return listed.find((d) => d.state === "connected")?.id ?? listed[0]?.id ?? s.selectedDeviceId;
}

/**
 * Which session the Live Event Stream follows: the selected device's active
 * capture; otherwise the session already shown; otherwise the most recent one
 * stored (so a reload after stopping still shows the last capture).
 */
export function chooseSession(s: AppState, latestStoredSessionId: string | null): string | null {
  const active = activeCaptureFor(s.capture, s.selectedDeviceId);
  if (active) return active.sessionId;
  return s.stream.sessionId ?? latestStoredSessionId;
}

function withSession(s: AppState, sessionId: string | null): AppState {
  if (s.stream.sessionId === sessionId) return s;
  return { ...s, stream: selectSession(s.stream, sessionId), warnings: [], selectedEventId: null };
}

/** Result of a REST resync, applied before any message buffered while it ran. */
export function applySync(
  s: AppState,
  r: { devices: DeviceListing; capture: CaptureStatus; sessionId: string | null; page: EventPage | null },
): AppState {
  let next: AppState = { ...s, devices: r.devices, capture: r.capture };
  next = { ...next, selectedDeviceId: defaultDevice(next) };
  next = withSession(next, r.sessionId);
  if (r.sessionId && r.page) next = { ...next, stream: applySnapshot(next.stream, r.sessionId, r.page.events, r.page.total) };
  return capped(next);
}

/** Milestone 11: the Live stream keeps at most MAX_LIVE_EVENTS events, never dropping the selected one. */
export function capped(s: AppState): AppState {
  const stream = capStream(s.stream, s.selectedEventId);
  return stream === s.stream ? s : { ...s, stream };
}

/**
 * One WebSocket message. Follows a new capture on the selected device: its
 * first event (or the status that reports it) switches the stream to the new
 * session; the client then re-reads that session over REST.
 */
export function applyMessage(s: AppState, m: AgentMessage): AppState {
  switch (m.type) {
    case "hello":
      return {
        ...s,
        agent: { version: m.payload.agentVersion, startedAt: m.payload.agentStartedAt },
        agentRestart: restartNotice(s, m.payload),
        tokenRenewed: false,
      };
    case "devices.updated": {
      const next = { ...s, devices: m.payload };
      return { ...next, selectedDeviceId: defaultDevice(next) };
    }
    case "capture.status": {
      let next: AppState = { ...s, capture: m.payload };
      next = { ...next, selectedDeviceId: defaultDevice(next) };
      const active = activeCaptureFor(next.capture, next.selectedDeviceId);
      if (active) next = withSession(next, active.sessionId);
      return next;
    }
    case "event.created":
    case "event.updated": {
      const e = m.payload;
      let next = s;
      if (e.sessionId !== s.stream.sessionId && (s.selectedDeviceId === null || e.device.id === s.selectedDeviceId)) {
        // One capture per device: a new session's event on the followed device means a new capture.
        next = withSession({ ...s, selectedDeviceId: e.device.id }, e.sessionId);
      }
      const stream = m.type === "event.created" ? eventsCreated(next.stream, [e]) : eventsUpdated(next.stream, [e]);
      return stream === next.stream ? next : capped({ ...next, stream });
    }
    case "parser.warning":
      if (m.payload.sessionId !== s.stream.sessionId) return s;
      if (s.warnings.some((w) => w.id === m.payload.id)) return s;
      return { ...s, warnings: [m.payload, ...s.warnings].slice(0, MAX_WARNINGS) };
    case "agent.error":
      return { ...s, agentErrors: [{ ...m.payload, at: m.at }, ...s.agentErrors].slice(0, 20) };
    case "rules.updated":
      return { ...s, rulesChangedAt: { ...s.rulesChangedAt, [m.payload.appIdentifier]: `${m.payload.updatedAt}#${m.seq}` } };
    case "sessions.deleted": {
      const gone = (id: string) => m.payload.all || m.payload.ids.includes(id);
      const restart = s.agentRestart && { ...s.agentRestart, recoveredSessions: s.agentRestart.recoveredSessions.filter((r) => !gone(r.sessionId)) };
      const next = { ...s, sessionsChangedAt: `${m.at}#${m.seq}`, agentRestart: restart };
      // The Live stream drops a session that no longer exists; the next resync picks the newest stored one.
      if (s.stream.sessionId && (m.payload.all || m.payload.ids.includes(s.stream.sessionId))) return withSession(next, null);
      return next;
    }
    case "saved.changed":
      return { ...s, savedChangedAt: `${m.at}#${m.seq}` };
    case "sequences.changed":
      return { ...s, sequencesChangedAt: { ...s.sequencesChangedAt, [m.payload.appIdentifier]: `${m.at}#${m.seq}` } };
  }
}

/**
 * Several messages at once (a frame's worth, or what was buffered during a
 * resync). Same result as applying them one by one, but consecutive events of
 * the displayed session are merged in one pass instead of one sort each.
 *
 * `afterSnapshot`: the messages were buffered while a REST snapshot was read
 * and are applied right after it (Milestone 11): `event.created` goes through
 * `eventsReplayed`, so an event the snapshot already counted is not counted twice.
 */
export function applyMessages(s: AppState, ms: readonly AgentMessage[], opts: { afterSnapshot?: boolean } = {}): AppState {
  let state = s;
  let run: NormalizedEvent[] = [];
  let runType: "event.created" | "event.updated" | null = null;
  const flush = () => {
    if (run.length > 0) {
      const created = opts.afterSnapshot ? eventsReplayed : eventsCreated;
      const stream = runType === "event.created" ? created(state.stream, run) : eventsUpdated(state.stream, run);
      if (stream !== state.stream) state = capped({ ...state, stream });
    }
    run = [];
    runType = null;
  };
  for (const m of ms) {
    if ((m.type === "event.created" || m.type === "event.updated") && m.payload.sessionId === state.stream.sessionId) {
      if (runType !== m.type) flush();
      runType = m.type;
      run.push(m.payload);
      continue;
    }
    flush();
    state = applyMessage(state, m);
  }
  flush();
  return state;
}
