/**
 * Data & settings (#/settings): where the agent keeps its files, retention
 * (with a preview before anything is deleted) and "delete all local data".
 */
import { useCallback, useEffect, useState } from "react";
import type { AgentInfo, RetentionPreview, RetentionState } from "@ga4md/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Button, Panel } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { formatLocal } from "../sessions/history.ts";
import { DELETE_ALL_PHRASE, deleteAllConfirmed, formatBytes, formFromSettings, previewSummary, reasonText, sameSettings, settingsFromForm, type RetentionForm } from "./model.ts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SettingsPage() {
  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <h1 className="font-semibold text-neutral-100">Data &amp; settings</h1>
        <AgentFiles />
        <Retention />
        <DeleteAll />
      </div>
    </div>
  );
}

function AgentFiles() {
  const api = useApi();
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.agentInfo().then(setInfo, (e: unknown) => setError(errText(e)));
  }, [api]);
  return (
    <Panel title="Where the agent keeps its files">
      {error && <p className="text-red-300">Could not read: {error}</p>}
      {info && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
          <dt className="text-neutral-500">Data directory</dt>
          <dd className="font-mono break-all">{info.dataDir ?? "—"}</dd>
          <dt className="text-neutral-500">Database</dt>
          <dd className="font-mono break-all">
            {info.dbPath ?? "—"} <span className="font-sans text-neutral-500">(schema version {info.schemaVersion ?? "?"})</span>
          </dd>
          <dt className="text-neutral-500">Application log</dt>
          <dd className="font-mono break-all">
            {info.logPath ?? "console only"}{" "}
            <span className="font-sans text-neutral-500">(JSON lines; never captured values or the token; rotated at 5 MiB, 5 old files kept)</span>
          </dd>
          <dt className="text-neutral-500">Token file</dt>
          <dd className="font-mono break-all">
            {info.tokenPath ?? "—"} <span className="font-sans text-neutral-500">(new on every agent start)</span>
          </dd>
          <dt className="text-neutral-500">Agent</dt>
          <dd>
            version {info.version}, pid {info.pid}, started {formatLocal(info.startedAt)}
          </dd>
        </dl>
      )}
      <p className="mt-2 text-[12px] text-neutral-500">Everything stays on this computer. The data directory and its files are readable by your user only (0700 / 0600).</p>
    </Panel>
  );
}

type RunState = null | { kind: "confirm"; preview: RetentionPreview } | { kind: "busy" } | { kind: "done"; text: string } | { kind: "error"; text: string };

function Retention() {
  const api = useApi();
  const sessionsChangedAt = useApp((s) => s.sessionsChangedAt);
  const [state, setState] = useState<RetentionState | null>(null);
  const [form, setForm] = useState<RetentionForm | null>(null);
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [run, setRun] = useState<RunState>(null);

  const load = useCallback(() => {
    api.retention().then(
      (s) => {
        setState(s);
        setForm((f) => f ?? formFromSettings(s.settings));
      },
      (e: unknown) => setSaveError(errText(e)),
    );
  }, [api]);
  useEffect(load, [load, sessionsChangedAt]);

  const parsed = form ? settingsFromForm(form) : null;
  const draft = parsed?.ok ? parsed.settings : null;
  const draftKey = draft ? JSON.stringify(draft) : null;

  // The preview follows the form: what these settings would delete right now.
  useEffect(() => {
    if (!draftKey) return;
    let live = true;
    const t = setTimeout(() => {
      api.retentionPreview(JSON.parse(draftKey)).then(
        (p) => {
          if (!live) return;
          setPreview(p);
          setPreviewError(null);
        },
        (e: unknown) => live && setPreviewError(errText(e)),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [api, draftKey, sessionsChangedAt]);

  if (!form || !state) return <Panel title="Retention">{saveError ? <p className="text-red-300">{saveError}</p> : <p className="text-neutral-500">Loading…</p>}</Panel>;
  const dirty = draft ? !sameSettings(draft, state.settings) : true;
  const set = (patch: Partial<RetentionForm>) => {
    setForm({ ...form, ...patch });
    setRun(null);
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      setState(await api.saveRetention(draft));
      setSaveError(null);
    } catch (e) {
      setSaveError(errText(e));
    } finally {
      setSaving(false);
    }
  };

  // Run now: always with the saved settings, and only the sessions the user was shown.
  const askRun = async () => {
    setRun({ kind: "busy" });
    try {
      setRun({ kind: "confirm", preview: await api.retentionPreview() });
    } catch (e) {
      setRun({ kind: "error", text: errText(e) });
    }
  };
  const doRun = async (p: RetentionPreview) => {
    setRun({ kind: "busy" });
    try {
      const { run: r } = await api.runRetention(p.candidates.map((c) => c.sessionId));
      setRun({ kind: "done", text: `Deleted ${r.deletedSessions} session${r.deletedSessions === 1 ? "" : "s"} (${r.deletedEvents} events, ${r.deletedRawLines} raw lines).` });
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === "retention_preview_changed") {
        const fresh = (e.details as { preview?: RetentionPreview } | undefined)?.preview;
        if (fresh) return setRun({ kind: "confirm", preview: fresh });
      }
      setRun({ kind: "error", text: errText(e) });
    }
  };

  const errors = parsed && !parsed.ok ? parsed.errors : {};
  const field = (k: "maxAgeDays" | "maxSessions" | "maxDataMiB", label: string, unit: string, hint: string) => (
    <label className="flex flex-col gap-0.5">
      <span className="text-neutral-300">{label}</span>
      <span className="flex items-center gap-1.5">
        <input
          inputMode="numeric"
          value={form[k]}
          onChange={(e) => set({ [k]: e.target.value })}
          placeholder="no limit"
          aria-invalid={errors[k] ? true : undefined}
          className={`w-28 rounded border bg-neutral-950 px-2 py-1 font-mono ${errors[k] ? "border-red-700" : "border-neutral-700"}`}
        />
        <span className="text-neutral-500">{unit}</span>
      </span>
      <span className="text-[11px] text-neutral-500">{hint}</span>
      {errors[k] && <span className="text-[11px] text-red-300">{errors[k]}</span>}
    </label>
  );

  return (
    <Panel title="Retention">
      <p className="mb-3 text-[12.5px] text-neutral-400">
        Off by default: sessions are kept until you delete them. With limits set, retention deletes the oldest sessions that are over a limit.{" "}
        <strong className="text-neutral-200">A session that is capturing is never deleted.</strong> Retention never changes a stored session; it only deletes whole sessions.
      </p>
      <div className="grid grid-cols-3 gap-4 text-[12.5px]">
        {field("maxAgeDays", "Delete sessions older than", "days", "Imported sessions: from the import time.")}
        {field("maxSessions", "Keep at most", "sessions", "The newest are kept.")}
        {field("maxDataMiB", "Keep at most", "MiB of capture data", "Raw lines + event JSON + diagnostics, newest first. Not the file size.")}
      </div>
      <label className="mt-3 flex items-start gap-2 text-[12.5px]">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="mt-0.5" />
        <span>
          <span className="text-neutral-100">Run automatically</span>
          <span className="block text-[11.5px] text-neutral-500">
            When the agent starts and every {Math.round(state.intervalMs / 60000)} minutes. Each run is written to the application log with its counts.
          </span>
          {errors.enabled && <span className="block text-[11px] text-red-300">{errors.enabled}</span>}
        </span>
      </label>

      <section className="mt-3 rounded border border-neutral-800 p-3 text-[12.5px]" aria-live="polite">
        <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Preview: these settings, now</h3>
        {previewError && <p className="text-red-300">{previewError}</p>}
        {!draft && <p className="text-neutral-500">Fix the fields above to see the preview.</p>}
        {draft && preview && (
          <>
            <p>{previewSummary(preview)}</p>
            <p className="mt-1 text-[11.5px] text-neutral-500">
              Database file now: {formatBytes(preview.databaseFileBytes)}; stored capture data: {formatBytes(preview.totals.dataBytes)}. Freed pages are reused; the file shrinks only after
              "Delete all local data" (which compacts it).
            </p>
            <CandidateList preview={preview} />
          </>
        )}
      </section>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button kind="primary" disabled={!draft || !dirty || saving} onClick={() => void save()}>
          {saving ? "Saving…" : dirty ? "Save settings" : "Saved"}
        </Button>
        <Button disabled={dirty || run?.kind === "busy"} onClick={() => void askRun()} title={dirty ? "Save the settings first: Run now uses the saved settings" : "Preview, then delete what the saved settings select"}>
          Run now…
        </Button>
        {saveError && <span className="text-red-300">{saveError}</span>}
        <span className="ml-auto text-[11.5px] text-neutral-500">
          {state.lastRun
            ? `Last run: ${formatLocal(state.lastRun.ranAt)} (${state.lastRun.trigger}), deleted ${state.lastRun.deletedSessions} session${state.lastRun.deletedSessions === 1 ? "" : "s"}${state.lastRun.skippedActive ? `, kept ${state.lastRun.skippedActive} capturing` : ""}.`
            : "No retention run yet."}
        </span>
      </div>
      {run?.kind === "confirm" && (
        <div role="alertdialog" aria-label="Run retention now" className="mt-3 rounded border border-amber-900/60 bg-amber-950/30 p-3 text-[12.5px] text-amber-100">
          <p>{previewSummary(run.preview)}</p>
          <CandidateList preview={run.preview} />
          <div className="mt-2 flex gap-2">
            <Button onClick={() => setRun(null)}>Cancel</Button>
            <Button kind="danger" disabled={run.preview.candidates.length === 0} onClick={() => void doRun(run.preview)}>
              Delete {run.preview.candidates.length} session{run.preview.candidates.length === 1 ? "" : "s"}
            </Button>
          </div>
        </div>
      )}
      {run?.kind === "done" && <p className="mt-2 text-emerald-300">{run.text}</p>}
      {run?.kind === "error" && <p className="mt-2 text-red-300">{run.text}</p>}
    </Panel>
  );
}

function CandidateList({ preview: p }: { preview: RetentionPreview }) {
  if (p.candidates.length === 0 && p.skippedActive.length === 0) return null;
  const rows = [...p.candidates.map((c) => ({ c, active: false })), ...p.skippedActive.map((c) => ({ c, active: true }))];
  return (
    <table className="mt-2 w-full text-[11.5px]">
      <thead>
        <tr className="text-left text-neutral-500">
          <th className="font-normal">Session</th>
          <th className="font-normal">Started</th>
          <th className="font-normal">App</th>
          <th className="text-right font-normal">Events</th>
          <th className="text-right font-normal">Data</th>
          <th className="pl-3 font-normal">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.slice(0, 200).map(({ c, active }) => (
          <tr key={c.sessionId} className={active ? "text-neutral-500" : ""}>
            <td className="font-mono">
              <a href={href.session(c.sessionId)} className="hover:underline">
                {c.sessionId.slice(0, 16)}…
              </a>
            </td>
            <td>{formatLocal(c.importedAt ?? c.startedAt)}</td>
            <td className="font-mono">{c.appIdentifier}</td>
            <td className="text-right tabular-nums">{c.events}</td>
            <td className="text-right tabular-nums">{formatBytes(c.dataBytes)}</td>
            <td className="pl-3">
              {active ? <Badge tone="live">capturing: kept</Badge> : c.reasons.map((r) => reasonText[r]).join(", ")}
            </td>
          </tr>
        ))}
      </tbody>
      {rows.length > 200 && (
        <tfoot>
          <tr>
            <td colSpan={6} className="text-neutral-500">
              …and {rows.length - 200} more.
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

function DeleteAll() {
  const api = useApi();
  const capture = useApp((s) => s.capture);
  const capturing = (capture?.captures.length ?? 0) > 0;
  const [typed, setTyped] = useState("");
  const [ruleSets, setRuleSets] = useState(false);
  const [logs, setLogs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const go = async () => {
    setBusy(true);
    try {
      const r = await api.deleteAllData({ includeRuleSets: ruleSets, includeLogs: logs });
      setResult({
        ok: true,
        text: `Deleted ${r.deletedSessions} sessions${ruleSets ? `, ${r.deletedRuleSets} rule sets` : ""}${logs ? `, ${r.deletedLogFiles} log files` : ""}${r.deletedBackups ? `, ${r.deletedBackups} database backups` : ""}. The database was compacted (${formatBytes(r.databaseFileBytes)}).`,
      });
      setTyped("");
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError && e.code === "captures_running" ? "Stop every capture first. Nothing was deleted." : errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Delete all local data">
      <p className="text-[12.5px] text-neutral-400">
        Deletes every stored session (events, raw log lines, rejected events, diagnostics), the device list, the retention history and the database backups made before
        upgrades, then compacts the database so the deleted data is not left in the file. Retention settings are kept. Exported files you saved elsewhere are not touched. This cannot be undone.
      </p>
      <div className="mt-2 flex flex-col gap-1 text-[12.5px]">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={ruleSets} onChange={(e) => setRuleSets(e.target.checked)} />
          Also delete the QA rule sets
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={logs} onChange={(e) => setLogs(e.target.checked)} />
          Also empty the application log files
        </label>
      </div>
      <label className="mt-2 flex flex-col gap-1 text-[12.5px]">
        <span>
          Type <span className="font-mono text-neutral-100">{DELETE_ALL_PHRASE}</span> to confirm:
        </span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} className="w-72 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 font-mono" />
      </label>
      <div className="mt-2 flex items-center gap-2">
        <Button kind="danger" disabled={!deleteAllConfirmed(typed) || busy || capturing} onClick={() => void go()} title={capturing ? "Stop every capture first" : undefined}>
          {busy ? "Deleting…" : "Delete all local data"}
        </Button>
        {capturing && <span className="text-amber-300">A capture is running: stop it first.</span>}
        {result && <span className={result.ok ? "text-emerald-300" : "text-red-300"}>{result.text}</span>}
      </div>
    </Panel>
  );
}
