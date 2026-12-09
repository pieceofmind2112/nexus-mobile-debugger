/**
 * The Live debugger page (Milestone 7): intro with the capture actions, the
 * hero card, the workbench, and the Change device drawer (`#/devices`).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionDetail } from "@nexus-mobile/event-engine/protocol";
import { packageNameError } from "../../app/actions.ts";
import { PageIntro } from "../../app/App.tsx";
import { useActions, useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { activeCaptureFor, endedCaptureFor, selectedDevice } from "../../app/state.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Banner, Button, IconButton } from "../../components/ui.tsx";
import { DeviceDrawerContent } from "../devices/DeviceManager.tsx";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { findingsFor } from "../qa/model.ts";
import { useRules } from "../qa/useRules.ts";
import { Hero } from "./Hero.tsx";
import { countNeedingAttention } from "./model.ts";
import { Workbench } from "./Workbench.tsx";
import { isSessionActive } from "../sessions/history.ts";
import { SaveRunButton } from "../saved/SavedViews.tsx";

/** The drawer opens by itself once per page load when no device is connected. */
let autoOpened = false;

export function LiveDebugger({ drawerOpen, recentPackages }: { drawerOpen: boolean; recentPackages: () => string[] }) {
  const actions = useActions();
  const stream = useApp((s) => s.stream);
  const capture = useApp((s) => s.capture);
  const deviceId = useApp((s) => s.selectedDeviceId);
  const devices = useApp((s) => s.devices);
  const busy = useApp((s) => s.busy);
  const connection = useApp((s) => s.connection);
  const packageName = useApp((s) => s.packageName);
  const iosMode = useApp((s) => s.iosMode);
  const device = useApp(selectedDevice);
  const active = activeCaptureFor(capture, deviceId);
  const ended = endedCaptureFor(capture, deviceId);
  const [exporting, setExporting] = useState<string | null>(null);

  // Keep the debug-mode state current for the selected, authorized device (shown on the hero).
  useEffect(() => {
    if (deviceId && device?.state === "connected") void actions.refreshDebugMode(deviceId);
  }, [actions, deviceId, device?.state]);

  // No device connected: say so, and open the drawer (once per page load).
  useEffect(() => {
    if (autoOpened || !devices || active) return;
    if (devices.devices.some((d) => d.state === "connected")) return;
    autoOpened = true;
    if (!drawerOpen) window.location.hash = href.devices();
  }, [devices, active, drawerOpen]);

  // The shown session's stored facts (versionName, end time, pauses), re-read when its capture state changes.
  // Not while its capture is starting: the agent has not written the session yet.
  const sessionStarting = active?.state === "starting" && active.sessionId === stream.sessionId;
  const session = useSessionDetail(sessionStarting ? null : stream.sessionId, `${active?.state ?? ""}|${active?.pauses?.length ?? 0}|${ended?.sessionId ?? ""}`);

  // QA: the rules of the app this session captures, applied to every loaded event of the session.
  const app = useMemo(() => stream.byId.values().next().value?.app.packageName ?? active?.packageName ?? session?.app_identifier ?? null, [stream.byId, active?.packageName, session?.app_identifier]);
  const rules = useRules(app);
  const ruleSet = rules.state === "ok" ? rules.data.ruleSet : null;
  const qa = useMemo(() => findingsFor(stream.byId.values(), ruleSet), [stream.byId, ruleSet]);
  const received = useMemo(() => [...stream.byId.values()].map((e) => e.timestamps.received), [stream.byId]);
  const versionName = session?.app_version ?? stream.byId.values().next().value?.app.versionName ?? null;

  // The shown session's stored facts, once read: "Save run…" needs them, and is disabled while it captures.
  const shown = session && session.id === stream.sessionId ? session : null;

  const platform = device?.platform ?? "android";
  const canStart = !!device && device.state === "connected" && !packageNameError(packageName, platform) && !active && !busy && connection.kind === "live";
  const start = () => {
    // The iOS debug relaunch needs its confirmation dialog, which lives in the drawer.
    if (platform === "ios" && iosMode === "launch_debug") window.location.hash = href.devices();
    else void actions.startCapture();
  };

  const captureActions = active ? (
    <>
      {active.state === "paused" ? (
        <Button kind="primary" size="md" icon="play" disabled={busy !== null || connection.kind !== "live"} onClick={() => void actions.resumeCapture(active.deviceId)} title="Restart the collector in the same session; only what is logged from now on is captured">
          {busy === "resume" ? "Resuming…" : "Resume capture"}
        </Button>
      ) : (
        <Button
          kind="primary"
          size="md"
          icon="pause"
          disabled={busy !== null || connection.kind !== "live" || active.state === "stopping" || active.state === "starting"}
          onClick={() => void actions.pauseCapture(active.deviceId)}
          title="Stop the collector without ending the session. Nothing logged while paused is stored."
        >
          {busy === "pause" ? "Pausing…" : "Pause capture"}
        </Button>
      )}
      <Button size="md" icon="stop" disabled={busy === "stop" || active.state === "stopping"} onClick={() => void actions.stopCapture(active.deviceId)} title="End the session and restore the device's settings">
        {busy === "stop" || active.state === "stopping" ? "Stopping…" : "Stop"}
      </Button>
    </>
  ) : (
    <Button kind="primary" size="md" icon="play" disabled={!canStart} onClick={start} title={canStart ? "Start capturing the selected app" : "Choose a connected device and an app in Change device"}>
      {busy === "start" ? "Starting…" : "Start capture"}
    </Button>
  );

  return (
    <>
      <PageIntro
        page="Live debugger"
        description="Watch GA4 events from a connected phone as the app logs them, with the raw log line beside every event."
        actions={
          <>
            {shown && <SaveRunButton session={shown} active={isSessionActive(shown, capture)} size="md" />}
            <Button size="md" icon="download" disabled={!stream.sessionId} onClick={() => stream.sessionId && setExporting(stream.sessionId)} title="Export this session as a file (JSON or CSV, with optional redaction)">
              Export session
            </Button>
            {captureActions}
          </>
        }
      />
      <LiveBanners />
      <Hero
        device={device}
        active={active}
        ended={ended}
        session={shown}
        events={{ received, total: stream.byId.size + stream.notLoaded }}
        needAttention={countNeedingAttention(qa)}
        versionName={versionName}
        onStart={start}
        canStart={canStart}
      />
      <Workbench
        active={active}
        app={app}
        qa={qa}
        rules={
          rules.state === "ok"
            ? { state: "ok", stored: rules.data.stored, revision: rules.data.revision, appIdentifier: rules.data.ruleSet.appIdentifier }
            : rules.state === "error"
              ? { state: "error", message: rules.message }
              : { state: "loading" }
        }
      />
      {drawerOpen && <DeviceDrawer recentPackages={recentPackages} />}
      {exporting && <ExportDialog source={{ kind: "session", sessionId: exporting }} onClose={() => setExporting(null)} />}
    </>
  );
}

function useSessionDetail(sessionId: string | null, refreshKey: string): SessionDetail | null {
  const api = useApi();
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    api.session(sessionId).then(
      (r) => live && setDetail(r.session),
      () => live && setDetail(null),
    );
    return () => {
      live = false;
    };
  }, [api, sessionId, refreshKey]);
  return detail && detail.id === sessionId ? detail : null;
}

/** Action failures, the last stop, and parser warnings for the shown session. None of these is dropped. */
function LiveBanners() {
  const actions = useActions();
  const actionError = useApp((s) => s.actionError);
  const lastStop = useApp((s) => s.lastStop);
  const warnings = useApp((s) => s.warnings);
  const [stopSeen, setStopSeen] = useState<string | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [warningsSeen, setWarningsSeen] = useState(0);
  const items = [];
  if (actionError) {
    items.push(
      <Banner key="err" tone="error" actions={<Button onClick={actions.dismissError}>Dismiss</Button>}>
        <p>
          <strong>{actionError.action} failed</strong> <span className="font-mono text-[11px] text-error">{actionError.code}</span>
        </p>
        <p className="mt-0.5 break-words text-sub">{actionError.message}</p>
      </Banner>,
    );
  }
  if (lastStop && stopSeen !== lastStop.sessionId) {
    const t = lastStop.logTags;
    const tone = t.notApplicable || t.restored || t.keptVerbose ? "ok" : t.cleanupPending ? "warn" : "error";
    items.push(
      <Banner
        key="stop"
        tone={tone}
        icon="stop"
        actions={
          <>
            <a href={href.devices()} className="text-[12px] font-medium text-accent-ink hover:underline">
              Details
            </a>
            <Button onClick={() => setStopSeen(lastStop.sessionId)}>Dismiss</Button>
          </>
        }
      >
        Capture stopped ({lastStop.status}, {lastStop.reason}).{" "}
        {t.notApplicable
          ? "Nothing to restore: an iOS capture changes no setting on the iPhone."
          : t.keptVerbose
            ? "Log tags left on: they were on before this capture (Details has the commands to empty them)."
            : t.restored
            ? "Log tags restored."
            : t.cleanupPending
              ? "Log tag restore pending: it runs when the device reconnects."
              : "Log tags NOT restored: see Details for the commands."}
        {lastStop.debugMode.enabled && <> Debug mode is still ON ({lastStop.debugMode.value}).</>}
      </Banner>,
    );
  }
  const newWarnings = warnings.length - warningsSeen;
  if (warnings.length > 0 && newWarnings > 0) {
    items.push(
      <Banner
        key="warn"
        tone="warn"
        actions={
          <>
            <Button kind="ghost" aria-expanded={warningsOpen} onClick={() => setWarningsOpen((x) => !x)}>
              {warningsOpen ? "Hide" : "Show"}
            </Button>
            <IconButton icon="close" label="Dismiss parser warnings (the drawer's capture details keep them)" onClick={() => setWarningsSeen(warnings.length)} />
          </>
        }
      >
        <p className="font-medium">
          {warnings.length} parser warning{warnings.length === 1 ? "" : "s"} in this session
        </p>
        {warningsOpen && (
          <ul className="nx-scroll mt-1.5 flex max-h-48 flex-col gap-1 overflow-y-auto">
            {warnings.map((w) => (
              <li key={w.id} className="text-[12px]">
                <Badge tone={w.severity === "error" ? "error" : "warn"}>{w.code}</Badge> <span className="text-ink">{w.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Banner>,
    );
  }
  if (items.length === 0) return null;
  return <div className="mb-4 flex flex-col gap-2">{items}</div>;
}

/** Change device: a modal side drawer. Closing returns to `#/live`. */
function DeviceDrawer({ recentPackages }: { recentPackages: () => string[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const close = () => {
    window.location.hash = href.live();
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby="device-drawer-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
      className="m-0 ml-auto h-full max-h-none w-[min(600px,100vw)] max-w-none border-0 border-l border-line bg-bg p-0 text-ink shadow-pop backdrop:bg-[#0a122b88] backdrop:backdrop-blur-[3px]"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-line bg-surface px-5 py-3.5">
          <div>
            <h2 id="device-drawer-title" className="flex items-center gap-2 text-[18px] font-semibold tracking-[-0.5px]">
              <Icon name="phone" size={18} className="text-accent-ink" /> Change device
            </h2>
            <p className="text-[12.5px] text-sub">Device, app, readiness and debug mode.</p>
          </div>
          <IconButton icon="close" label="Close Change device" onClick={close} autoFocus />
        </header>
        <div className="nx-scroll min-h-0 flex-1 overflow-y-auto p-5">
          <DeviceDrawerContent recentPackages={recentPackages} />
        </div>
      </div>
    </dialog>
  );
}
