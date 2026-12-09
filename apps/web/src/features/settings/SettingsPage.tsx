/**
 * Data & settings (#/settings): where the agent keeps its files, retention
 * (with a preview before anything is deleted) and "delete all local data".
 */
import { useCallback, useEffect, useState } from "react";
import type { AgentInfo, RetentionPreview, RetentionState } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Button, inputClass, Panel } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { formatLocal } from "../sessions/history.ts";
import { DELETE_ALL_PHRASE, deleteAllConfirmed, formatBytes, formFromSettings, previewSummary, reasonText, sameSettings, settingsFromForm, type RetentionForm } from "./model.ts";
import { plural } from "../../lib/plural.ts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SettingsPage() {
  return (
    <>
      <PageIntro page="Settings" title="Data & settings" description="Where the agent keeps its files, how long sessions are kept, and deleting local data. Everything stays on this computer." />
      <div className="flex max-w-5xl flex-col gap-4">
        <AgentFiles />
        <Retention />
        <DeleteAll />
      </div>
    </>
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
      {error && <p className="text-error">Could not read: {error}</p>}
      {info && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
          <dt className="text-muted">Data directory</dt>
          <dd className="font-mono break-all">{info.dataDir ?? "—"}</dd>
          <dt className="text-muted">Database</dt>
          <dd className="font-mono break-all">
            {info.dbPath ?? "—"} <span className="font-sans text-muted">(schema version {info.schemaVersion ?? "?"})</span>
          </dd>
          <dt className="text-muted">Application log</dt>
          <dd className="font-mono break-all">
            {info.logPath ?? "console only"}{" "}
            <span className="font-sans text-muted">(JSON lines; never captured values or the token; rotated at 5 MiB, 5 old files kept)</span>
          </dd>
          <dt className="text-muted">Token file</dt>
          <dd className="font-mono break-all">
            {info.tokenPath ?? "—"} <span className="font-sans text-muted">(new on every agent start)</span>
          </dd>
          <dt className="text-muted">Agent</dt>
          <dd>
            version {info.version}, pid {info.pid}, started {formatLocal(info.startedAt)}
          </dd>
        </dl>
      )}
      <p className="mt-2 text-[12px] text-muted">Everything stays on this computer. The data directory and its files are readable by your user only (0700 / 0600).</p>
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

  if (!form || !state) return <Panel title="Retention">{saveError ? <p className="text-error">{saveError}</p> : <p className="text-muted">Loading…</p>}</Panel>;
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
      setRun({ kind: "done", text: `Deleted ${plural(r.deletedSessions, "session")} (${plural(r.deletedEvents, "event")}, ${plural(r.deletedRawLines, "raw line")}).` });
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
      <span className="text-ink">{label}</span>
      <span className="flex items-center gap-1.5">
        <input
          inputMode="numeric"
          value={form[k]}
          onChange={(e) => set({ [k]: e.target.value })}
          placeholder="no limit"
          aria-invalid={errors[k] ? true : undefined}
          className={`${inputClass} w-28 font-mono`}
        />
        <span className="text-muted">{unit}</span>
      </span>
      <span className="text-[11px] text-muted">{hint}</span>
      {errors[k] && <span className="text-[11px] text-error">{errors[k]}</span>}
    </label>
  );

  return (
    <Panel title="Retention">
      <p className="mb-3 text-[12.5px] text-sub">
        Off by default: sessions are kept until you delete them. With limits set, retention deletes the oldest sessions that are over a limit.{" "}
        <strong className="text-ink">A session that is capturing is never deleted.</strong> Retention never changes a stored session; it only deletes whole sessions.
      </p>
      <div className="grid grid-cols-3 gap-4 text-[12.5px]">
        {field("maxAgeDays", "Delete sessions older than", "days", "Imported sessions: from the import time.")}
        {field("maxSessions", "Keep at most", "sessions", "The newest are kept.")}
        {field("maxDataMiB", "Keep at most", "MiB of capture data", "Raw lines + event JSON + diagnostics, newest first. Not the file size.")}
      </div>
      <label className="mt-3 flex items-start gap-2 text-[12.5px]">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="mt-0.5" />
        <span>
          <span className="text-ink">Run automatically</span>
          <span className="block text-[11.5px] text-muted">
            When the agent starts and every {Math.round(state.intervalMs / 60000)} minutes. Each run is written to the application log with its counts.
          </span>
          {errors.enabled && <span className="block text-[11px] text-error">{errors.enabled}</span>}
        </span>
      </label>

      <section className="mt-3 rounded-lg border border-line bg-soft p-3 text-[12.5px]" aria-live="polite">
        <h3 className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Preview: these settings, now</h3>
        {previewError && <p className="text-error">{previewError}</p>}
        {!draft && <p className="text-muted">Fix the fields above to see the preview.</p>}
        {draft && preview && (
          <>
            <p>{previewSummary(preview)}</p>
            <p className="mt-1 text-[11.5px] text-muted">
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
        {saveError && <span className="text-error">{saveError}</span>}
        <span className="ml-auto text-[11.5px] text-muted">
          {state.lastRun
            ? `Last run: ${formatLocal(state.lastRun.ranAt)} (${state.lastRun.trigger}), deleted ${state.lastRun.deletedSessions} session${state.lastRun.deletedSessions === 1 ? "" : "s"}${state.lastRun.skippedActive ? `, kept ${state.lastRun.skippedActive} capturing` : ""}${state.lastRun.skippedSaved ? `, kept ${state.lastRun.skippedSaved} saved` : ""}.`
            : "No retention run yet."}
        </span>
      </div>
      {run?.kind === "confirm" && (
        <div role="alertdialog" aria-label="Run retention now" className="mt-3 rounded-lg border border-warn-line bg-warn-soft p-3 text-[12.5px] text-ink">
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
      {run?.kind === "done" && <p className="mt-2 text-ok">{run.text}</p>}
      {run?.kind === "error" && <p className="mt-2 text-error">{run.text}</p>}
    </Panel>
  );
}

function CandidateList({ preview: p }: { preview: RetentionPreview }) {
  const saved = p.skippedSaved ?? [];
  if (p.candidates.length === 0 && p.skippedActive.length === 0 && saved.length === 0) return null;
  const rows = [
    ...p.candidates.map((c) => ({ c, kept: null })),
    ...p.skippedActive.map((c) => ({ c, kept: "active" as const })),
    ...saved.map((c) => ({ c, kept: "saved" as const })),
  ];
  return (
    <table className="mt-2 w-full text-[11.5px]">
      <thead>
        <tr className="text-left text-muted">
          <th className="font-normal">Session</th>
          <th className="font-normal">Started</th>
          <th className="font-normal">App</th>
          <th className="text-right font-normal">Events</th>
          <th className="text-right font-normal">Data</th>
          <th className="pl-3 font-normal">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.slice(0, 200).map(({ c, kept }) => (
          <tr key={c.sessionId} className={kept ? "text-muted" : ""}>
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
              {kept === "active" ? (
                <Badge tone="live">capturing: kept</Badge>
              ) : kept === "saved" ? (
                <Badge tone="info" title={`Matches a limit (${c.reasons.map((r) => reasonText[r]).join(", ")}) but holds a saved run or saved events`}>
                  kept: saved
                </Badge>
              ) : (
                c.reasons.map((r) => reasonText[r]).join(", ")
              )}
            </td>
          </tr>
        ))}
      </tbody>
      {rows.length > 200 && (
        <tfoot>
          <tr>
            <td colSpan={6} className="text-muted">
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
        text: `Deleted ${plural(r.deletedSessions, "session")}${ruleSets ? `, ${plural(r.deletedRuleSets, "rule set")}, ${plural(r.deletedSequences ?? 0, "sequence")}` : ""}${logs ? `, ${plural(r.deletedLogFiles, "log file")}` : ""}${r.deletedBackups ? `, ${plural(r.deletedBackups, "database backup")}` : ""}. The database was compacted (${formatBytes(r.databaseFileBytes)}).`,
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
      <p className="text-[12.5px] text-sub">
        Deletes every stored session (events, raw log lines, rejected events, diagnostics), every saved event and saved run, the device list, the retention history and the database backups made before
        upgrades, then compacts the database so the deleted data is not left in the file. Retention settings are kept; QA rule sets and sequences are kept unless ticked below. Exported files you saved elsewhere are not touched. This cannot be undone.
      </p>
      <div className="mt-2 flex flex-col gap-1 text-[12.5px]">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={ruleSets} onChange={(e) => setRuleSets(e.target.checked)} />
          Also delete the QA rule sets and sequences
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={logs} onChange={(e) => setLogs(e.target.checked)} />
          Also empty the application log files
        </label>
      </div>
      <label className="mt-2 flex flex-col gap-1 text-[12.5px]">
        <span>
          Type <span className="font-mono text-ink">{DELETE_ALL_PHRASE}</span> to confirm:
        </span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={`Type ${DELETE_ALL_PHRASE} to confirm`} className={`${inputClass} w-72 font-mono`} />
      </label>
      <div className="mt-2 flex items-center gap-2">
        <Button kind="danger" disabled={!deleteAllConfirmed(typed) || busy || capturing} onClick={() => void go()} title={capturing ? "Stop every capture first" : undefined}>
          {busy ? "Deleting…" : "Delete all local data"}
        </Button>
        {capturing && <span className="text-warn">A capture is running: stop it first.</span>}
        {result && <span className={result.ok ? "text-ok" : "text-error"}>{result.text}</span>}
      </div>
    </Panel>
  );
}
