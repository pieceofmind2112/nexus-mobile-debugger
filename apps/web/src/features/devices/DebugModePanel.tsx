/**
 * Firebase debug mode: an explicit opt-in on both platforms.
 *
 * Android: a device property, read and shown at all times; enabling requires
 * the agent's description and an acknowledgement in a dialog.
 *
 * iOS: a launch argument. There is no setting to read, so the state shown is
 * what the SDK printed in the log. Relaunching with -FIRDebugEnabled (or once
 * with -FIRDebugDisabled) terminates the app; only the dialogs send the
 * acknowledgements.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isIosDebugStatus, type DebugModeStatus, type IosDebugModeStatus, type IosObservedDebug } from "@ga4md/event-engine/protocol";
import { packageNameError } from "../../app/actions.ts";
import { useActions, useApp } from "../../app/context.tsx";
import { activeCaptureFor } from "../../app/state.ts";
import { Badge, Button, CommandLine, Panel } from "../../components/ui.tsx";

/** The three facts the UI must state plainly for iOS (shown wherever iOS debug mode comes up). */
export const IOS_DEBUG_FACTS = [
  "iOS events appear ONLY while the app is in Firebase debug mode.",
  "Debug mode sends debug_mode events to the app's PRODUCTION GA4 property (DebugView, and the BigQuery export).",
  "On Firebase iOS SDK 12.12.0, -FIRDebugDisabled turns it off for that one launch only: the next plain launch is back in debug mode.",
] as const;

export function IosDebugFacts() {
  return (
    <div role="note" className="rounded border border-amber-900 bg-amber-950/40 px-3 py-2 text-amber-200">
      <ul className="list-disc pl-4">
        {IOS_DEBUG_FACTS.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
    </div>
  );
}

export function DebugModePanel() {
  const actions = useActions();
  const deviceId = useApp((s) => s.selectedDeviceId);
  const devices = useApp((s) => s.devices);
  const debugMode = useApp((s) => s.debugMode);
  const device = devices?.devices.find((d) => d.id === deviceId);
  const dm = debugMode?.deviceId === deviceId ? debugMode : null;
  const authorized = device?.state === "connected";
  const ios = device?.platform === "ios";

  return (
    <Panel
      title={ios ? "Firebase debug mode (iOS: required)" : "Firebase debug mode"}
      actions={
        authorized && (
          <Button kind="ghost" onClick={() => void actions.refreshDebugMode()}>
            Refresh
          </Button>
        )
      }
    >
      {ios && <IosDebugFacts />}
      {!authorized ? (
        <p className={`text-neutral-500 ${ios ? "mt-2" : ""}`}>Shown once {ios ? "a trusted iPhone" : "an authorized device"} is selected.</p>
      ) : dm?.error ? (
        <p className="mt-2 text-amber-300">Could not read the debug-mode state: {dm.error}</p>
      ) : !dm?.status ? (
        <p className="mt-2 text-neutral-500">Checking…</p>
      ) : isIosDebugStatus(dm.status) ? (
        <IosDebugBody status={dm.status} />
      ) : (
        <AndroidDebugBody status={dm.status} />
      )}
    </Panel>
  );
}

// --- Android -------------------------------------------------------------------------

function AndroidDebugBody({ status }: { status: DebugModeStatus }) {
  const actions = useActions();
  const packageName = useApp((s) => s.packageName.trim());
  const busy = useApp((s) => s.busy);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {status.enabledFor ? <Badge tone="warn">ON for {status.enabledFor}</Badge> : <Badge>off</Badge>}
        <span className="font-mono text-[11px] text-neutral-500">
          {status.property} = {JSON.stringify(status.value)}
        </span>
      </div>
      {status.enabledFor ? (
        <>
          <p className="text-amber-200">
            debug_mode events from {status.enabledFor} are going to its <strong>production</strong> GA4 property and still land in the BigQuery export. It stays on until it
            is disabled.
          </p>
          <div>
            <Button kind="danger" disabled={busy !== null} onClick={() => void actions.disableDebugMode()}>
              {busy === "debug_disable" ? "Disabling…" : "Disable debug mode"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-neutral-400">Not needed for capture: verbose logging already shows every event in real time. Leave it off unless you need typed upload dumps quickly.</p>
          <div>
            <Button disabled={busy !== null || !!packageNameError(packageName)} onClick={() => setConfirming(true)}>
              Enable debug mode…
            </Button>
          </div>
        </>
      )}
      {confirming && (
        <AckDialog
          title={`Enable Firebase debug mode for ${packageName}?`}
          confirmLabel="Enable debug mode"
          acks={["I understand that this sends debug_mode events to the production GA4 property and BigQuery export until I disable it."]}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void actions.enableDebugMode(true);
          }}
        >
          <p className="leading-relaxed text-neutral-300">{status.description}</p>
          <div className="rounded border border-amber-900 bg-amber-950/40 px-3 py-2 text-amber-200">
            If {packageName} is a production build, its debug_mode events go to the <strong>production</strong> GA4 property and still land in the BigQuery export.
          </div>
          <div className="flex flex-col gap-1 text-[12px] text-neutral-400">
            The agent runs:
            <CommandLine command={`adb shell setprop debug.firebase.analytics.app ${packageName}`} />
            To turn it off later:
            <CommandLine command="adb shell setprop debug.firebase.analytics.app .none." />
          </div>
        </AckDialog>
      )}
    </div>
  );
}

// --- iOS -----------------------------------------------------------------------------

export function observedBadge(o: IosObservedDebug | null) {
  if (!o || o.state === "unknown") return <Badge title={o?.detail}>not seen yet</Badge>;
  return o.state === "on" ? (
    <Badge tone="warn" title={o.detail}>ON{o.pid !== null ? ` (pid ${o.pid})` : ""}</Badge>
  ) : (
    <Badge tone="error" title={o.detail}>off{o.pid !== null ? ` (pid ${o.pid})` : ""}: no events</Badge>
  );
}

function IosDebugBody({ status }: { status: IosDebugModeStatus }) {
  const actions = useActions();
  const deviceId = useApp((s) => s.selectedDeviceId);
  const capture = useApp((s) => s.capture);
  const typed = useApp((s) => s.packageName.trim());
  const busy = useApp((s) => s.busy);
  const [dialog, setDialog] = useState<null | "enable" | "disable">(null);
  const active = activeCaptureFor(capture, deviceId);
  const bundleId = active?.packageName ?? typed;
  const bundleError = packageNameError(bundleId, "ios");
  // The running capture's view is the freshest; otherwise what the agent last saw for this bundle id.
  const observed = active?.ios?.debug ?? (status.bundleId === bundleId ? status.observed : null);
  const blocked = bundleError ?? (status.canLaunch ? null : status.cannotLaunchReason);
  const cmd = (list: string[]) => list.map((c) => c.replace("<bundle-id>", bundleId || "<bundle-id>"));

  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-neutral-400">{bundleId || "(no bundle ID)"}:</span>
        {observedBadge(observed)}
      </div>
      <p className="text-[12px] text-neutral-400">{observed?.detail ?? status.observed.detail}</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy !== null || !!blocked} onClick={() => setDialog("enable")}>
          {busy === "debug_enable" ? "Relaunching…" : "Relaunch with debug mode…"}
        </Button>
        <Button disabled={busy !== null || !!blocked} onClick={() => setDialog("disable")}>
          {busy === "debug_disable" ? "Relaunching…" : "Launch once with debug off…"}
        </Button>
      </div>
      {blocked && <p className="text-[12px] text-amber-300">{blocked}</p>}
      {!active && (
        <p className="text-[12px] text-neutral-500">
          Start a capture first to see the effect: the state above comes only from the log.
        </p>
      )}
      {dialog === "enable" && (
        <AckDialog
          title={`Relaunch ${bundleId} with Firebase debug mode?`}
          confirmLabel="Relaunch with debug mode"
          acks={[
            "I understand that debug mode sends debug_mode events to the PRODUCTION GA4 property, and that it stays on in the app after this launch.",
            `I understand that this terminates ${bundleId} if it is running and launches it again.`,
          ]}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            void actions.iosRelaunchWithDebug({ acknowledgeProductionImpact: true, acknowledgeRelaunch: true });
          }}
        >
          <IosDebugFacts />
          <p className="leading-relaxed text-neutral-300">{status.description}</p>
          <div className="flex flex-col gap-1 text-[12px] text-neutral-400">
            The agent runs:
            {cmd(status.commands.enable).map((c) => (
              <CommandLine key={c} command={c} />
            ))}
          </div>
        </AckDialog>
      )}
      {dialog === "disable" && (
        <AckDialog
          title={`Launch ${bundleId} once with debug off?`}
          confirmLabel="Launch once with debug off"
          acks={[`I understand that this terminates ${bundleId} if it is running, and that the next plain launch is back in debug mode (SDK 12.12.0).`]}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            void actions.iosLaunchOnceDebugOff({ acknowledgeRelaunch: true });
          }}
        >
          <p className="leading-relaxed text-neutral-300">
            This launch logs no Firebase Analytics events at all, so a capture shows nothing from it. The agent cannot turn debug mode off permanently.
          </p>
          <div className="flex flex-col gap-1 text-[12px] text-neutral-400">
            The agent runs:
            {cmd(status.commands.disableOnce).map((c) => (
              <CommandLine key={c} command={c} />
            ))}
          </div>
        </AckDialog>
      )}
    </div>
  );
}

// --- shared --------------------------------------------------------------------------

/** A modal that enables its confirm button only once every acknowledgement is ticked. */
export function AckDialog(props: { title: string; confirmLabel: string; acks: string[]; children: ReactNode; onCancel: () => void; onConfirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ticked, setTicked] = useState<boolean[]>(() => props.acks.map(() => false));
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        props.onCancel();
      }}
      className="m-auto max-w-lg rounded-lg border border-amber-800 bg-neutral-900 p-0 text-neutral-200 backdrop:bg-black/70"
    >
      <div className="flex flex-col gap-3 p-4">
        <h2 id={titleId} className="text-base font-semibold text-amber-200">
          {props.title}
        </h2>
        {props.children}
        {props.acks.map((a, i) => (
          <label key={a} className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 accent-amber-500"
              checked={ticked[i]}
              onChange={(e) => setTicked((t) => t.map((v, j) => (j === i ? e.target.checked : v)))}
            />
            <span>{a}</span>
          </label>
        ))}
        <div className="flex justify-end gap-2">
          <Button autoFocus onClick={props.onCancel}>
            Cancel
          </Button>
          <Button kind="danger" disabled={!ticked.every(Boolean)} onClick={props.onConfirm}>
            {props.confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
