/**
 * `#/runs` (Milestone 12): saved runs grouped by app. Each app can have one
 * baseline; any other run of that app can be compared with it, or (Milestone
 * 16) with any other run of the app through "Compare with…".
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { SavedRunWithSession } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useActions, useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Banner, Button, Card, inputClass } from "../../components/ui.tsx";
import { formatLocal } from "../sessions/history.ts";
import { durationText } from "../sessions/timeline.ts";
import { compareBlocked, compareTargets, runsByApp } from "./model.ts";
import { plural } from "../../lib/plural.ts";
import { TestSequenceMenu } from "../sequences/TestSequenceMenu.tsx";
import { ReportLink } from "../report/ReportLink.tsx";
import { MAX_PASS_CAPTURES, passButtonState } from "../report/pass.ts";

/** A link styled as a small button; colors come separately (two Tailwind colors on one element do not override by order). */
const linkShape = "inline-flex h-7 items-center gap-1 rounded-[7px] border px-2.5 text-[12px] font-semibold";
const linkButton = `${linkShape} border-line-strong bg-control text-ink hover:bg-hover`;

export function SavedRunsPage() {
  const api = useApi();
  const actions = useActions();
  const sessionsChangedAt = useApp((s) => s.sessionsChangedAt);
  // Milestone 15: a run saved, renamed, made the baseline or removed in any tab.
  const savedChangedAt = useApp((s) => s.savedChangedAt);
  const [runs, setRuns] = useState<SavedRunWithSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    api.savedRuns().then(
      (r) => {
        if (!live) return;
        setRuns(r.runs);
        setError(null);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [api, nonce, sessionsChangedAt, savedChangedAt]);

  const change = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    reload();
    void actions.loadSaved();
  };

  const groups = runs ? runsByApp(runs) : [];
  // Milestone 20: the runs checked for a pass report, in the order they were checked (only runs still listed).
  const checked = picked.filter((id) => runs?.some((r) => r.sessionId === id));
  const pass = passButtonState(checked.length);
  const toggle = (sessionId: string) => setPicked((p) => (p.includes(sessionId) ? p.filter((x) => x !== sessionId) : [...p, sessionId]));
  return (
    <>
      <PageIntro
        page="Saved runs"
        description="Named captures kept for regression checks. Pick one run per app as the baseline, then compare another run with it."
        actions={
          runs && runs.length >= 2 ? (
            pass.disabled ? (
              <Button size="md" icon="layers" disabled title={pass.title}>
                Pass report…{checked.length > 0 ? ` (${checked.length})` : ""}
              </Button>
            ) : (
              <a
                href={href.passReport(checked)}
                title={pass.title}
                className="inline-flex min-h-[38px] items-center justify-center gap-2 rounded-[7px] border border-accent bg-accent px-[13px] py-2 text-[14px] font-semibold whitespace-nowrap text-on-accent hover:bg-accent-hover"
              >
                <Icon name="layers" size={16} />
                Pass report… ({checked.length})
              </a>
            )
          ) : undefined
        }
      />
      {error && (
        <div className="mb-4">
          <Banner tone="error" actions={<Button onClick={() => setError(null)}>Dismiss</Button>}>
            {error}
          </Banner>
        </div>
      )}
      {runs && runs.length === 0 && (
        <Card>
          <div className="grid place-content-center justify-items-center gap-2 p-8 text-center">
            <Icon name="flag" size={24} className="text-accent-ink" />
            <b className="text-ink">No saved runs yet</b>
            <p className="max-w-md text-[12.5px] text-muted">
              Capture a session, stop it, then choose <b>Save run…</b> on the Live debugger, the session’s timeline or the Sessions page to keep it for regression testing.
            </p>
            <a href={href.sessions()} className={linkButton}>
              Sessions
            </a>
          </div>
        </Card>
      )}
      <div className="flex flex-col gap-5">
        {groups.map((g) => (
          <Card key={g.app} title={<span className="font-mono">{g.app}</span>} icon="flag" count={g.runs.length} bodyClassName="p-0">
            {!g.baseline && g.runs.length > 1 && <p className="border-b border-line px-4 py-2 text-[12px] text-sub">No baseline yet: choose Use as baseline on the run the others should be compared with.</p>}
            <ul>
              {g.runs.map((r) => (
                <RunRow
                  key={r.id}
                  run={r}
                  checked={picked.includes(r.sessionId)}
                  checkable={picked.includes(r.sessionId) || checked.length < MAX_PASS_CAPTURES}
                  onCheck={() => toggle(r.sessionId)}
                  baseline={g.baseline}
                  appRuns={g.runs}
                  onRename={(name) => change(() => api.updateRun(r.id, { name }))}
                  onBaseline={(on) => change(() => api.updateRun(r.id, { baseline: on }))}
                  onRemove={() => change(() => api.deleteRun(r.id))}
                />
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </>
  );
}

function RunRow({
  run: r,
  checked,
  checkable,
  onCheck,
  baseline,
  appRuns,
  onRename,
  onBaseline,
  onRemove,
}: {
  run: SavedRunWithSession;
  /** Milestone 20: checked for a pass report. */
  checked: boolean;
  checkable: boolean;
  onCheck: () => void;
  baseline: SavedRunWithSession | null;
  /** Every run of this app, this one included. */
  appRuns: readonly SavedRunWithSession[];
  onRename: (name: string) => Promise<void>;
  onBaseline: (on: boolean) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const s = r.session;
  const q = r.qa.summary;
  const blocked = compareBlocked(r, baseline);
  return (
    <li className={`flex flex-wrap items-start gap-x-6 gap-y-2 border-b border-line px-4 py-3 last:border-b-0 ${checked ? "bg-selected" : ""}`}>
      <input
        type="checkbox"
        className="mt-1 flex-none"
        aria-label={`Include “${r.name}” in a pass report`}
        checked={checked}
        disabled={!checkable}
        title={checkable ? "Include in a pass report" : `A pass report holds at most ${MAX_PASS_CAPTURES} captures`}
        onChange={onCheck}
      />
      <div className="-ml-3 min-w-[260px] flex-1">
        {editing === null ? (
          <p className="flex flex-wrap items-center gap-2">
            <b className="text-[14px] break-all text-ink">{r.name}</b>
            {r.isBaseline && (
              <Badge tone="ok" title="Other runs of this app are compared with this one">
                Baseline
              </Badge>
            )}
          </p>
        ) : (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const name = editing.trim();
              if (!name) return;
              void onRename(name).then(() => setEditing(null));
            }}
          >
            <input aria-label="Run name" className={`${inputClass} min-w-[240px]`} value={editing} maxLength={120} autoFocus onChange={(e) => setEditing(e.target.value)} />
            <Button type="submit" kind="primary">
              Save
            </Button>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
          </form>
        )}
        <p className="mt-1 text-[12px] text-sub">
          {s.app_version ?? "version unknown"} · {s.device_model ?? s.device_id} ({s.platform}) · started {formatLocal(s.started_at)}
          {durationText(s.started_at, s.ended_at) ? ` · ${durationText(s.started_at, s.ended_at)}` : ""} · {plural(s.event_count, "event")}
        </p>
        <p className="mt-0.5 text-[11.5px] text-muted" title={`QA frozen ${r.qa.computedAt} with engine ${r.qa.engineVersion}`}>
          QA when saved: {q.fail} fail · {q.warning} warning · {q.not_checkable} not checkable · rules {r.qa.ruleSetRevision === null ? "defaults" : `rev ${r.qa.ruleSetRevision}`} · saved{" "}
          {formatLocal(r.savedAt)}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <a href={href.session(r.sessionId)} className={linkButton}>
          Open
        </a>
        {r.isBaseline ? (
          <Button onClick={() => void onBaseline(false)} title="Stop using this run as the baseline">
            Clear baseline
          </Button>
        ) : (
          <Button onClick={() => void onBaseline(true)} title={baseline ? `Replaces “${baseline.name}” as this app's baseline` : "Compare this app's other runs with this one"}>
            Use as baseline
          </Button>
        )}
        {blocked ? (
          <Button icon="compare" disabled title={blocked}>
            Compare with baseline
          </Button>
        ) : (
          <a href={href.compare(r.id, baseline!.id)} className={`${linkShape} border-accent bg-accent text-on-accent hover:bg-accent-hover`}>
            <Icon name="compare" size={14} /> Compare with baseline
          </a>
        )}
        {appRuns.length >= 2 && <CompareWithMenu run={r} others={compareTargets(r, appRuns)} />}
        <TestSequenceMenu app={r.appIdentifier} sessionId={r.sessionId} />
        <ReportLink sessionId={r.sessionId} capturing={false} />
        <Button kind="ghost" onClick={() => setEditing(r.name)}>
          Rename
        </Button>
        {confirmRemove ? (
          <span className="inline-flex items-center gap-1.5 text-[12px]">
            Remove the run? The session stays.
            <Button kind="danger" onClick={() => void onRemove()}>
              Remove
            </Button>
            <Button onClick={() => setConfirmRemove(false)}>Cancel</Button>
          </span>
        ) : (
          <Button kind="ghost" onClick={() => setConfirmRemove(true)} title="Remove the saved run; the session and its events stay">
            Remove run
          </Button>
        )}
      </div>
    </li>
  );
}

/** "Compare with…" (Milestone 16): any other run of the app, the baseline first, then newest saved first. */
function CompareWithMenu({ run, others }: { run: SavedRunWithSession; others: SavedRunWithSession[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector<HTMLElement>("[aria-haspopup=menu]")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    // The first run gets the focus, as a menu does.
    box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const onMenuKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return (
    <div ref={box} className="relative">
      <Button
        icon="compare"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="Compare this run with any other run of this app"
        onClick={() => setOpen((o) => !o)}
      >
        Compare with…
      </Button>
      {open && (
        <ul
          id={menuId}
          role="menu"
          aria-label={`Compare “${run.name}” with`}
          onKeyDown={onMenuKey}
          className="absolute right-0 z-20 mt-1 flex max-h-[320px] w-[340px] max-w-[calc(100vw-40px)] flex-col overflow-y-auto rounded-[10px] border border-line bg-surface p-1 shadow-pop"
        >
          {others.map((o) => (
            <li key={o.id} role="none">
              <a
                role="menuitem"
                href={href.compare(run.id, o.id)}
                onClick={() => setOpen(false)}
                className="flex flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left hover:bg-hover focus:bg-hover focus:outline-none"
              >
                <span className="flex items-center gap-2 text-[13px] font-semibold break-all text-ink">
                  {o.name}
                  {o.isBaseline && <Badge tone="ok">baseline</Badge>}
                </span>
                <span className="text-[11.5px] text-muted">
                  {o.session.app_version ?? "version unknown"} · saved {formatLocal(o.savedAt)} · {plural(o.session.event_count, "event")}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
