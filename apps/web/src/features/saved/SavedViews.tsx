/**
 * Small saved-feature pieces used across pages (Milestone 12): the Inspector's
 * bookmark button, the row marker, the Save run dialog and button.
 */
import { useEffect, useId, useRef, useState } from "react";
import { defaultRunName, RUN_NAME_MAX, type SavedRun } from "@nexus-mobile/event-engine/protocol";
import { useActions, useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Button, inputClass } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { formatLocal } from "../sessions/history.ts";

/** Is this event saved? (From the ids the page last read from the agent.) */
export const useIsSaved = (eventId: string | null) => useApp((s) => (eventId ? (s.saved?.eventIds.has(eventId) ?? false) : false));

/** The Inspector's "Save event" toggle. */
export function BookmarkButton({ eventId }: { eventId: string }) {
  const actions = useActions();
  const saved = useIsSaved(eventId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = saved ? "Remove saved event" : "Save event";
  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        aria-pressed={saved}
        aria-label={label}
        title={error ? `${label} failed: ${error}` : label}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await actions.toggleSavedEvent(eventId, !saved);
          setBusy(false);
          setError(r.ok ? null : r.message);
        }}
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-semibold disabled:opacity-45 ${saved ? "border-accent bg-accent-soft text-accent-ink" : "border-line-strong bg-control text-ink hover:bg-hover"}`}
      >
        <Icon name="bookmark" size={14} className={saved ? "fill-current" : ""} />
        {saved ? "Saved" : "Save event"}
      </button>
      {error && (
        <span role="alert" className="text-[11px] text-error">
          Not changed: {error}
        </span>
      )}
    </span>
  );
}

/** Bookmark marker on a list row. */
export function SavedMark({ eventId }: { eventId: string }) {
  const saved = useIsSaved(eventId);
  if (!saved) return null;
  return (
    <span className="text-accent-ink" title="Saved event">
      <Icon name="bookmark" size={12} className="fill-current" />
      <span className="sr-only">Saved event</span>
    </span>
  );
}

/** Badge for a session that is a saved run. */
export function RunBadge({ run }: { run: { name: string; isBaseline: boolean } | null | undefined }) {
  if (!run) return null;
  return (
    <Badge tone="info" title={`Saved run: ${run.name}${run.isBaseline ? " (baseline)" : ""}`}>
      <Icon name="flag" size={11} />
      {run.isBaseline ? "baseline run" : "saved run"}
    </Badge>
  );
}

/**
 * "Save run…" for a session. Disabled while it captures. Once saved it shows
 * the run's name with a link to Saved runs.
 */
export function SaveRunButton({
  session,
  active,
  onSaved,
  size = "sm",
}: {
  session: { id: string; app_identifier: string; started_at: string; saved_run?: { id: string; name: string } | null };
  active: boolean;
  onSaved?: (run: SavedRun) => void;
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const [justSaved, setJustSaved] = useState<SavedRun | null>(null);
  const existing = justSaved ? { id: justSaved.id, name: justSaved.name } : (session.saved_run ?? null);
  if (existing) {
    return (
      <a href={href.runs()} title={`Saved as the run “${existing.name}”`} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[12px] font-medium text-accent-ink hover:underline">
        <Icon name="flag" size={13} /> Saved run
      </a>
    );
  }
  return (
    <>
      <Button size={size} icon="flag" disabled={active} title={active ? "Stop the capture to save it as a run" : "Name this session and keep it as a run to compare with a baseline"} onClick={() => setOpen(true)}>
        Save run…
      </Button>
      {open && (
        <SaveRunDialog
          session={session}
          onClose={() => setOpen(false)}
          onSaved={(r) => {
            setOpen(false);
            setJustSaved(r);
            onSaved?.(r);
          }}
        />
      )}
    </>
  );
}

export function SaveRunDialog({
  session,
  onClose,
  onSaved,
}: {
  session: { id: string; app_identifier: string; started_at: string };
  onClose: () => void;
  onSaved: (run: SavedRun) => void;
}) {
  const api = useApi();
  const actions = useActions();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const inputId = useId();
  const [name, setName] = useState(() => defaultRunName(session.app_identifier, session.started_at, formatLocal));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return setError("Give the run a name.");
    setBusy(true);
    try {
      const r = await api.createRun(session.id, trimmed);
      void actions.loadSaved();
      onSaved(r.run);
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "session_active"
          ? "Stop the capture first: a run is a finished capture."
          : e instanceof ApiError && e.code === "already_saved"
            ? "This session is already a saved run."
            : e instanceof Error
              ? e.message
              : String(e),
      );
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[480px] max-w-[calc(100vw-40px)] rounded-[14px] border border-line bg-surface p-0 text-ink shadow-pop backdrop:bg-[#0a122b88]"
    >
      <form
        className="flex flex-col gap-3 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id={titleId} className="font-semibold">
          Save run
        </h2>
        <p className="text-[12.5px] text-sub">
          Keeps this session as a named run. Its QA findings are frozen with the current rules, so a comparison with a baseline does not change when the rules do. Retention does
          not delete a saved run.
        </p>
        <label htmlFor={inputId} className="text-[12px] font-semibold text-sub">
          Name
        </label>
        <input id={inputId} className={inputClass} value={name} maxLength={RUN_NAME_MAX} autoFocus onChange={(e) => setName(e.target.value)} />
        {error && (
          <p role="alert" className="text-[12px] text-error">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save run"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
