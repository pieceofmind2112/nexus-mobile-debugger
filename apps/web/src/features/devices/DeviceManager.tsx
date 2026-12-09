import { useId, useMemo, useRef, useState } from "react";
import type { ListedDevice, Platform } from "@nexus-mobile/event-engine/protocol";
import { appIdLabel, packageNameError } from "../../app/actions.ts";
import { CaptureBadge } from "../live/status.tsx";
import { useActions, useApp, useRuntime } from "../../app/context.tsx";
import { activeCaptureFor, endedCaptureFor } from "../../app/state.ts";
import { Badge, Button, CommandLine, inputClass, Panel } from "../../components/ui.tsx";
import { Icon } from "../../components/icons.tsx";
import { appSuggestions } from "./app-suggestions.ts";
import { useStore } from "../../lib/store.ts";
import { AckDialog, DebugModePanel, IosDebugFacts, observedBadge } from "./DebugModePanel.tsx";
import { readiness, type Problem, type StepState } from "./readiness.ts";
import { plural } from "../../lib/plural.ts";

/**
 * Everything the old Devices page held (Milestone 7: it lives in the Change
 * device drawer on the Live debugger): device list, capture settings and
 * Start/Stop, readiness with fix text, problems, debug mode, capture details.
 */
export function DeviceDrawerContent({ recentPackages }: { recentPackages: () => string[] }) {
  return (
    <div className="flex flex-col gap-4">
      <DeviceList />
      <CapturePanel recentPackages={recentPackages} />
      <ReadinessPanel />
      <Problems />
      <DebugModePanel />
      <CaptureDetails />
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
        <p className="text-muted">Waiting for the agent…</p>
      ) : devices.devices.length === 0 ? (
        <p className="text-sub">{devices.message ?? "No device connected."}</p>
      ) : (
        <ul className="flex flex-col gap-1" role="radiogroup" aria-label="Device">
          {devices.devices.map((d) => {
            const active = activeCaptureFor(capture, d.id);
            return (
              <li key={d.id}>
                <label
                  className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 ${selected === d.id ? "border-accent bg-selected" : "border-line hover:bg-hover"}`}
                >
                  <input type="radio" name="device" className="accent-accent" checked={selected === d.id} onChange={() => actions.selectDevice(d.id)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{d.model ?? "Unknown model"}</span>
                      <Badge tone={d.platform === "ios" ? "info" : "neutral"}>{d.platform === "ios" ? "iOS" : "Android"}</Badge>
                      {d.osVersion && <span className="text-muted">{d.osVersion}</span>}
                    </div>
                    <div className="font-mono text-[11px] text-muted">{d.id}</div>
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
      <div className="mt-3 flex flex-col gap-0.5 border-t border-line pt-2 text-[11px] text-muted">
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
      <span className="text-muted">Developer Mode:</span>
      <span className={x.developerMode === "enabled" ? "text-ok" : x.developerMode === "disabled" ? "text-warn" : "text-sub"}>
        {x.developerMode === "unknown" ? "unknown (needs devicectl)" : x.developerMode}
      </span>
      {x.pairingState && <span className="text-muted">· devicectl pairing: {x.pairingState}</span>}
    </div>
  );
}

/**
 * The Bundle ID / App package field with its recent-apps dropdown. Not a
 * native <datalist>: that filters by the field's value, and the field always
 * holds the last app, so it hid every other recent app.
 */
function AppIdField({
  id,
  value,
  disabled,
  invalid,
  recent,
  platform,
  onChange,
  onBlur,
}: {
  id: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  recent: string[];
  platform: Platform;
  onChange: (v: string) => void;
  onBlur: () => void;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // null: show every recent app; a string: the user is typing, show matches only.
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const options = appSuggestions(recent, platform, query);
  const shown = open && !disabled && options.length > 0;
  const hasAny = appSuggestions(recent, platform, null).length > 0;

  const openAll = () => {
    setQuery(null);
    setActiveIndex(-1);
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
  };
  const choose = (p: string) => {
    onChange(p);
    close();
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        value={value}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        placeholder="com.example.app"
        onChange={(e) => {
          onChange(e.target.value);
          setQuery(e.target.value);
          setActiveIndex(-1);
          setOpen(true);
        }}
        onBlur={() => {
          close();
          onBlur();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!shown) {
              openAll();
              return;
            }
            const n = options.length;
            setActiveIndex((i) => (e.key === "ArrowDown" ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
          } else if (e.key === "Enter" && shown && activeIndex >= 0 && activeIndex < options.length) {
            // Picks the highlighted app instead of submitting the form.
            e.preventDefault();
            choose(options[activeIndex]!);
          } else if (e.key === "Escape" && shown) {
            e.preventDefault();
            close();
          }
        }}
        aria-invalid={invalid}
        className={`${inputClass} w-full pr-8 font-mono`}
      />
      {hasAny && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Show recent apps"
          disabled={disabled}
          // Keeps the focus in the field, so its blur does not close the list first.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (shown) close();
            else openAll();
            inputRef.current?.focus();
          }}
          className="absolute top-0 right-0 flex h-full w-8 items-center justify-center text-muted hover:text-ink disabled:opacity-45"
        >
          <Icon name="chevronDown" size={14} />
        </button>
      )}
      {shown && (
        <ul id={listId} role="listbox" aria-label="Recent apps" className="absolute top-full right-0 left-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-line bg-surface py-1 shadow-pop nx-scroll">
          {options.map((p, i) => (
            <li
              key={p}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === activeIndex}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActiveIndex(i)}
              onClick={() => choose(p)}
              className={`cursor-pointer px-2.5 py-1.5 font-mono text-[13px] ${i === activeIndex ? "bg-hover" : ""} ${p === value.trim() ? "text-accent-ink" : "text-ink"}`}
            >
              {p}
            </li>
          ))}
        </ul>
      )}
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
  const iosMode = useApp((s) => s.iosMode);
  const [confirmLaunch, setConfirmLaunch] = useState(false);
  const device = devices?.devices.find((d) => d.id === deviceId);
  const platform = device?.platform ?? "android";
  const ios = platform === "ios";
  const active = activeCaptureFor(capture, deviceId);
  const pkgError = packageNameError(packageName, platform);
  const canStart = !!device && device.state === "connected" && !pkgError && !active && !busy && connection.kind === "live";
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
          <label htmlFor={inputId} className="text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">
            {appIdLabel(platform)}
          </label>
          <AppIdField
            id={inputId}
            value={active?.packageName ?? packageName}
            disabled={!!active}
            invalid={touched && !!pkgError}
            // Read on every render (not memoised): the list grows when a capture starts, while the drawer is open.
            recent={recentPackages()}
            platform={platform}
            onChange={actions.setPackageName}
            onBlur={() => setTouched(true)}
          />
          {touched && pkgError && !active && <span className="text-[12px] text-error">{pkgError}</span>}
        </div>
        {ios ? (
          <IosModeChoice disabled={!!active} />
        ) : (
          <>
            <label className="flex items-start gap-2 text-ink">
              <input type="checkbox" className="mt-0.5 accent-accent" checked={relaunch} disabled={!!active} onChange={(e) => actions.setRelaunch(e.target.checked)} />
              <span>
                Force-stop and relaunch the app when capture starts
                <span className="block text-[12px] text-muted">
                  Needed to attribute events to the app from its first line. <strong className="text-warn">Keep the phone unlocked</strong>: a relaunch on a locked screen is paused and its startup events are not logged.
                </span>
              </span>
            </label>
            <p className="text-[12px] text-muted">
              Capture sets the FA and FA-SVC log tags to VERBOSE and restores them on stop, unless they were already VERBOSE (another capture may be using them). It does not turn on Firebase debug mode.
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
        </div>
      </form>
      {actionError && (
        <div role="alert" className="mt-3 rounded-lg border border-error-line bg-error-soft px-3 py-2 text-error">
          <div className="flex items-start justify-between gap-2">
            <span>
              <strong>{actionError.action} failed</strong> <span className="font-mono text-[11px] text-error">{actionError.code}</span>
            </span>
            <button type="button" className="text-[11px] text-error hover:text-error" onClick={actions.dismissError}>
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
          <p className="text-ink">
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
      <legend className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">iOS capture mode</legend>
      <label className="flex items-start gap-2 text-ink">
        <input type="radio" name={name} className="mt-0.5 accent-accent" checked={mode === "stream"} onChange={() => actions.setIosMode("stream")} />
        <span>
          Stream only (default)
          <span className="block text-[12px] text-muted">
            Reads the iPhone's log; changes nothing on the phone and does not relaunch the app. Events appear only if the app is already in Firebase debug mode; the agent
            shows its debug state when the log prints it.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-ink">
        <input type="radio" name={name} className="mt-0.5 accent-warn" checked={mode === "launch_debug"} onChange={() => actions.setIosMode("launch_debug")} />
        <span>
          Relaunch with debug mode (opt-in)
          <span className="block text-[12px] text-muted">
            Terminates the app and launches it with -FIRDebugEnabled via devicectl (needs Developer Mode). Asks for confirmation first:{" "}
            <strong className="text-warn">debug_mode events go to the production GA4 property</strong>.
          </span>
        </span>
      </label>
      <p className="text-[12px] text-muted">
        <strong className="text-warn">Keep the iPhone unlocked and trusted</strong> when capture starts. iOS events appear ONLY in Firebase debug mode.
      </p>
    </fieldset>
  );
}

function StopReportView() {
  const r = useApp((s) => s.lastStop)!;
  return (
    <div className="mt-3 rounded-lg border border-line bg-soft px-3 py-2">
      <div className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Last stop</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-muted">Session</dt>
        <dd className="font-mono text-[12px]">{r.sessionId}</dd>
        <dt className="text-muted">Status</dt>
        <dd>{r.status} ({r.reason})</dd>
        <dt className="text-muted">{r.logTags.notApplicable ? "Device settings" : "Log tags"}</dt>
        <dd>
          {r.logTags.notApplicable ? (
            <span className="text-sub">nothing to restore: an iOS capture changes no setting on the iPhone</span>
          ) : r.logTags.keptVerbose ? (
            <Badge tone="ok">Log tags left on: they were on before this capture</Badge>
          ) : r.logTags.restored ? (
            <Badge tone="ok">restored</Badge>
          ) : r.logTags.cleanupPending ? (
            <Badge tone="warn">restore pending (runs when the device reconnects)</Badge>
          ) : (
            <Badge tone="error">not restored</Badge>
          )}{" "}
          {r.logTags.after && (
            <span className="font-mono text-[11px] text-muted">
              {Object.entries(r.logTags.after)
                .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
                .join("  ")}
            </span>
          )}
        </dd>
        <dt className="text-muted">Debug mode</dt>
        <dd>
          {r.ios ? (
            <>
              {observedBadge(r.ios.debug)} <span className="text-[12px] text-sub">{r.ios.debug.detail}</span>
            </>
          ) : r.debugMode.enabled ? (
            <Badge tone="warn">still ON ({r.debugMode.value})</Badge>
          ) : (
            <Badge>off</Badge>
          )}
        </dd>
        <dt className="text-muted">Counts</dt>
        <dd>
          {plural(r.counts.events, "event")} · {plural(r.counts.rawLines, "raw line")} · {r.counts.rejected} rejected · {plural(r.counts.otherAppEvents, "other-app event")}
        </dd>
      </dl>
      {r.debugMode.warning && <p className="mt-1 text-warn">{r.debugMode.warning}</p>}
      {r.ios?.collectorStillRunning && <p className="mt-1 text-error">idevicesyslog did not exit when asked; check for a leftover process (pgrep idevicesyslog).</p>}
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
  done: { icon: "✓", cls: "border-ok-line text-ok", label: "done" },
  info: { icon: "i", cls: "border-accent text-accent-ink", label: "deliberately off" },
  pending: { icon: "·", cls: "border-line-strong text-muted", label: "not yet" },
  warning: { icon: "!", cls: "border-warn-line text-warn", label: "warning" },
  blocked: { icon: "×", cls: "border-error-line text-error", label: "blocked" },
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
                <div className="text-ink">
                  <span className="text-muted">{i + 1}.</span> {st.label}
                </div>
                <div className="text-[12px] break-words text-sub">{st.detail}</div>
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
    p.severity === "error" ? "border-error-line bg-error-soft" : p.severity === "warning" ? "border-warn-line bg-warn-soft" : "border-info-line bg-info-soft";
  const titleCls = p.severity === "error" ? "text-error" : p.severity === "warning" ? "text-warn" : "text-info";
  return (
    <div role={p.severity === "error" ? "alert" : "status"} className={`rounded-md border px-3 py-2 ${cls}`}>
      <div className={`font-medium ${titleCls}`}>{p.title}</div>
      <p className="mt-0.5 break-words text-ink">{p.body}</p>
      {p.commands && p.commands.length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {p.commands.map((c) => (
            <CommandLine key={c} command={c} />
          ))}
        </div>
      )}
      {p.output && <pre className="mt-2 max-h-40 overflow-auto rounded bg-soft p-2 font-mono text-[11px] whitespace-pre-wrap text-sub">{p.output}</pre>}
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
          <dt className="text-muted">Session</dt>
          <dd className="font-mono text-[12px]">{c.sessionId}</dd>
          <dt className="text-muted">App</dt>
          <dd className="font-mono text-[12px]">{c.packageName}</dd>
          <dt className="text-muted">State</dt>
          <dd>
            <CaptureBadge state={c.state} /> <span className="text-muted">since {c.startedAt}</span>
          </dd>
          <dt className="text-muted">Counts</dt>
          <dd>
            {plural(c.counts.events, "event")} · {plural(c.counts.rawLines, "raw line")} · {c.counts.rejected} rejected by the SDK ·{" "}
            {plural(c.counts.otherAppEvents, "other-app event")} · {plural(c.counts.typedUpgrades, "typed upgrade")} · {plural(c.counts.diagnostics, "diagnostic")}
          </dd>
          {c.ios && (
            <>
              <dt className="text-muted">Mode</dt>
              <dd>{c.ios.mode === "launch_debug" ? "relaunched with debug mode" : "stream only"}{c.ios.launchedPid !== null ? ` · launched pid ${c.ios.launchedPid}` : ""}</dd>
              <dt className="text-muted">Debug mode</dt>
              <dd>
                {observedBadge(c.ios.debug)} <span className="text-[12px] text-sub">{c.ios.debug.detail}</span>
              </dd>
              <dt className="text-muted">Attribution</dt>
              <dd>
                {c.ios.devicectlAvailable ? "by pid via devicectl" : "devicectl unavailable: events are marked ambiguous"}
                {c.counts.pendingAttribution ? ` · ${c.counts.pendingAttribution} waiting for their pid` : ""}
                {c.counts.ambiguousEvents ? ` · ${c.counts.ambiguousEvents} ambiguous` : ""}
              </dd>
              {c.ios.gaps > 0 && (
                <>
                  <dt className="text-muted">Gaps</dt>
                  <dd className="text-warn">{c.ios.gaps} (reconnects; records logged in between are not in the session)</dd>
                </>
              )}
            </>
          )}
          <dt className="text-muted">Collector</dt>
          <dd className="font-mono text-[11px] break-all text-sub">{c.collectorCommand.join(" ")}</dd>
          {c.restarts > 0 && (
            <>
              <dt className="text-muted">Restarts</dt>
              <dd>{c.ios ? c.restarts : `${c.restarts} (${c.duplicatesDropped} duplicate lines dropped on resume)`}</dd>
            </>
          )}
          {c.lastError && (
            <>
              <dt className="text-muted">Last error</dt>
              <dd className="break-words text-warn">{c.lastError}</dd>
            </>
          )}
        </dl>
      )}
      {c?.ios && c.ios.processes.length > 0 && <IosProcesses c={c} />}
      {warnings.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Parser and agent warnings</div>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {warnings.map((w) => (
              <li key={w.id} className="text-[12px]">
                <Badge tone={w.severity === "error" ? "error" : "warn"}>{w.code}</Badge> <span className="text-ink">{w.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {agentErrors.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Agent errors</div>
          <ul className="flex flex-col gap-1">
            {agentErrors.map((e, i) => (
              <li key={`${e.at}-${i}`} className="text-[12px]">
                <Badge tone="error">{e.code}</Badge> <span className="text-ink">{e.message}</span>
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
      <div className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Processes seen in the log</div>
      <table className="w-full text-[12px]">
        <thead className="text-left text-muted">
          <tr>
            <th className="font-normal">pid</th>
            <th className="font-normal">process</th>
            <th className="font-normal">app (by pid)</th>
            <th className="font-normal">debug</th>
          </tr>
        </thead>
        <tbody>
          {procs.map((p) => (
            <tr key={p.pid} className={p.isTarget === false ? "text-muted" : ""}>
              <td className="font-mono">{p.pid}</td>
              <td className="font-mono break-all">{p.processName}</td>
              <td className="break-all" title={p.executable ?? undefined}>
                {p.attribution === "pending" ? "resolving…" : p.attribution === "ambiguous" ? <span className="text-warn">ambiguous</span> : (p.bundleId ?? "not an installed app")}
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
