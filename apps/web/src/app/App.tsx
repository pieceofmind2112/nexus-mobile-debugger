import { useEffect, useSyncExternalStore } from "react";
import { Badge, Button } from "../components/ui.tsx";
import { DeviceManager } from "../features/devices/DeviceManager.tsx";
import { LiveEvents } from "../features/live-events/LiveEvents.tsx";
import { useActions, useApp, useRuntime } from "./context.tsx";
import { activeCaptureFor, endedCaptureFor, type Connection } from "./state.ts";

type Route = "devices" | "live";

const NAV: Array<{ route: Route | null; label: string; note?: string }> = [
  { route: "devices", label: "Devices" },
  { route: "live", label: "Live Events" },
  { route: null, label: "Sessions", note: "Milestone 3" },
  { route: null, label: "QA Rules", note: "Milestone 4" },
  { route: null, label: "Exports", note: "Later" },
];

function readRoute(): Route {
  return window.location.hash === "#/live" ? "live" : "devices";
}

function useRoute(): Route {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener("hashchange", cb);
      return () => window.removeEventListener("hashchange", cb);
    },
    readRoute,
  );
}

export function App({ recentPackages }: { recentPackages: () => string[] }) {
  const route = useRoute();
  return (
    <div className="flex h-full flex-col">
      <Header />
      <ConnectionBanner />
      <div className="flex min-h-0 flex-1">
        <nav className="w-44 shrink-0 border-r border-neutral-800 bg-neutral-950 py-2" aria-label="Main">
          {NAV.map((n) =>
            n.route ? (
              <a
                key={n.label}
                href={`#/${n.route}`}
                aria-current={route === n.route ? "page" : undefined}
                className={`block px-4 py-1.5 text-[13px] ${route === n.route ? "bg-neutral-800/70 text-white" : "text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200"}`}
              >
                {n.label}
              </a>
            ) : (
              <span key={n.label} className="flex items-center justify-between px-4 py-1.5 text-[13px] text-neutral-600" title={`Not built yet (${n.note})`}>
                {n.label}
                <span className="text-[10px]">{n.note}</span>
              </span>
            ),
          )}
        </nav>
        <main className="min-w-0 flex-1 overflow-hidden">{route === "live" ? <LiveEvents /> : <DeviceManager recentPackages={recentPackages} />}</main>
      </div>
    </div>
  );
}

function Header() {
  const actions = useActions();
  const devices = useApp((s) => s.devices);
  const deviceId = useApp((s) => s.selectedDeviceId);
  const capture = useApp((s) => s.capture);
  const busy = useApp((s) => s.busy);
  const debugMode = useApp((s) => s.debugMode);
  const device = devices?.devices.find((d) => d.id === deviceId);
  const active = activeCaptureFor(capture, deviceId);
  const ended = endedCaptureFor(capture, deviceId);
  const dm = debugMode?.deviceId === deviceId ? debugMode.status : null;

  // Keep the always-visible debug-mode state current for the selected, authorized device.
  useEffect(() => {
    if (deviceId && device?.state === "connected") void actions.refreshDebugMode(deviceId);
  }, [actions, deviceId, device?.state]);

  return (
    <header className="flex h-11 shrink-0 items-center gap-4 border-b border-neutral-800 bg-neutral-900 px-4">
      <span className="font-semibold tracking-wide text-neutral-100">GA4 Mobile Debugger</span>
      <span className="text-neutral-500">
        Device: <span className="text-neutral-200">{device ? (device.model ?? device.id) : "none"}</span>
      </span>
      <span className="flex items-center gap-1.5 text-neutral-500">
        Capture: <CaptureBadge state={active?.state ?? (ended?.state === "failed" ? "failed" : null)} />
      </span>
      <span className="flex items-center gap-1.5 text-neutral-500">
        Debug mode:{" "}
        {dm ? (
          dm.enabledFor ? (
            <Badge tone="warn" title={dm.description}>ON for {dm.enabledFor}</Badge>
          ) : (
            <Badge>off</Badge>
          )
        ) : (
          <Badge>unknown</Badge>
        )}
      </span>
      <div className="ml-auto flex items-center gap-3">
        <ConnectionBadge />
        {active && (
          <Button kind="danger" disabled={busy === "stop" || active.state === "stopping"} onClick={() => void actions.stopCapture(active.deviceId)}>
            {busy === "stop" || active.state === "stopping" ? "Stopping…" : "Stop capture"}
          </Button>
        )}
      </div>
    </header>
  );
}

export function CaptureBadge({ state }: { state: string | null }) {
  switch (state) {
    case "running":
      return <Badge tone="live">LIVE</Badge>;
    case "starting":
      return <Badge tone="info">starting</Badge>;
    case "restarting":
      return <Badge tone="warn">restarting</Badge>;
    case "device_disconnected":
      return <Badge tone="warn">device disconnected</Badge>;
    case "stopping":
      return <Badge tone="info">stopping</Badge>;
    case "failed":
      return <Badge tone="error">failed</Badge>;
    case "stopped":
      return <Badge>stopped</Badge>;
    case "aborted":
      return <Badge tone="warn">aborted</Badge>;
    default:
      return <Badge>idle</Badge>;
  }
}

function connectionLabel(c: Connection): { tone: "ok" | "warn" | "error" | "info"; text: string } {
  switch (c.kind) {
    case "live":
      return { tone: "ok", text: "Agent connected" };
    case "syncing":
      return { tone: "info", text: "Syncing…" };
    case "connecting":
      return { tone: "info", text: c.attempt ? `Reconnecting (${c.attempt})…` : "Connecting…" };
    case "waiting":
      return { tone: "warn", text: c.agentReachable ? "Reconnecting…" : "Agent offline" };
    case "auth_failed":
      return { tone: "error", text: "Token refused" };
    case "protocol_mismatch":
      return { tone: "error", text: "Version mismatch" };
  }
}

function ConnectionBadge() {
  const c = useApp((s) => s.connection);
  const { tone, text } = connectionLabel(c);
  return <Badge tone={tone}>{text}</Badge>;
}

function ConnectionBanner() {
  const c = useApp((s) => s.connection);
  const { client } = useRuntime();
  if (c.kind === "auth_failed" || c.kind === "protocol_mismatch") {
    return (
      <div role="alert" className="flex items-center gap-3 border-b border-red-900 bg-red-950/60 px-4 py-2 text-red-200">
        <span className="flex-1">{c.message}</span>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    );
  }
  if (c.kind === "waiting") {
    return (
      <div role="status" className="flex items-center gap-3 border-b border-amber-900/60 bg-amber-950/40 px-4 py-2 text-amber-200">
        <span className="flex-1">
          {c.reason} Retrying automatically.{" "}
          {c.agentReachable
            ? "The agent keeps capturing and storing events; this page catches up when it reconnects."
            : "Nothing is captured while the agent is not running."}
        </span>
        <Button onClick={() => client.reconnectNow()}>Retry now</Button>
      </div>
    );
  }
  return null;
}
