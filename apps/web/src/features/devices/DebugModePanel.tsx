/**
 * Firebase debug mode: an explicit opt-in. The current state is always shown;
 * enabling requires reading the agent's DEBUG_MODE_DESCRIPTION and ticking an
 * acknowledgement in a dialog. Only that dialog sends acknowledgeProductionImpact.
 */
import { useEffect, useId, useRef, useState } from "react";
import { packageNameError } from "../../app/actions.ts";
import { useActions, useApp } from "../../app/context.tsx";
import { Badge, Button, CommandLine, Panel } from "../../components/ui.tsx";

export function DebugModePanel() {
  const actions = useActions();
  const deviceId = useApp((s) => s.selectedDeviceId);
  const devices = useApp((s) => s.devices);
  const debugMode = useApp((s) => s.debugMode);
  const packageName = useApp((s) => s.packageName.trim());
  const busy = useApp((s) => s.busy);
  const [confirming, setConfirming] = useState(false);
  const device = devices?.devices.find((d) => d.id === deviceId);
  const dm = debugMode?.deviceId === deviceId ? debugMode : null;
  const status = dm?.status ?? null;
  const authorized = device?.state === "connected";

  return (
    <Panel
      title="Firebase debug mode"
      actions={
        authorized && (
          <Button kind="ghost" onClick={() => void actions.refreshDebugMode()}>
            Refresh
          </Button>
        )
      }
    >
      {!authorized ? (
        <p className="text-neutral-500">Shown once an authorized device is selected.</p>
      ) : dm?.error ? (
        <p className="text-amber-300">Could not read the debug-mode property: {dm.error}</p>
      ) : !status ? (
        <p className="text-neutral-500">Checking…</p>
      ) : (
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
                debug_mode events from {status.enabledFor} are going to its <strong>production</strong> GA4 property and still land in the BigQuery export. It stays on
                until it is disabled.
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
        </div>
      )}
      {confirming && status && (
        <ConfirmDialog
          description={status.description}
          packageName={packageName}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void actions.enableDebugMode(true);
          }}
        />
      )}
    </Panel>
  );
}

function ConfirmDialog({ description, packageName, onCancel, onConfirm }: { description: string; packageName: string; onCancel: () => void; onConfirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ack, setAck] = useState(false);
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
        onCancel();
      }}
      className="m-auto max-w-lg rounded-lg border border-amber-800 bg-neutral-900 p-0 text-neutral-200 backdrop:bg-black/70"
    >
      <div className="flex flex-col gap-3 p-4">
        <h2 id={titleId} className="text-base font-semibold text-amber-200">
          Enable Firebase debug mode for {packageName}?
        </h2>
        <p className="leading-relaxed text-neutral-300">{description}</p>
        <div className="rounded border border-amber-900 bg-amber-950/40 px-3 py-2 text-amber-200">
          If {packageName} is a production build, its debug_mode events go to the <strong>production</strong> GA4 property and still land in the BigQuery export.
        </div>
        <div className="flex flex-col gap-1 text-[12px] text-neutral-400">
          The agent runs:
          <CommandLine command={`adb shell setprop debug.firebase.analytics.app ${packageName}`} />
          To turn it off later:
          <CommandLine command="adb shell setprop debug.firebase.analytics.app .none." />
        </div>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 accent-amber-500" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I understand that this sends debug_mode events to the production GA4 property and BigQuery export until I disable it.</span>
        </label>
        <div className="flex justify-end gap-2">
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="danger" disabled={!ack} onClick={onConfirm}>
            Enable debug mode
          </Button>
        </div>
      </div>
    </dialog>
  );
}
