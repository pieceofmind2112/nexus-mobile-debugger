import { useId, useMemo, useState } from "react";
import type { ListedDevice } from "@ga4md/event-engine/protocol";
import { appIdLabel, packageNameError } from "../../app/actions.ts";
import { CaptureBadge } from "../../app/App.tsx";
import { useActions, useApp, useRuntime } from "../../app/context.tsx";
import { activeCaptureFor, endedCaptureFor } from "../../app/state.ts";
import { Badge, Button, CommandLine, Panel } from "../../components/ui.tsx";
import { useStore } from "../../lib/store.ts";
import { AckDialog, DebugModePanel, IosDebugFacts, observedBadge } from "./DebugModePanel.tsx";
import { readiness, type Problem, type StepState } from "./readiness.ts";

export function DeviceManager({ recentPackages }: { recentPackages: () => string[] }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <DeviceList />
          <CapturePanel recentPackages={recentPackages} />
          <DebugModePanel />
        </div>
        <div className="flex flex-col gap-4">
          <ReadinessPanel />
          <Problems />
          <CaptureDetails />
        </div>
      </div>
    </div>
  );
}

function DeviceList() {
  const actions = useActions();
  const devices = useApp((s) => s.devices);
  const selected = useApp((s) => s.selectedDeviceId);
  const capture = useApp((s) => s.capture);
  return (
    <Panel title="Devices">
      {!devices ? (
        <p className="text-neutral-500">Waiting for the agent…</p>
      ) : devices.devices.length === 0 ? (
        <p className="text-neutral-400">{devices.message ?? "No device connected."}</p>
      ) : (
        <ul className="flex flex-col gap-1" role="radiogroup" aria-label="Device">
          {devices.devices.map((d) => {
            const active = activeCaptureFor(capture, d.id);
            return (
              <li key={d.id}>
                <label
                  className={`flex cursor-pointer items-center gap-3 rounded border px-3 py-2 ${selected === d.id ? "border-sky-700 bg-sky-950/30" : "border-neutral-800 hover:bg-neutral-800/40"}`}
                >
                  <input type="radio" name="device" className="accent-sky-500" checked={selected === d.id} onChange={() => actions.selectDevice(d.id)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-neutral-100">{d.model ?? "Unknown model"}</span>
                      <Badge tone={d.platform === "ios" ? "info" : "neutral"}>{d.platform === "ios" ? "iOS" : "Android"}</Badge>
                      {d.osVersion && <span className="text-neutral-500">{d.osVersion}</span>}
                    </div>
                    <div className="font-mono text-[11px] text-neutral-500">{d.id}</div>
                    {d.platform === "ios" && d.ios && <IosDeviceFacts d={d} />}
                  </div>
                  <DeviceStateBadge device={d} />
                  {active && <CaptureBadge state={active.state} />}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-col gap-0.5 border-t border-neutral-800 pt-2 text-[11px] text-neutral-600">
        {devices?.adb.available ? (
          <div>
            adb {devices.adb.version} · <span className="font-mono">{devices.adb.path}</span>
          </div>
        ) : (
          devices && <div>adb: not found (Android only)</div>
        )}
        {devices?.ios &&
          (devices.ios.status === "tools_missing" ? (
            <div>iOS: libimobiledevice not found (brew install libimobiledevice)</div>
          ) : (
            <>
              <div>
                idevicesyslog {devices.ios.tools.version ?? "?"} · <span className="font-mono">{devices.ios.tools.idevicesyslog}</span>
              </div>
              <div title={devices.ios.devicectl.explanation}>
                {devices.ios.devicectl.available ? (
                  <>
                    devicectl {devices.ios.devicectl.version}
                    {devices.ios.devicectl.developerDir && (
                      <>
                        {" "}
                        · DEVELOPER_DIR=<span className="font-mono">{devices.ios.devicectl.developerDir}</span> (agent's own commands; xcode-select unchanged)
                      </>
                    )}
                  </>
                ) : (
                  "devicectl: not available (pids cannot be tied to apps; no relaunch)"
                )}
              </div>
            </>
          ))}
      </div>
    </Panel>
  );
}

function DeviceStateBadge({ device: d }: { device: ListedDevice }) {
  if (d.platform === "ios") {
    if (d.state === "connected") return <Badge tone="ok" title={d.ios?.trustDetail}>trusted</Badge>;
    if (d.state === "unauthorized") return <Badge tone="error" title={d.ios?.trustDetail}>not trusted</Badge>;
    return <Badge tone="warn" title={d.rawState}>trust unknown</Badge>;
  }
  if (d.state === "connected") return <Badge tone="ok">authorized</Badge>;
  if (d.state === "unauthorized") return <Badge tone="error">unauthorized</Badge>;
  if (d.state === "offline") return <Badge tone="error">offline</Badge>;
  return <Badge tone="warn" title={d.rawState}>{d.rawState || "unknown"}</Badge>;
}

function IosDeviceFacts({ d }: { d: ListedDevice }) {
  const x = d.ios!;
  return (
    <div className="mt-0.5 flex flex-wrap gap-1.5 text-[11px]">
      <span className="text-neutral-500">Developer Mode:</span>
      <span className={x.developerMode === "enabled" ? "text-emerald-300" : x.developerMode === "disabled" ? "text-amber-300" : "text-neutral-400"}>
        {x.developerMode === "unknown" ? "unknown (needs devicectl)" : x.developerMode}
      </span>
      {x.pairingState && <span className="text-neutral-500">· devicectl pairing: {x.pairingState}</span>}
    </div>
  );
}

function CapturePanel({ recentPackages }: { recentPackages: () => string[] }) {
  const actions = useActions();
  const deviceId = useApp((s) => s.selectedDeviceId);
  const devices = useApp((s) => s.devices);
  const capture = useApp((s) => s.capture);
  const packageName = useApp((s) => s.packageName);
  const relaunch = useApp((s) => s.relaunch);
  const busy = useApp((s) => s.busy);
  const actionError = useApp((s) => s.actionError);
  const lastStop = useApp((s) => s.lastStop);
  const connection = useApp((s) => s.connection);
  const [touched, setTouched] = useState(false);
  const inputId = useId();
  const listId = useId();
  const iosMode = useApp((s) => s.iosMode);
  const [confirmLaunch, setConfirmLaunch] = useState(false);
  const device = devices?.devices.find((d) => d.id === deviceId);
  const platform = device?.platform ?? "android";
  const ios = platform === "ios";
  const active = activeCaptureFor(capture, deviceId);
  const pkgError = packageNameError(packageName, platform);
  const canStart = !!device && device.state === "connected" && !pkgError && !active && !busy && connection.kind === "live";
  const recent = useMemo(() => recentPackages(), [recentPackages]);
  const submit = () => {
    if (!canStart) return;
    if (ios && iosMode === "launch_debug") setConfirmLaunch(true);
    else void actions.startCapture();
  };

  return (
    <Panel title="Capture">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          submit();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={inputId} className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
            {appIdLabel(platform)}
          </label>
          <input
            id={inputId}
            list={listId}
            value={active?.packageName ?? packageName}
            disabled={!!active}
            spellCheck={false}
            autoComplete="off"
            placeholder="com.example.app"
            onChange={(e) => actions.setPackageName(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={touched && !!pkgError}
            className="rounded border border-neutral-700 bg-neutral-950 px-2 py-1.5 font-mono text-[13px] text-neutral-100 placeholder:text-neutral-600 disabled:opacity-60"
          />
          <datalist id={listId}>
            {recent.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          {touched && pkgError && !active && <span className="text-[12px] text-red-300">{pkgError}</span>}
        </div>
        {ios ? (
          <IosModeChoice disabled={!!active} />
        ) : (
          <>
            <label className="flex items-start gap-2 text-neutral-300">
              <input type="checkbox" className="mt-0.5 accent-sky-500" checked={relaunch} disabled={!!active} onChange={(e) => actions.setRelaunch(e.target.checked)} />
              <span>
                Force-stop and relaunch the app when capture starts
                <span className="block text-[12px] text-neutral-500">
                  Needed to attribute events to the app from its first line. <strong className="text-amber-300">Keep the phone unlocked</strong>: a relaunch on a locked screen is paused and its startup events are not logged.
                </span>
              </span>
            </label>
            <p className="text-[12px] text-neutral-500">
              Capture sets the FA and FA-SVC log tags to VERBOSE and restores them on stop. It does not turn on Firebase debug mode.
            </p>
          </>
        )}
        <div className="flex items-center gap-2">
          {active ? (
            <Button kind="danger" disabled={busy === "stop" || active.state === "stopping"} onClick={() => void actions.stopCapture(active.deviceId)}>
              {busy === "stop" || active.state === "stopping" ? "Stopping…" : "Stop capture"}
            </Button>
          ) : (
            <Button kind="primary" type="submit" disabled={!canStart}>
              {busy === "start" ? "Starting…" : ios && iosMode === "launch_debug" ? "Start capture and relaunch…" : "Start capture"}
            </Button>
          )}
          {active && (
            <a href="#/live" className="text-[12px] text-sky-400 hover:underline">
              Open Live Events →
            </a>
          )}
        </div>
      </form>
      {actionError && (
        <div role="alert" className="mt-3 rounded border border-red-900 bg-red-950/40 px-3 py-2 text-red-200">
          <div className="flex items-start justify-between gap-2">
            <span>
              <strong>{actionError.action} failed</strong> <span className="font-mono text-[11px] text-red-400">{actionError.code}</span>
            </span>
            <button type="button" className="text-[11px] text-red-400 hover:text-red-200" onClick={actions.dismissError}>
              dismiss
            </button>
          </div>
          <p className="mt-1 break-words">{actionError.message}</p>
        </div>
      )}
      {lastStop && <StopReportView />}
      {confirmLaunch && (
        <AckDialog
          title={`Start capture and relaunch ${packageName.trim()} with debug mode?`}
          confirmLabel="Start and relaunch"
          acks={[
            "I understand that debug mode sends debug_mode events to the PRODUCTION GA4 property, and that it stays on in the app after this capture.",
            `I understand that this terminates ${packageName.trim()} if it is running and launches it again.`,
          ]}
          onCancel={() => setConfirmLaunch(false)}
          onConfirm={() => {
            setConfirmLaunch(false);
            void actions.startCapture(true);
          }}
        >
          <IosDebugFacts />
          <p className="text-neutral-300">
            The agent starts idevicesyslog first, then runs <span className="font-mono">devicectl device process launch --terminate-existing … -- -FIRDebugEnabled</span>. Keep the iPhone
            unlocked.
          </p>
        </AckDialog>
      )}
    </Panel>
  );
}

function IosModeChoice({ disabled }: { disabled: boolean }) {
  const actions = useActions();
  const mode = useApp((s) => s.iosMode);
  const name = useId();
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">iOS capture mode</legend>
      <label className="flex items-start gap-2 text-neutral-300">
        <input type="radio" name={name} className="mt-0.5 accent-sky-500" checked={mode === "stream"} onChange={() => actions.setIosMode("stream")} />
        <span>
          Stream only (default)
          <span className="block text-[12px] text-neutral-500">
            Reads the iPhone's log; changes nothing on the phone and does not relaunch the app. Events appear only if the app is already in Firebase debug mode; the agent
            shows its debug state when the log prints it.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-neutral-300">
        <input type="radio" name={name} className="mt-0.5 accent-amber-500" checked={mode === "launch_debug"} onChange={() => actions.setIosMode("launch_debug")} />
        <span>
          Relaunch with debug mode (opt-in)
          <span className="block text-[12px] text-neutral-500">
            Terminates the app and launches it with -FIRDebugEnabled via devicectl (needs Developer Mode). Asks for confirmation first:{" "}
            <strong className="text-amber-300">debug_mode events go to the production GA4 property</strong>.
          </span>
        </span>
      </label>
      <p className="text-[12px] text-neutral-500">
        <strong className="text-amber-300">Keep the iPhone unlocked and trusted</strong> when capture starts. iOS events appear ONLY in Firebase debug mode.
      </p>
    </fieldset>
  );
}

function StopReportView() {
  const r = useApp((s) => s.lastStop)!;
  return (
    <div className="mt-3 rounded border border-neutral-800 bg-neutral-950/60 px-3 py-2">
      <div className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Last stop</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-neutral-500">Session</dt>
        <dd className="font-mono text-[12px]">{r.sessionId}</dd>
        <dt className="text-neutral-500">Status</dt>
        <dd>{r.status} ({r.reason})</dd>
        <dt className="text-neutral-500">{r.logTags.notApplicable ? "Device settings" : "Log tags"}</dt>
        <dd>
          {r.logTags.notApplicable ? (
            <span className="text-neutral-400">nothing to restore: an iOS capture changes no setting on the iPhone</span>
          ) : r.logTags.restored ? (
            <Badge tone="ok">restored</Badge>
          ) : r.logTags.cleanupPending ? (
            <Badge tone="warn">restore pending (runs when the device reconnects)</Badge>
          ) : (
            <Badge tone="error">not restored</Badge>
          )}{" "}
          {r.logTags.after && (
            <span className="font-mono text-[11px] text-neutral-500">
              {Object.entries(r.logTags.after)
                .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
                .join("  ")}
            </span>
          )}
        </dd>
        <dt className="text-neutral-500">Debug mode</dt>
        <dd>
          {r.ios ? (
            <>
              {observedBadge(r.ios.debug)} <span className="text-[12px] text-neutral-400">{r.ios.debug.detail}</span>
            </>
          ) : r.debugMode.enabled ? (
            <Badge tone="warn">still ON ({r.debugMode.value})</Badge>
          ) : (
            <Badge>off</Badge>
          )}
        </dd>
        <dt className="text-neutral-500">Counts</dt>
        <dd>
          {r.counts.events} events · {r.counts.rawLines} raw lines · {r.counts.rejected} rejected · {r.counts.otherAppEvents} other-app events
        </dd>
      </dl>
      {r.debugMode.warning && <p className="mt-1 text-amber-300">{r.debugMode.warning}</p>}
      {r.ios?.collectorStillRunning && <p className="mt-1 text-red-300">idevicesyslog did not exit when asked; check for a leftover process (pgrep idevicesyslog).</p>}
      {r.logTags.manualCommands && !r.logTags.restored && (
        <div className="mt-2 flex flex-col gap-1">
          {r.logTags.manualCommands.map((c) => (
            <CommandLine key={c} command={c} />
          ))}
        </div>
      )}
    </div>
  );
}

const stepStyle: Record<StepState, { icon: string; cls: string; label: string }> = {
  done: { icon: "✓", cls: "border-emerald-700 text-emerald-300", label: "done" },
  info: { icon: "i", cls: "border-sky-700 text-sky-300", label: "deliberately off" },
  pending: { icon: "·", cls: "border-neutral-700 text-neutral-500", label: "not yet" },
  warning: { icon: "!", cls: "border-amber-600 text-amber-300", label: "warning" },
  blocked: { icon: "×", cls: "border-red-700 text-red-300", label: "blocked" },
};

function ReadinessPanel() {
  const { store } = useRuntime();
  const state = useStore(store, (s) => s);
  const { steps } = useMemo(() => readiness(state), [state]);
  return (
    <Panel title="Readiness">
      <ol className="flex flex-col gap-2">
        {steps.map((st, i) => {
          const sty = stepStyle[st.state];
          return (
            <li key={st.id} className="flex items-start gap-3">
              <span
                className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold ${sty.cls}`}
                title={sty.label}
                aria-label={sty.label}
              >
                {sty.icon}
              </span>
              <div className="min-w-0">
                <div className="text-neutral-200">
                  <span className="text-neutral-500">{i + 1}.</span> {st.label}
                </div>
                <div className="text-[12px] break-words text-neutral-400">{st.detail}</div>
              </div>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

function Problems() {
  const { store } = useRuntime();
  const state = useStore(store, (s) => s);
  const { problems } = useMemo(() => readiness(state), [state]);
  if (problems.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {problems.map((p) => (
        <ProblemCard key={p.id} p={p} />
      ))}
    </div>
  );
}

function ProblemCard({ p }: { p: Problem }) {
  const cls =
    p.severity === "error" ? "border-red-900 bg-red-950/40" : p.severity === "warning" ? "border-amber-900/70 bg-amber-950/30" : "border-sky-900 bg-sky-950/30";
  const titleCls = p.severity === "error" ? "text-red-200" : p.severity === "warning" ? "text-amber-200" : "text-sky-200";
  return (
    <div role={p.severity === "error" ? "alert" : "status"} className={`rounded-md border px-3 py-2 ${cls}`}>
      <div className={`font-medium ${titleCls}`}>{p.title}</div>
      <p className="mt-0.5 break-words text-neutral-300">{p.body}</p>
      {p.commands && p.commands.length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {p.commands.map((c) => (
            <CommandLine key={c} command={c} />
          ))}
        </div>
      )}
      {p.output && <pre className="mt-2 max-h-40 overflow-auto rounded bg-black/40 p-2 font-mono text-[11px] whitespace-pre-wrap text-neutral-400">{p.output}</pre>}
    </div>
  );
}

function CaptureDetails() {
  const deviceId = useApp((s) => s.selectedDeviceId);
  const capture = useApp((s) => s.capture);
  const warnings = useApp((s) => s.warnings);
  const agentErrors = useApp((s) => s.agentErrors);
  const c = activeCaptureFor(capture, deviceId) ?? endedCaptureFor(capture, deviceId);
  if (!c && warnings.length === 0 && agentErrors.length === 0) return null;
  return (
    <Panel title={c && activeCaptureFor(capture, deviceId) ? "Current capture" : "Last capture"}>
      {c && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <dt className="text-neutral-500">Session</dt>
          <dd className="font-mono text-[12px]">{c.sessionId}</dd>
          <dt className="text-neutral-500">App</dt>
          <dd className="font-mono text-[12px]">{c.packageName}</dd>
          <dt className="text-neutral-500">State</dt>
          <dd>
            <CaptureBadge state={c.state} /> <span className="text-neutral-500">since {c.startedAt}</span>
          </dd>
          <dt className="text-neutral-500">Counts</dt>
          <dd>
            {c.counts.events} events · {c.counts.rawLines} raw lines · {c.counts.rejected} rejected by the SDK · {c.counts.otherAppEvents} other-app events ·{" "}
            {c.counts.typedUpgrades} typed upgrades · {c.counts.diagnostics} diagnostics
          </dd>
          {c.ios && (
            <>
              <dt className="text-neutral-500">Mode</dt>
              <dd>{c.ios.mode === "launch_debug" ? "relaunched with debug mode" : "stream only"}{c.ios.launchedPid !== null ? ` · launched pid ${c.ios.launchedPid}` : ""}</dd>
              <dt className="text-neutral-500">Debug mode</dt>
              <dd>
                {observedBadge(c.ios.debug)} <span className="text-[12px] text-neutral-400">{c.ios.debug.detail}</span>
              </dd>
              <dt className="text-neutral-500">Attribution</dt>
              <dd>
                {c.ios.devicectlAvailable ? "by pid via devicectl" : "devicectl unavailable: events are marked ambiguous"}
                {c.counts.pendingAttribution ? ` · ${c.counts.pendingAttribution} waiting for their pid` : ""}
                {c.counts.ambiguousEvents ? ` · ${c.counts.ambiguousEvents} ambiguous` : ""}
              </dd>
              {c.ios.gaps > 0 && (
                <>
                  <dt className="text-neutral-500">Gaps</dt>
                  <dd className="text-amber-300">{c.ios.gaps} (reconnects; records logged in between are not in the session)</dd>
                </>
              )}
            </>
          )}
          <dt className="text-neutral-500">Collector</dt>
          <dd className="font-mono text-[11px] break-all text-neutral-400">{c.collectorCommand.join(" ")}</dd>
          {c.restarts > 0 && (
            <>
              <dt className="text-neutral-500">Restarts</dt>
              <dd>{c.ios ? c.restarts : `${c.restarts} (${c.duplicatesDropped} duplicate lines dropped on resume)`}</dd>
            </>
          )}
          {c.lastError && (
            <>
              <dt className="text-neutral-500">Last error</dt>
              <dd className="break-words text-amber-300">{c.lastError}</dd>
            </>
          )}
        </dl>
      )}
      {c?.ios && c.ios.processes.length > 0 && <IosProcesses c={c} />}
      {warnings.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Parser and agent warnings</div>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {warnings.map((w) => (
              <li key={w.id} className="text-[12px]">
                <Badge tone={w.severity === "error" ? "error" : "warn"}>{w.code}</Badge> <span className="text-neutral-300">{w.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {agentErrors.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Agent errors</div>
          <ul className="flex flex-col gap-1">
            {agentErrors.map((e, i) => (
              <li key={`${e.at}-${i}`} className="text-[12px]">
                <Badge tone="error">{e.code}</Badge> <span className="text-neutral-300">{e.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function IosProcesses({ c }: { c: NonNullable<ReturnType<typeof activeCaptureFor>> }) {
  const procs = c.ios!.processes;
  return (
    <div className="mt-3">
      <div className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Processes seen in the log</div>
      <table className="w-full text-[12px]">
        <thead className="text-left text-neutral-500">
          <tr>
            <th className="font-normal">pid</th>
            <th className="font-normal">process</th>
            <th className="font-normal">app (by pid)</th>
            <th className="font-normal">debug</th>
          </tr>
        </thead>
        <tbody>
          {procs.map((p) => (
            <tr key={p.pid} className={p.isTarget === false ? "text-neutral-500" : ""}>
              <td className="font-mono">{p.pid}</td>
              <td className="font-mono break-all">{p.processName}</td>
              <td className="break-all" title={p.executable ?? undefined}>
                {p.attribution === "pending" ? "resolving…" : p.attribution === "ambiguous" ? <span className="text-amber-300">ambiguous</span> : (p.bundleId ?? "not an installed app")}
                {p.attribution === "launch_pid" && " (launched by the agent)"}
              </td>
              <td>{p.debugLogging === false ? "off" : p.debugLogging === true || p.debugModeMarked ? "on" : "?"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
