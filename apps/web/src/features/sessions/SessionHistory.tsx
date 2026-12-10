/** Local capture session history: list, open, export, delete, import ("reopen locally"). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImportResult, SavedInSession, SessionList, SessionSummary } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useActions, useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Banner, Button, Card } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { captureListKey, formatLocal, isSessionActive, precheckImport, pruneSelected, selectionTotals, statusTone, toggleAllOnPage, toggleSelected } from "./history.ts";
import { durationText } from "./timeline.ts";
import { Icon } from "../../components/icons.tsx";
import { savedFromError, savedInSummary, savedText } from "../saved/model.ts";
import { RunBadge, SaveRunButton } from "../saved/SavedViews.tsx";
import { plural } from "../../lib/plural.ts";
import { passButtonState } from "../report/pass.ts";
import { STOP_TO_REPORT } from "../report/model.ts";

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
  /** Open bulk confirmation, with what is saved in the selection (deleted with it once confirmed). */
  const [confirmBulk, setConfirmBulk] = useState<SavedInSession[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<SessionList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ session: SessionSummary; saved: SavedInSession[] } | null>(null);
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

  const doBulkDelete = async (saved: SavedInSession[]) => {
    setConfirmBulk(null);
    try {
      await api.deleteSessions([...selected], saved.length > 0);
      setSelected(new Set());
      setDeleteError(null);
      if (saved.length > 0) void actions.loadSaved();
      load();
    } catch (e) {
      // Something in the selection was saved after the confirmation opened: ask again, naming it.
      const nowSaved = e instanceof ApiError ? savedFromError(e.code, e.details) : null;
      if (nowSaved) {
        setConfirmBulk(nowSaved);
        load();
        return;
      }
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

  const doDelete = async (s: SessionSummary, saved: SavedInSession[]) => {
    const r = await actions.deleteSession(s.id, saved.length > 0);
    setConfirm(null);
    const nowSaved = r.ok ? null : savedFromError(r.code, r.details);
    if (nowSaved) setConfirm({ session: s, saved: nowSaved });
    else if (!r.ok) setDeleteError(r.code === "session_active" ? "Stop the capture before deleting its session." : r.message);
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
    <>
      <PageIntro
        page="Sessions"
        description="Local capture sessions stored by the agent. A session is one capture you started, not a GA4 session."
        actions={
          <>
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
            {selected.size > 0 && <PassReportButton ids={[...selected]} />}
            {selected.size > 0 && (
              <Button size="md" kind="danger" icon="trash" onClick={() => setConfirmBulk(sessions.filter((x) => selected.has(x.id)).flatMap((x) => savedInSummary(x) ?? []))} title="Delete every selected session from local storage">
                Delete selected ({selected.size})…
              </Button>
            )}
            <Button size="md" icon="refresh" onClick={load}>
              Refresh
            </Button>
            <Button size="md" kind="primary" icon="upload" onClick={() => fileRef.current?.click()} disabled={imp?.kind === "busy"} title="Reopen a session export file (.json) saved by this tool">
              {imp?.kind === "busy" ? "Importing…" : "Import session…"}
            </Button>
          </>
        }
      />

      <ImportBanner state={imp} onDismiss={() => setImp(null)} onCopy={(text, name) => void sendImport(text, true, name)} />
      {(error || deleteError) && (
        <div className="mb-4 flex flex-col gap-2">
          {error && <Banner tone="error">Could not read sessions: {error}</Banner>}
          {deleteError && (
            <Banner tone="error" actions={<Button onClick={() => setDeleteError(null)}>Dismiss</Button>}>
              Delete failed: {deleteError}
            </Banner>
          )}
        </div>
      )}

      <Card title="Stored sessions" icon="layers" count={list ? list.total : undefined} bodyClassName="nx-scroll overflow-x-auto">
        {list && sessions.length === 0 ? (
          <div className="p-8 text-center text-muted">
            <p>No sessions stored yet.</p>
            <p className="mt-1">
              Start a capture on the{" "}
              <a href={href.live()} className="text-accent-ink hover:underline">
                Live debugger
              </a>
              , or import a session export.
            </p>
          </div>
        ) : (
          <table className="w-full text-[12.5px]">
            <thead className="bg-soft">
              <tr className="border-b border-line text-left text-[10.5px] tracking-[1px] text-muted uppercase">
                <th className="w-8 py-2 pl-4">
                  <input
                    type="checkbox"
                    aria-label="Select every session on this page that is not capturing"
                    checked={sessions.length > 0 && sessions.every((s) => isSessionActive(s, capture) || selected.has(s.id)) && sessions.some((s) => selected.has(s.id))}
                    onChange={() => setSelected((sel) => toggleAllOnPage(sel, sessions, capture))}
                  />
                </th>
                <th className="px-2 py-2 font-semibold">Started</th>
                <th className="py-2 pr-3 font-semibold">Duration</th>
                <th className="py-2 pr-3 font-semibold">Device</th>
                <th className="py-2 pr-3 font-semibold">App</th>
                <th className="py-2 pr-3 font-semibold">Status</th>
                <th className="py-2 pr-3 text-right font-semibold">Events</th>
                <th className="py-2 pr-3 text-right font-semibold" title="Events the SDK refused">Rejected</th>
                <th className="py-2 pr-3 text-right font-semibold">Diagnostics</th>
                <th className="py-2 pr-3 text-right font-semibold">Raw lines</th>
                <th className="py-2 pr-4 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const active = isSessionActive(s, capture);
                return (
                  <tr key={s.id} className={`border-b border-line align-top hover:bg-hover ${selected.has(s.id) ? "bg-selected" : ""}`}>
                    <td className="py-2 pl-4">
                      <input
                        type="checkbox"
                        aria-label={`Select session ${s.id}`}
                        disabled={active}
                        title={active ? `Capturing: ${STOP_TO_REPORT.toLowerCase()} or to delete it` : undefined}
                        checked={selected.has(s.id)}
                        onChange={() => setSelected((sel) => toggleSelected(sel, s.id))}
                      />
                    </td>
                    <td className="px-2 py-2">
                      <a href={href.session(s.id)} className="text-ink hover:text-accent-ink hover:underline" title={`Started ${s.started_at}`}>
                        {formatLocal(s.started_at)}
                      </a>
                      <div className="font-mono text-[10.5px] text-muted">{s.id}</div>
                    </td>
                    <td className="py-2 pr-3 text-sub" title={s.ended_at ? `Ended ${s.ended_at}` : "Not ended"}>
                      {durationText(s.started_at, s.ended_at) ?? (active ? "running" : "—")}
                    </td>
                    <td className="py-2 pr-3">
                      {s.device_model ?? "unknown model"}
                      <div className="text-[10.5px] text-muted">
                        {s.platform} · {s.device_os_version ?? "OS unknown"} · <span className="font-mono">{s.device_id}</span>
                      </div>
                    </td>
                    <td className="py-2 pr-3 font-mono break-all">
                      {s.app_identifier}
                      <div className="text-[10.5px] text-muted">{s.app_version ?? "version unknown"}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap gap-1">
                        <Badge tone={statusTone(s.status)} title={s.end_reason ?? undefined}>
                          {s.status}
                        </Badge>
                        {s.imported_at && (
                          <Badge tone="info" title={`Imported ${s.imported_at}`}>
                            imported
                          </Badge>
                        )}
                        <RunBadge run={s.saved_run} />
                        {(s.saved_event_count ?? 0) > 0 && (
                          <Badge tone="neutral" title="Events in this session that are saved">
                            <Icon name="bookmark" size={11} /> {s.saved_event_count} saved
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{s.event_count}</td>
                    <td className={`py-2 pr-3 text-right tabular-nums ${s.rejected_count > 0 ? "text-warn" : "text-muted"}`}>{s.rejected_count}</td>
                    <td className={`py-2 pr-3 text-right tabular-nums ${s.diagnostic_count > 0 ? "text-warn" : "text-muted"}`}>{s.diagnostic_count}</td>
                    <td className="py-2 pr-3 text-right text-muted tabular-nums">{s.raw_count}</td>
                    <td className="py-2 pr-4">
                      <div className="flex justify-end gap-1">
                        <a href={href.session(s.id)} className="inline-flex h-7 items-center rounded-[7px] border border-line-strong bg-control px-2.5 text-[12px] font-medium text-ink hover:bg-hover">
                          Open
                        </a>
                        {!active && <SaveRunButton session={s} active={active} onSaved={load} />}
                        <Button onClick={() => setExporting({ kind: "session", sessionId: s.id })}>Export…</Button>
                        <Button kind="ghost" disabled={active} onClick={() => setConfirm({ session: s, saved: [savedInSummary(s)].flatMap((x) => x ?? []) })} title={active ? "Stop the capture before deleting its session" : "Delete from local storage"}>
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
        {list && list.total > PAGE && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2 text-[12px] text-muted">
            <span>{pageText}</span>
            <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              ← Newer
            </Button>
            <Button disabled={offset + PAGE >= list.total} onClick={() => setOffset(offset + PAGE)}>
              Older →
            </Button>
          </div>
        )}
      </Card>

      {confirm && <ConfirmDelete session={confirm.session} saved={confirm.saved} onCancel={() => setConfirm(null)} onConfirm={() => void doDelete(confirm.session, confirm.saved)} />}
      {confirmBulk && (
        <ConfirmBulkDelete totals={selectionTotals(selected, sessions)} saved={confirmBulk} onCancel={() => setConfirmBulk(null)} onConfirm={() => void doBulkDelete(confirmBulk)} />
      )}
      {exporting && <ExportDialog source={exporting} onClose={closeExport} />}
    </>
  );
}

/** Names what is saved in the sessions about to be deleted (nothing when none is). */
function SavedWarning({ saved }: { saved: readonly SavedInSession[] }) {
  const text = savedText(saved);
  if (!text) return null;
  return (
    <p className="mt-2 flex items-start gap-1.5 text-[12.5px] font-medium text-warn">
      <Icon name="bookmark" size={14} className="mt-px flex-none" />
      <span>{text} Retention never deletes saved items; this delete does.</span>
    </p>
  );
}

function ConfirmDelete({ session: s, saved, onCancel, onConfirm }: { session: SessionSummary; saved: readonly SavedInSession[]; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0a122b88] p-6 backdrop-blur-[3px]" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-label="Delete session" onClick={(e) => e.stopPropagation()} className="w-[480px] max-w-full rounded-[14px] border border-line bg-surface p-5 shadow-pop">
        <h2 className="mb-2 font-semibold text-ink">Delete this session?</h2>
        <p className="text-[12.5px] text-ink">
          <span className="font-mono">{s.app_identifier}</span> on {s.device_model ?? s.device_id}, started {formatLocal(s.started_at)}.
        </p>
        <p className="mt-2 text-[12.5px] text-sub">
          This removes its {plural(s.event_count, "event")}, {plural(s.rejected_count, "rejected event")}, {plural(s.diagnostic_count, "diagnostic")} and{" "}
          {plural(s.raw_count, "raw log line")} from local storage. It cannot be
          undone. Export it first to keep a copy.
        </p>
        <SavedWarning saved={saved} />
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

function ConfirmBulkDelete({
  totals: t,
  saved,
  onCancel,
  onConfirm,
}: {
  totals: ReturnType<typeof selectionTotals>;
  saved: readonly SavedInSession[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0a122b88] p-6 backdrop-blur-[3px]" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-label="Delete selected sessions" onClick={(e) => e.stopPropagation()} className="w-[480px] max-w-full rounded-[14px] border border-line bg-surface p-5 shadow-pop">
        <h2 className="mb-2 font-semibold text-ink">
          Delete {plural(t.sessions, "session")}?
        </h2>
        <p className="text-[12.5px] text-sub">
          This removes {plural(t.events, "event")}, {plural(t.rejected, "rejected event")}, {plural(t.diagnostics, "diagnostic")} and {plural(t.rawLines, "raw log line")} from local storage, all at once: if any of them
          started capturing meanwhile, nothing is deleted. It cannot be undone. Export first to keep a copy.
        </p>
        <SavedWarning saved={saved} />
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
  const link = "inline-flex h-7 items-center rounded-[7px] border border-line-strong bg-control px-2.5 text-[12px] font-medium text-ink hover:bg-hover";
  let banner;
  if (state.kind === "error") {
    banner = (
      <Banner tone="error" actions={<Button onClick={onDismiss}>Dismiss</Button>}>
        <p>Import refused: {state.message}</p>
        {state.issues.length > 0 && (
          <ul className="mt-1 list-disc pl-5 font-mono text-[11px] text-error">
            {state.issues.slice(0, 8).map((i, n) => (
              <li key={n} className="break-all">
                {i}
              </li>
            ))}
          </ul>
        )}
      </Banner>
    );
  } else if (state.kind === "exists" || state.kind === "conflict") {
    banner = (
      <Banner
        tone="warn"
        actions={
          <>
            {state.kind === "exists" && state.sessionId && (
              <a href={href.session(state.sessionId)} className={link}>
                Open the stored one
              </a>
            )}
            <Button onClick={() => onCopy(state.text, state.name)} title="New ids for the session, its events and raw lines">
              Import as a copy
            </Button>
            <Button kind="ghost" onClick={onDismiss}>
              Cancel
            </Button>
          </>
        }
      >
        {state.kind === "exists" ? `${state.name}: this session is already in the local history.` : `${state.name}: ${state.message}`}
      </Banner>
    );
  } else {
    const r = state.result;
    banner = (
      <Banner
        tone="ok"
        actions={
          <>
            <a href={href.session(r.session.id)} className={link}>
              Open
            </a>
            <Button kind="ghost" onClick={onDismiss}>
              Dismiss
            </Button>
          </>
        }
      >
        Imported {state.name}: {plural(r.imported.events, "event")}, {plural(r.imported.rawRecords, "raw line")}, {r.imported.rejectedEvents} rejected,{" "}
        {plural(r.imported.diagnostics, "diagnostic")}
        {r.copy ? " (as a copy with new ids)" : ""}
        {r.rawIdsRemapped ? "; raw line ids were renumbered" : ""}
        {r.redacted ? "; the file was redacted" : ""}
        {r.statusChanged ? `; it was exported mid-capture, so its status ${r.statusChanged.from} is stored as ${r.statusChanged.to}` : ""}.
        {r.qaInFile
          ? ` The file carried ${r.qaInFile.findings} QA finding${r.qaInFile.findings === 1 ? "" : "s"} from its own rules; they are not stored. Findings are recomputed with this computer's rules (Rules → Import file loads the file's rules).`
          : ""}
      </Banner>
    );
  }
  return <div className="mb-4">{banner}</div>;
}

/** Milestone 20: a pass report over the selected sessions, in the order they were checked (2 to 6). */
function PassReportButton({ ids }: { ids: string[] }) {
  const state = passButtonState(ids.length);
  if (state.disabled) {
    return (
      <Button size="md" icon="layers" disabled title={state.title}>
        Pass report… ({ids.length})
      </Button>
    );
  }
  return (
    <a
      href={href.passReport(ids)}
      title={state.title}
      className="inline-flex min-h-[38px] items-center justify-center gap-2 rounded-[7px] border border-line-strong bg-control px-[13px] py-2 text-[14px] font-semibold whitespace-nowrap text-ink hover:bg-hover"
    >
      <Icon name="layers" size={16} />
      Pass report… ({ids.length})
    </a>
  );
}
