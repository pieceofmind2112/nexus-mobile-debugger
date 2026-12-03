/** Local capture session history: list, open, export, delete, import ("reopen locally"). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImportResult, SessionList, SessionSummary } from "@ga4md/event-engine/protocol";
import { useActions, useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Button } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { captureListKey, formatLocal, isSessionActive, precheckImport, pruneSelected, selectionTotals, statusTone, toggleAllOnPage, toggleSelected } from "./history.ts";
import { durationText } from "./timeline.ts";

const PAGE = 50;

type ImportState =
  | null
  | { kind: "busy"; name: string }
  | { kind: "error"; message: string; issues: string[] }
  | { kind: "exists"; text: string; sessionId: string; name: string }
  | { kind: "conflict"; text: string; message: string; name: string }
  | { kind: "done"; result: ImportResult; name: string };

export function SessionHistory() {
  const api = useApi();
  const actions = useActions();
  const capture = useApp((s) => s.capture);
  const captureKey = captureListKey(capture);
  const sessionsChangedAt = useApp((s) => s.sessionsChangedAt);
  const [picked, setSelected] = useState<Set<string>>(new Set());
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<SessionList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<SessionSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<{ kind: "session"; sessionId: string } | null>(null);
  const [imp, setImp] = useState<ImportState>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [nonce, setNonce] = useState(0);
  const load = useCallback(() => setNonce((n) => n + 1), []);

  // Re-read on page change, on request, and whenever a capture starts or ends.
  useEffect(() => {
    let live = true;
    api.sessions(PAGE, offset).then(
      (l) => {
        if (!live) return;
        setList(l);
        setError(null);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [api, offset, nonce, captureKey, sessionsChangedAt]);

  const doBulkDelete = async () => {
    setConfirmBulk(false);
    try {
      await api.deleteSessions([...selected]);
      setSelected(new Set());
      setDeleteError(null);
      load();
    } catch (e) {
      const active = e instanceof ApiError ? (e.details as { activeSessionIds?: string[] } | undefined)?.activeSessionIds : undefined;
      setDeleteError(active?.length ? `Nothing was deleted: ${active.length} of the selected sessions ${active.length === 1 ? "is" : "are"} capturing. Stop the capture first.` : e instanceof Error ? e.message : String(e));
      load();
    }
  };

  const sendImport = async (text: string, asCopy: boolean, name: string) => {
    setImp({ kind: "busy", name });
    try {
      const result = await api.importSession(text, asCopy);
      setImp({ kind: "done", result, name });
      setOffset(0);
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_exists") {
        const sessionId = (e.details as { sessionId?: string } | undefined)?.sessionId ?? "";
        setImp({ kind: "exists", text, sessionId, name });
      } else if (e instanceof ApiError && e.code === "id_conflict") setImp({ kind: "conflict", text, message: e.message, name });
      else {
        const issues = e instanceof ApiError ? ((e.details as { issues?: string[] } | undefined)?.issues ?? []) : [];
        setImp({ kind: "error", message: e instanceof Error ? e.message : String(e), issues });
      }
    }
  };

  const onFile = async (file: File) => {
    setImp({ kind: "busy", name: file.name });
    const check = precheckImport(await file.text(), file.size);
    if (!check.ok) return setImp({ kind: "error", message: check.message, issues: check.issues });
    await sendImport(check.text, false, file.name);
  };

  const doDelete = async (s: SessionSummary) => {
    const r = await actions.deleteSession(s.id);
    setConfirm(null);
    if (!r.ok) setDeleteError(r.code === "session_active" ? "Stop the capture before deleting its session." : r.message);
    else {
      setDeleteError(null);
      load();
    }
  };
  const closeExport = useCallback(() => setExporting(null), []);

  const sessions = list?.sessions ?? [];
  // A selected session that is no longer listed (other page, deleted) or that started capturing is not selected.
  const selected = pruneSelected(picked, sessions, capture);
  const pageText = useMemo(() => (list ? `${list.total === 0 ? 0 : offset + 1}–${offset + sessions.length} of ${list.total}` : ""), [list, offset, sessions.length]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 bg-neutral-900/50 px-4 py-2">
        <h1 className="font-semibold text-neutral-100">Sessions</h1>
        <span className="text-[12px] text-neutral-500">Local capture sessions stored by the agent. A session is one capture you started, not a GA4 session.</span>
        <div className="ml-auto flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void onFile(f);
            }}
          />
          <Button onClick={() => fileRef.current?.click()} disabled={imp?.kind === "busy"} title="Reopen a session export file (.json) saved by this tool">
            {imp?.kind === "busy" ? "Importing…" : "Import session…"}
          </Button>
          {selected.size > 0 && (
            <Button kind="danger" onClick={() => setConfirmBulk(true)} title="Delete every selected session from local storage">
              Delete selected ({selected.size})…
            </Button>
          )}
          <Button kind="ghost" onClick={load}>
            Refresh
          </Button>
        </div>
      </div>

      <ImportBanner state={imp} onDismiss={() => setImp(null)} onCopy={(text, name) => void sendImport(text, true, name)} />
      {error && (
        <p role="alert" className="border-b border-red-900 bg-red-950/50 px-4 py-2 text-red-200">
          Could not read sessions: {error}
        </p>
      )}
      {deleteError && (
        <p role="alert" className="flex items-center gap-2 border-b border-red-900 bg-red-950/50 px-4 py-2 text-red-200">
          <span className="flex-1">Delete failed: {deleteError}</span>
          <Button kind="ghost" onClick={() => setDeleteError(null)}>
            Dismiss
          </Button>
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {list && sessions.length === 0 ? (
          <div className="p-8 text-center text-neutral-500">
            <p>No sessions stored yet.</p>
            <p className="mt-1">
              Start a capture in{" "}
              <a href={href.devices()} className="text-sky-400 hover:underline">
                Devices
              </a>
              , or import a session export.
            </p>
          </div>
        ) : (
          <table className="w-full text-[12.5px]">
            <thead className="sticky top-0 bg-neutral-950">
              <tr className="border-b border-neutral-800 text-left text-[10.5px] tracking-wider text-neutral-500 uppercase">
                <th className="w-8 py-1.5 pl-4">
                  <input
                    type="checkbox"
                    aria-label="Select every session on this page that is not capturing"
                    checked={sessions.length > 0 && sessions.every((s) => isSessionActive(s, capture) || selected.has(s.id)) && sessions.some((s) => selected.has(s.id))}
                    onChange={() => setSelected((sel) => toggleAllOnPage(sel, sessions, capture))}
                  />
                </th>
                <th className="px-2 py-1.5 font-semibold">Started</th>
                <th className="py-1.5 pr-3 font-semibold">Duration</th>
                <th className="py-1.5 pr-3 font-semibold">Device</th>
                <th className="py-1.5 pr-3 font-semibold">App</th>
                <th className="py-1.5 pr-3 font-semibold">Status</th>
                <th className="py-1.5 pr-3 text-right font-semibold">Events</th>
                <th className="py-1.5 pr-3 text-right font-semibold" title="Events the SDK refused">Rejected</th>
                <th className="py-1.5 pr-3 text-right font-semibold">Diagnostics</th>
                <th className="py-1.5 pr-3 text-right font-semibold">Raw lines</th>
                <th className="py-1.5 pr-4 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const active = isSessionActive(s, capture);
                return (
                  <tr key={s.id} className={`border-b border-neutral-900 align-top hover:bg-neutral-900/60 ${selected.has(s.id) ? "bg-sky-950/30" : ""}`}>
                    <td className="py-1.5 pl-4">
                      <input
                        type="checkbox"
                        aria-label={`Select session ${s.id}`}
                        disabled={active}
                        title={active ? "Capturing: stop the capture before deleting it" : undefined}
                        checked={selected.has(s.id)}
                        onChange={() => setSelected((sel) => toggleSelected(sel, s.id))}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <a href={href.session(s.id)} className="text-neutral-100 hover:text-sky-400 hover:underline" title={`Started ${s.started_at}`}>
                        {formatLocal(s.started_at)}
                      </a>
                      <div className="font-mono text-[10.5px] text-neutral-600">{s.id}</div>
                    </td>
                    <td className="py-1.5 pr-3 text-neutral-400" title={s.ended_at ? `Ended ${s.ended_at}` : "Not ended"}>
                      {durationText(s.started_at, s.ended_at) ?? (active ? "running" : "—")}
                    </td>
                    <td className="py-1.5 pr-3">
                      {s.device_model ?? "unknown model"}
                      <div className="text-[10.5px] text-neutral-500">
                        {s.platform} · {s.device_os_version ?? "OS unknown"} · <span className="font-mono">{s.device_id}</span>
                      </div>
                    </td>
                    <td className="py-1.5 pr-3 font-mono break-all">
                      {s.app_identifier}
                      <div className="text-[10.5px] text-neutral-500">{s.app_version ?? "version unknown"}</div>
                    </td>
                    <td className="py-1.5 pr-3">
                      <div className="flex flex-wrap gap-1">
                        <Badge tone={statusTone(s.status)} title={s.end_reason ?? undefined}>
                          {s.status}
                        </Badge>
                        {s.imported_at && (
                          <Badge tone="info" title={`Imported ${s.imported_at}`}>
                            imported
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{s.event_count}</td>
                    <td className={`py-1.5 pr-3 text-right tabular-nums ${s.rejected_count > 0 ? "text-amber-300" : "text-neutral-500"}`}>{s.rejected_count}</td>
                    <td className={`py-1.5 pr-3 text-right tabular-nums ${s.diagnostic_count > 0 ? "text-amber-300" : "text-neutral-500"}`}>{s.diagnostic_count}</td>
                    <td className="py-1.5 pr-3 text-right text-neutral-500 tabular-nums">{s.raw_count}</td>
                    <td className="py-1.5 pr-4">
                      <div className="flex justify-end gap-1">
                        <a href={href.session(s.id)} className="rounded border border-neutral-700 bg-neutral-800 px-2 py-0.5 text-xs text-neutral-200 hover:bg-neutral-700">
                          Open
                        </a>
                        <Button onClick={() => setExporting({ kind: "session", sessionId: s.id })}>Export…</Button>
                        <Button kind="ghost" disabled={active} onClick={() => setConfirm(s)} title={active ? "Stop the capture before deleting its session" : "Delete from local storage"}>
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {list && list.total > PAGE && (
        <div className="flex items-center justify-end gap-2 border-t border-neutral-800 px-4 py-1.5 text-[12px] text-neutral-500">
          <span>{pageText}</span>
          <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            ← Newer
          </Button>
          <Button disabled={offset + PAGE >= list.total} onClick={() => setOffset(offset + PAGE)}>
            Older →
          </Button>
        </div>
      )}

      {confirm && <ConfirmDelete session={confirm} onCancel={() => setConfirm(null)} onConfirm={() => void doDelete(confirm)} />}
      {confirmBulk && <ConfirmBulkDelete totals={selectionTotals(selected, sessions)} onCancel={() => setConfirmBulk(false)} onConfirm={() => void doBulkDelete()} />}
      {exporting && <ExportDialog source={exporting} onClose={closeExport} />}
    </div>
  );
}

function ConfirmDelete({ session: s, onCancel, onConfirm }: { session: SessionSummary; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-label="Delete session" onClick={(e) => e.stopPropagation()} className="w-[480px] max-w-full rounded-md border border-neutral-700 bg-neutral-900 p-4">
        <h2 className="mb-2 font-semibold text-neutral-100">Delete this session?</h2>
        <p className="text-[12.5px] text-neutral-300">
          <span className="font-mono">{s.app_identifier}</span> on {s.device_model ?? s.device_id}, started {formatLocal(s.started_at)}.
        </p>
        <p className="mt-2 text-[12.5px] text-neutral-400">
          This removes its {s.event_count} events, {s.rejected_count} rejected events, {s.diagnostic_count} diagnostics and {s.raw_count} raw log lines from local storage. It cannot be
          undone. Export it first to keep a copy.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onCancel} autoFocus>
            Cancel
          </Button>
          <Button kind="danger" onClick={onConfirm}>
            Delete session
          </Button>
        </div>
      </div>
    </div>
  );
}

function ConfirmBulkDelete({ totals: t, onCancel, onConfirm }: { totals: ReturnType<typeof selectionTotals>; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-label="Delete selected sessions" onClick={(e) => e.stopPropagation()} className="w-[480px] max-w-full rounded-md border border-neutral-700 bg-neutral-900 p-4">
        <h2 className="mb-2 font-semibold text-neutral-100">
          Delete {t.sessions} session{t.sessions === 1 ? "" : "s"}?
        </h2>
        <p className="text-[12.5px] text-neutral-400">
          This removes {t.events} events, {t.rejected} rejected events, {t.diagnostics} diagnostics and {t.rawLines} raw log lines from local storage, all at once: if any of them
          started capturing meanwhile, nothing is deleted. It cannot be undone. Export first to keep a copy.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onCancel} autoFocus>
            Cancel
          </Button>
          <Button kind="danger" onClick={onConfirm}>
            Delete {t.sessions} session{t.sessions === 1 ? "" : "s"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ImportBanner({ state, onDismiss, onCopy }: { state: ImportState; onDismiss: () => void; onCopy: (text: string, name: string) => void }) {
  if (!state || state.kind === "busy") return null;
  const box = "flex flex-wrap items-start gap-2 border-b px-4 py-2 text-[12.5px]";
  if (state.kind === "error") {
    return (
      <div role="alert" className={`${box} border-red-900 bg-red-950/50 text-red-200`}>
        <div className="flex-1">
          <p>Import refused: {state.message}</p>
          {state.issues.length > 0 && (
            <ul className="mt-1 list-disc pl-5 font-mono text-[11px] text-red-300/90">
              {state.issues.slice(0, 8).map((i, n) => (
                <li key={n} className="break-all">
                  {i}
                </li>
              ))}
            </ul>
          )}
        </div>
        <Button kind="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    );
  }
  if (state.kind === "exists" || state.kind === "conflict") {
    return (
      <div role="status" className={`${box} border-amber-900/60 bg-amber-950/40 text-amber-200`}>
        <span className="flex-1">
          {state.kind === "exists" ? `${state.name}: this session is already in the local history.` : `${state.name}: ${state.message}`}
        </span>
        {state.kind === "exists" && state.sessionId && (
          <a href={href.session(state.sessionId)} className="rounded border border-neutral-700 bg-neutral-800 px-2 py-0.5 text-xs text-neutral-200 hover:bg-neutral-700">
            Open the stored one
          </a>
        )}
        <Button onClick={() => onCopy(state.text, state.name)} title="New ids for the session, its events and raw lines">
          Import as a copy
        </Button>
        <Button kind="ghost" onClick={onDismiss}>
          Cancel
        </Button>
      </div>
    );
  }
  const r = state.result;
  return (
    <div role="status" className={`${box} border-emerald-900/60 bg-emerald-950/40 text-emerald-200`}>
      <span className="flex-1">
        Imported {state.name}: {r.imported.events} events, {r.imported.rawRecords} raw lines, {r.imported.rejectedEvents} rejected, {r.imported.diagnostics} diagnostics
        {r.copy ? " (as a copy with new ids)" : ""}
        {r.rawIdsRemapped ? "; raw line ids were renumbered" : ""}
        {r.redacted ? "; the file was redacted" : ""}
        {r.statusChanged ? `; it was exported mid-capture, so its status ${r.statusChanged.from} is stored as ${r.statusChanged.to}` : ""}.
        {r.qaInFile
          ? ` The file carried ${r.qaInFile.findings} QA finding${r.qaInFile.findings === 1 ? "" : "s"} from its own rules; they are not stored. Findings are recomputed with this computer's rules (QA Rules → Import file loads the file's rules).`
          : ""}
      </span>
      <a href={href.session(r.session.id)} className="rounded border border-neutral-700 bg-neutral-800 px-2 py-0.5 text-xs text-neutral-200 hover:bg-neutral-700">
        Open
      </a>
      <Button kind="ghost" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}
