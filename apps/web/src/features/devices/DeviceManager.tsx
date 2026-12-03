import { useId, useMemo, useState } from "react";
import { packageNameError } from "../../app/actions.ts";
import { CaptureBadge } from "../../app/App.tsx";
import { useActions, useApp, useRuntime } from "../../app/context.tsx";
import { activeCaptureFor, endedCaptureFor } from "../../app/state.ts";
import { Badge, Button, CommandLine, Panel } from "../../components/ui.tsx";
import { useStore } from "../../lib/store.ts";
import { DebugModePanel } from "./DebugModePanel.tsx";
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
        <p className="text-neutral-400">{devices.message ?? "No Android device connected."}</p>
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
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-neutral-100">{d.model ?? "Unknown model"}</span>
                      <span className="text-neutral-500">Android</span>
                      {d.osVersion && <span className="text-neutral-500">{d.osVersion}</span>}
                    </div>
                    <div className="font-mono text-[11px] text-neutral-500">{d.id}</div>
                  </div>
                  <DeviceStateBadge state={d.state} raw={d.rawState} />
                  {active && <CaptureBadge state={active.state} />}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex items-center gap-2 border-t border-neutral-800 pt-2 text-neutral-500">
        <Badge>iOS</Badge>
        <span>Not yet supported here (Milestone 5). See the README for capturing iOS by hand.</span>
      </div>
      {devices?.adb.available && (
        <div className="mt-1 text-[11px] text-neutral-600">
          adb {devices.adb.version} · <span className="font-mono">{devices.adb.path}</span>
        </div>
      )}
    </Panel>
  );
}

function DeviceStateBadge({ state, raw }: { state: string; raw: string }) {
  if (state === "connected") return <Badge tone="ok">authorized</Badge>;
  if (state === "unauthorized") return <Badge tone="error">unauthorized</Badge>;
  if (state === "offline") return <Badge tone="error">offline</Badge>;
  return <Badge tone="warn" title={raw}>{raw || "unknown"}</Badge>;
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
  const device = devices?.devices.find((d) => d.id === deviceId);
  const active = activeCaptureFor(capture, deviceId);
  const pkgError = packageNameError(packageName);
  const canStart = !!device && device.state === "connected" && !pkgError && !active && !busy && connection.kind === "live";
  const recent = useMemo(() => recentPackages(), [recentPackages]);

  return (
    <Panel title="Capture">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (canStart) void actions.startCapture();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={inputId} className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
            App package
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
        <div className="flex items-center gap-2">
          {active ? (
            <Button kind="danger" disabled={busy === "stop" || active.state === "stopping"} onClick={() => void actions.stopCapture(active.deviceId)}>
              {busy === "stop" || active.state === "stopping" ? "Stopping…" : "Stop capture"}
            </Button>
          ) : (
            <Button kind="primary" type="submit" disabled={!canStart}>
              {busy === "start" ? "Starting…" : "Start capture"}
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
    </Panel>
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
        <dt className="text-neutral-500">Log tags</dt>
        <dd>
          {r.logTags.restored ? (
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
        <dd>{r.debugMode.enabled ? <Badge tone="warn">still ON ({r.debugMode.value})</Badge> : <Badge>off</Badge>}</dd>
        <dt className="text-neutral-500">Counts</dt>
        <dd>
          {r.counts.events} events · {r.counts.rawLines} raw lines · {r.counts.rejected} rejected · {r.counts.otherAppEvents} other-app events
        </dd>
      </dl>
      {r.debugMode.warning && <p className="mt-1 text-amber-300">{r.debugMode.warning}</p>}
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
          <dt className="text-neutral-500">Collector</dt>
          <dd className="font-mono text-[11px] break-all text-neutral-400">{c.collectorCommand.join(" ")}</dd>
          {c.restarts > 0 && (
            <>
              <dt className="text-neutral-500">Restarts</dt>
              <dd>
                {c.restarts} ({c.duplicatesDropped} duplicate lines dropped on resume)
              </dd>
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
