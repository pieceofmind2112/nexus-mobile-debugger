/**
 * Sequences (Milestone 17).
 * - `#/sequences`: stored sequences grouped by app; New sequence; Import.
 * - `#/sequences/new/<app>` and `#/sequences/<id>[/test/<sessionId>]`: the
 *   builder (left) and a test on a stored capture (right).
 *
 * A saved sequence with no unsaved edit is tested by the agent
 * (`GET /api/sequences/:id/test`); a draft is tested here, with the same
 * engine, on the capture's events read from the agent. Captured values render
 * as text only.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  compareEventOrder,
  DEFAULT_IGNORED_EVENTS,
  evaluateSequence,
  newSequence,
  sequenceFileName,
  SequenceWindowError,
  SEQUENCE_LIMITS,
  type NormalizedEvent,
  type SavedRunWithSession,
  type Sequence,
  type SequenceTestResult,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Banner, Button, Card, IconButton, inputClass, SectionLabel } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { downloadText } from "../export/download.ts";
import { deviceTime } from "../live-events/format.ts";
import { formatLocal } from "../sessions/history.ts";
import {
  addCondition,
  addIgnored,
  addStep,
  captureOptions,
  checkDraft,
  copyName,
  groupByApp,
  moveStep,
  noAttemptText,
  removeCondition,
  removeIgnored,
  removeStep,
  resetIgnored,
  sameSequence,
  sequenceFromFile,
  setDescription,
  summaryText,
  updateCondition,
  updateStep,
  type CaptureOption,
} from "./model.ts";
import { ReportLink } from "../report/ReportLink.tsx";
import { AttemptCard, ATTEMPT_TONE } from "./SequenceResult.tsx";
import { useSequences, useSessionEvents } from "./useSequences.ts";

const NO_EVENTS: readonly NormalizedEvent[] = [];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const linkButton = "inline-flex h-7 items-center gap-1 rounded-[7px] border border-line-strong bg-control px-2.5 text-[12px] font-semibold text-ink hover:bg-hover";

// --- list ---------------------------------------------------------------------------------

export function SequencesPage({ recentPackages }: { recentPackages: () => string[] }) {
  const api = useApi();
  const list = useSequences(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const groups = list.state === "ok" ? groupByApp(list.data) : [];

  const importFile = async (file: File) => {
    const c = sequenceFromFile(await file.text());
    if (!c.ok) {
      setError(`${file.name}: ${c.issues[0]}`);
      return;
    }
    try {
      const s = await api.createSequence(c.value);
      window.location.hash = href.sequence(s.id);
    } catch (e) {
      setError(e instanceof ApiError && e.code === "name_taken" ? `${e.message}. Rename it in the file, or delete the other one first.` : errText(e));
    }
  };

  return (
    <>
      <PageIntro
        page="Sequences"
        description="An expected journey of one app, as ordered steps. Test it on a saved run or a stored session, or follow it live on the Live debugger."
        actions={
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-hidden
              tabIndex={-1}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importFile(f);
              }}
            />
            <Button icon="upload" onClick={() => fileRef.current?.click()}>
              Import
            </Button>
          </>
        }
      />
      {error && (
        <div className="mb-4">
          <Banner tone="error" actions={<Button onClick={() => setError(null)}>Dismiss</Button>}>
            {error}
          </Banner>
        </div>
      )}
      <div className="grid gap-5 min-[1280px]:grid-cols-[minmax(0,1.6fr)_minmax(320px,1fr)]">
        <Card title="Sequences" icon="order" count={list.state === "ok" ? list.data.length : undefined} bodyClassName="">
          {list.state === "loading" && <p className="p-5 text-[13px] text-muted">Loading…</p>}
          {list.state === "error" && (
            <div className="p-4">
              <Banner tone="error">Could not read the sequences: {list.message}</Banner>
            </div>
          )}
          {list.state === "ok" && groups.length === 0 && (
            <div className="p-5 text-[13px] text-sub">
              <p className="font-medium text-ink">No sequences yet.</p>
              <p className="mt-1">Start one for an app on the right, or import a sequence file.</p>
            </div>
          )}
          {groups.map((g) => (
            <section key={g.app} className="border-b border-line px-4 py-3 last:border-b-0">
              <h2 className="mb-1.5 flex items-center gap-2 font-mono text-[13px] font-semibold text-ink">
                {g.app}
                <a href={href.newSequence(g.app)} className="ml-auto font-sans text-[12px] font-semibold text-accent-ink hover:underline">
                  + New for this app
                </a>
              </h2>
              <ul className="flex flex-col">
                {g.sequences.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-2 border-t border-line py-2 first:border-t-0">
                    <a href={href.sequence(s.id)} className="min-w-0 text-[14px] font-semibold break-words text-accent-ink hover:underline">
                      {s.sequence.name}
                    </a>
                    <Badge>{`${s.sequence.steps.length} step${s.sequence.steps.length === 1 ? "" : "s"}`}</Badge>
                    <Badge tone={s.sequence.strict ? "info" : "neutral"}>{s.sequence.strict ? "strict" : "order only"}</Badge>
                    <span className="ml-auto text-[12px] text-muted">updated {formatLocal(s.updatedAt)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </Card>
        <NewSequenceCard recentPackages={recentPackages} known={groups.map((g) => g.app)} />
      </div>
    </>
  );
}

/** Choose the app a new sequence is for: apps with sequences or rules, recent apps, or typed. */
function NewSequenceCard({ recentPackages, known }: { recentPackages: () => string[]; known: string[] }) {
  const api = useApi();
  const streamApp = useApp((s) => s.stream.byId.values().next().value?.app.packageName ?? null);
  const [ruleApps, setRuleApps] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    api.ruleSets().then(
      (r) => setRuleApps(r.ruleSets.map((x) => x.appIdentifier)),
      () => setRuleApps([]),
    );
  }, [api]);
  const apps = [...new Set([streamApp, ...known, ...ruleApps, ...recentPackages()].filter((x): x is string => !!x))];
  return (
    <Card title="New sequence" icon="order" bodyClassName="p-4">
      <p className="mb-3 text-[13px] text-sub">A sequence belongs to one app (Android package or iOS bundle ID).</p>
      {apps.length > 0 && (
        <ul className="mb-4 flex flex-col gap-1">
          {apps.map((a) => (
            <li key={a}>
              <a href={href.newSequence(a)} className="font-mono text-[12.5px] text-accent-ink hover:underline">
                {a}
              </a>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) window.location.hash = href.newSequence(typed.trim());
        }}
      >
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="com.example.app" aria-label="App package or bundle ID" spellCheck={false} className={`${inputClass} min-w-0 flex-1 font-mono`} />
        <Button type="submit" disabled={!typed.trim()}>
          New sequence
        </Button>
      </form>
    </Card>
  );
}

// --- one sequence ---------------------------------------------------------------------------

type Notice = { tone: "error" | "warn" | "ok" | "info"; text: string; reload?: boolean } | null;

export function SequencePage({ sequenceId, app, sessionId }: { sequenceId: string | null; app: string | null; sessionId: string | null }) {
  const list = useSequences(null);
  const stored = sequenceId && list.state === "ok" ? (list.data.find((s) => s.id === sequenceId) ?? null) : null;
  if (sequenceId && list.state === "loading") return <p className="text-[13px] text-muted">Loading…</p>;
  if (sequenceId && list.state === "error") return <Banner tone="error">Could not read the sequence: {list.message}</Banner>;
  if (sequenceId && !stored) {
    return (
      <Banner tone="warn" actions={<a href={href.sequences()} className={linkButton}>All sequences</a>}>
        This sequence does not exist (it may have been deleted).
      </Banner>
    );
  }
  const appId = stored?.sequence.appIdentifier ?? app!;
  const siblings = list.state === "ok" ? list.data.filter((s) => s.sequence.appIdentifier === appId) : [];
  return <Editor stored={stored} app={appId} routeSessionId={sessionId} siblings={siblings} reloadList={list.reload} />;
}

function Editor({
  stored,
  app,
  routeSessionId,
  siblings,
  reloadList,
}: {
  stored: StoredSequence | null;
  app: string;
  routeSessionId: string | null;
  siblings: StoredSequence[];
  reloadList: () => void;
}) {
  const api = useApi();
  const [draft, setDraft] = useState<Sequence>(() => stored?.sequence ?? newSequence(app));
  /** The stored revision the draft started from (null: not saved yet). */
  const [base, setBase] = useState<StoredSequence | null>(stored);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<null | "save" | "delete" | "duplicate">(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dirty = !base || !sameSequence(draft, base.sequence);

  // Another tab saved a newer revision: follow it when nothing is unsaved here (state derived during render),
  // otherwise say so below; saving would be refused with sequence_changed.
  const newerElsewhere = stored !== null && base !== null && stored.revision > base.revision;
  if (newerElsewhere && !dirty) {
    setBase(stored);
    setDraft(stored.sequence);
  }

  const check = checkDraft(draft);
  const save = async () => {
    if (!check.ok) return;
    setBusy("save");
    setNotice(null);
    try {
      if (!base) {
        const s = await api.createSequence(check.value);
        reloadList();
        window.location.hash = href.sequence(s.id, routeSessionId);
        return;
      }
      const s = await api.updateSequence(base.id, check.value, base.revision);
      setBase(s);
      setDraft(s.sequence);
      setNotice({ tone: "ok", text: `Saved (revision ${s.revision}).` });
    } catch (e) {
      if (e instanceof ApiError && e.code === "sequence_changed") setNotice({ tone: "error", text: e.message, reload: true });
      else setNotice({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const reloadStored = () => {
    if (stored) {
      setBase(stored);
      setDraft(stored.sequence);
    }
    setNotice(null);
    reloadList();
  };
  const remove = async () => {
    if (!base) return;
    setBusy("delete");
    try {
      await api.deleteSequence(base.id);
      window.location.hash = href.sequences();
    } catch (e) {
      setNotice({ tone: "error", text: errText(e) });
      setBusy(null);
    }
  };
  const duplicate = async () => {
    if (!check.ok) return;
    setBusy("duplicate");
    try {
      const s = await api.createSequence({ ...check.value, name: copyName(check.value.name, siblings.map((x) => x.sequence.name)) });
      window.location.hash = href.sequence(s.id, routeSessionId);
    } catch (e) {
      setNotice({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageIntro
        page="Sequences"
        title={base ? base.sequence.name : "New sequence"}
        description={
          <>
            <span className="font-mono">{app}</span>
            {base && ` · revision ${base.revision} · updated ${formatLocal(base.updatedAt)}`}
            {dirty && " · unsaved changes"}
          </>
        }
        actions={
          <>
            <a href={href.sequences()} className={linkButton}>
              All sequences
            </a>
            {base && (
              <Button icon="download" onClick={() => downloadText(sequenceFileName(base.sequence), `${JSON.stringify(base.sequence, null, 2)}\n`, "application/json")}>
                Export
              </Button>
            )}
            {base && (
              <Button icon="copy" disabled={!check.ok || busy !== null} onClick={() => void duplicate()}>
                Duplicate
              </Button>
            )}
            {base &&
              (confirmDelete ? (
                <>
                  <Button kind="danger" disabled={busy !== null} onClick={() => void remove()}>
                    Delete “{base.sequence.name}”
                  </Button>
                  <Button kind="ghost" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button icon="trash" onClick={() => setConfirmDelete(true)}>
                  Delete
                </Button>
              ))}
            <Button kind="primary" icon="check" disabled={!check.ok || !dirty || busy !== null || newerElsewhere} onClick={() => void save()}>
              {busy === "save" ? "Saving…" : base ? "Save" : "Create"}
            </Button>
          </>
        }
      />
      {newerElsewhere && dirty && (
        <div className="mb-4">
          <Banner tone="warn" actions={<Button onClick={reloadStored}>Reload</Button>}>
            This sequence was saved elsewhere (revision {stored.revision}), so saving here is refused. Reload it to see that version; your unsaved changes here would be lost.
          </Banner>
        </div>
      )}
      {/* A refused save repeats the saved-elsewhere banner above; show that one only. */}
      {notice && !(notice.reload && newerElsewhere && dirty) && (
        <div className="mb-4">
          <Banner
            tone={notice.tone}
            actions={
              <>
                {notice.reload && <Button onClick={reloadStored}>Reload</Button>}
                <Button onClick={() => setNotice(null)}>Dismiss</Button>
              </>
            }
          >
            {notice.text}
          </Banner>
        </div>
      )}
      <TestArea app={app} stored={base} dirty={dirty} draft={draft} check={check} routeSessionId={routeSessionId}>
        {(names, params) => <Builder draft={draft} setDraft={setDraft} issues={check.ok ? [] : check.issues} eventNames={names} parameterNames={params} />}
      </TestArea>
    </>
  );
}

// --- builder ---------------------------------------------------------------------------------

function Builder({
  draft,
  setDraft,
  issues,
  eventNames,
  parameterNames,
}: {
  draft: Sequence;
  setDraft: (s: Sequence) => void;
  issues: string[];
  eventNames: string[];
  parameterNames: string[];
}) {
  const [ignoreText, setIgnoreText] = useState("");
  const listId = "nx-seq-event-names";
  const paramListId = "nx-seq-param-names";
  const label = "mb-1 block text-[12px] font-semibold text-ink";
  return (
    <Card title="Expected sequence" icon="order" bodyClassName="p-4">
      <datalist id={listId}>
        {eventNames.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <datalist id={paramListId}>
        {parameterNames.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <label className={label} htmlFor="nx-seq-name">
        Name
      </label>
      <input
        id="nx-seq-name"
        value={draft.name}
        maxLength={SEQUENCE_LIMITS.nameChars}
        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        className={`${inputClass} w-full`}
        aria-invalid={draft.name.trim() === ""}
      />
      <label className={`${label} mt-3`} htmlFor="nx-seq-desc">
        Description <span className="font-normal text-muted">(optional)</span>
      </label>
      <textarea
        id="nx-seq-desc"
        rows={2}
        value={draft.description ?? ""}
        maxLength={SEQUENCE_LIMITS.descriptionChars}
        onChange={(e) => setDraft(setDescription(draft, e.target.value))}
        className={`${inputClass} w-full`}
      />
      <label className="mt-3 flex items-start gap-2 text-[13px] text-ink">
        <input type="checkbox" className="mt-0.5" checked={draft.strict} onChange={(e) => setDraft({ ...draft, strict: e.target.checked })} />
        <span>
          <span className="font-semibold">Strict:</span> flag other events between the steps, and duplicates of a step.
          <span className="block text-[12px] text-sub">Off: only the order of the steps is checked.</span>
        </span>
      </label>

      <SectionLabel className="mt-5 mb-1.5">Steps</SectionLabel>
      <ol className="flex flex-col gap-2.5">
        {draft.steps.map((st, i) => (
          <li key={i} className="rounded-[9px] border border-line bg-soft p-3">
            <div className="flex items-start gap-2">
              <span className="pt-1.5 font-mono text-[13px] text-accent-ink">{i + 1}</span>
              <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-2">
                <input
                  value={st.eventName}
                  list={listId}
                  placeholder="event name"
                  aria-label={`Event name for step ${i + 1}`}
                  spellCheck={false}
                  maxLength={SEQUENCE_LIMITS.eventNameChars}
                  aria-invalid={st.eventName.trim() === ""}
                  onChange={(e) => setDraft(updateStep(draft, i, { eventName: e.target.value }))}
                  className={`${inputClass} min-w-0 font-mono`}
                />
                <input
                  value={st.label ?? ""}
                  placeholder="label (optional)"
                  aria-label={`Label for step ${i + 1}`}
                  maxLength={SEQUENCE_LIMITS.labelChars}
                  onChange={(e) => setDraft(updateStep(draft, i, { label: e.target.value }))}
                  className={`${inputClass} min-w-0`}
                />
              </div>
              <div className="flex flex-none items-center">
                <IconButton icon="chevron" label={`Move step ${i + 1} up`} className="-rotate-90" disabled={i === 0} onClick={() => setDraft(moveStep(draft, i, -1))} />
                <IconButton icon="chevron" label={`Move step ${i + 1} down`} className="rotate-90" disabled={i === draft.steps.length - 1} onClick={() => setDraft(moveStep(draft, i, 1))} />
                <IconButton icon="close" label={`Remove step ${i + 1}`} disabled={draft.steps.length <= 1} onClick={() => setDraft(removeStep(draft, i))} />
              </div>
            </div>
            {(st.conditions ?? []).map((c, k) => {
              const mode = c.equals === undefined ? "present" : "equals";
              return (
                <div key={k} className="mt-2 ml-6 flex flex-wrap items-center gap-2 text-[12.5px]">
                  <input
                    value={c.parameter}
                    list={paramListId}
                    placeholder="parameter"
                    aria-label={`Step ${i + 1} condition ${k + 1}: parameter`}
                    spellCheck={false}
                    aria-invalid={c.parameter.trim() === ""}
                    onChange={(e) => setDraft(updateCondition(draft, i, k, { parameter: e.target.value }))}
                    className={`${inputClass} w-40 font-mono`}
                  />
                  <select
                    value={mode}
                    aria-label={`Step ${i + 1} condition ${k + 1}: check`}
                    onChange={(e) => setDraft(updateCondition(draft, i, k, { mode: e.target.value as "present" | "equals" }))}
                    className={inputClass}
                  >
                    <option value="present">is present</option>
                    <option value="equals">equals</option>
                  </select>
                  {mode === "equals" && (
                    <>
                      <input
                        value={c.equals ?? ""}
                        placeholder="logged text"
                        aria-label={`Step ${i + 1} condition ${k + 1}: value`}
                        spellCheck={false}
                        maxLength={SEQUENCE_LIMITS.valueChars}
                        onChange={(e) => setDraft(updateCondition(draft, i, k, { equals: e.target.value }))}
                        className={`${inputClass} w-44 font-mono`}
                      />
                      <label className="flex items-center gap-1 text-sub">
                        <input type="checkbox" checked={c.ignoreCase ?? false} onChange={(e) => setDraft(updateCondition(draft, i, k, { ignoreCase: e.target.checked }))} />
                        ignore case
                      </label>
                    </>
                  )}
                  <IconButton icon="close" label={`Remove step ${i + 1} condition ${k + 1}`} onClick={() => setDraft(removeCondition(draft, i, k))} />
                </div>
              );
            })}
            {(st.conditions ?? []).length < SEQUENCE_LIMITS.conditionsPerStep && (
              <button type="button" className="mt-2 ml-6 text-[12px] font-semibold text-accent-ink hover:underline" onClick={() => setDraft(addCondition(draft, i))}>
                + Condition
              </button>
            )}
          </li>
        ))}
      </ol>
      <Button className="mt-2.5" icon="order" disabled={draft.steps.length >= SEQUENCE_LIMITS.steps} onClick={() => setDraft(addStep(draft))}>
        Add step
      </Button>

      <SectionLabel className="mt-5 mb-1.5">Ignored between steps</SectionLabel>
      <p className="mb-2 text-[12px] text-sub">{draft.strict ? "These events are never flagged as unexpected." : "Only used in strict mode."}</p>
      <ul className="mb-2 flex flex-wrap gap-1.5">
        {draft.ignoredEvents.map((n) => (
          <li key={n} className="inline-flex items-center gap-1 rounded-[5px] border border-line bg-soft py-px pr-0.5 pl-1.5 font-mono text-[12px] text-ink">
            {n}
            <button type="button" aria-label={`Stop ignoring ${n}`} className="rounded p-0.5 text-muted hover:text-ink" onClick={() => setDraft(removeIgnored(draft, n))}>
              <Icon name="close" size={12} />
            </button>
          </li>
        ))}
        {draft.ignoredEvents.length === 0 && <li className="text-[12px] text-muted">None.</li>}
      </ul>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setDraft(addIgnored(draft, ignoreText));
          setIgnoreText("");
        }}
      >
        <input
          value={ignoreText}
          list={listId}
          onChange={(e) => setIgnoreText(e.target.value)}
          placeholder="event name"
          aria-label="Event to ignore"
          spellCheck={false}
          className={`${inputClass} w-48 font-mono`}
        />
        <Button type="submit" disabled={!ignoreText.trim() || draft.ignoredEvents.length >= SEQUENCE_LIMITS.ignoredEvents}>
          Ignore
        </Button>
        <Button kind="ghost" disabled={sameSequence(resetIgnored(draft), draft)} onClick={() => setDraft(resetIgnored(draft))} title={DEFAULT_IGNORED_EVENTS.join(", ")}>
          Reset to defaults
        </Button>
      </form>

      {issues.length > 0 && (
        <div className="mt-4">
          <Banner tone="warn">
            <p className="font-medium">Not valid yet:</p>
            <ul className="mt-0.5 list-disc pl-4 text-[12px]">
              {issues.slice(0, 5).map((x) => (
                <li key={x} className="break-words">
                  {x}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
    </Card>
  );
}

// --- test --------------------------------------------------------------------------------------

type TestState = { state: "idle" } | { state: "loading" } | { state: "ok"; result: SequenceTestResult; open: boolean; by: "agent" | "page" } | { state: "error"; message: string };

function TestArea({
  app,
  stored,
  dirty,
  draft,
  check,
  routeSessionId,
  children,
}: {
  app: string;
  stored: StoredSequence | null;
  dirty: boolean;
  draft: Sequence;
  check: ReturnType<typeof checkDraft>;
  routeSessionId: string | null;
  children: (eventNames: string[], parameterNames: string[]) => ReactNode;
}) {
  const api = useApi();
  const sessionsChangedAt = useApp((s) => s.sessionsChangedAt);
  const savedChangedAt = useApp((s) => s.savedChangedAt);
  const capture = useApp((s) => s.capture);
  const [captures, setCaptures] = useState<{ runs: SavedRunWithSession[]; sessions: SessionSummary[] } | null>(null);
  const [capturesError, setCapturesError] = useState<string | null>(null);
  /** A new (unsaved) sequence keeps the chosen capture here; a saved one keeps it in the route. */
  const [picked, setPicked] = useState<string | null>(routeSessionId);
  /** The window belongs to one capture: choosing another resets it. */
  const [win, setWin] = useState<{ sessionId: string | null; from: string; to: string }>({ sessionId: null, from: "", to: "" });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([api.savedRuns(), api.sessions(200)]).then(
      ([r, s]) => live && (setCaptures({ runs: r.runs, sessions: s.sessions }), setCapturesError(null)),
      (e: unknown) => live && setCapturesError(errText(e)),
    );
    return () => {
      live = false;
    };
    // A capture starting or stopping changes which sessions are "capturing".
  }, [api, sessionsChangedAt, savedChangedAt, capture?.captures.length]);

  const options: CaptureOption[] = useMemo(() => (captures ? captureOptions(app, captures.runs, captures.sessions) : []), [app, captures]);
  const sessionId = (stored ? routeSessionId : picked) ?? options[0]?.sessionId ?? null;
  const from = win.sessionId === sessionId ? win.from : "";
  const to = win.sessionId === sessionId ? win.to : "";
  const setFrom = (v: string) => setWin({ sessionId, from: v, to });
  const setTo = (v: string) => setWin({ sessionId, from, to: v });
  const option = options.find((o) => o.sessionId === sessionId) ?? null;
  const { load: eventsLoad, truncated, reload: reloadEvents } = useSessionEvents(sessionId);
  const events: readonly NormalizedEvent[] = useMemo(() => (eventsLoad?.state === "ok" ? eventsLoad.data : NO_EVENTS), [eventsLoad]);
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  // The window selects list the events in the test's order (device time, then received time, then id).
  const ordered = useMemo(() => [...events].sort(compareEventOrder), [events]);
  const eventNames = useMemo(() => [...new Set(events.map((e) => e.eventName))].sort(), [events]);
  const parameterNames = useMemo(() => [...new Set(events.flatMap((e) => e.parameters.map((p) => p.name)))].sort(), [events]);

  const choose = (sid: string) => {
    if (stored) window.location.hash = href.sequence(stored.id, sid);
    else setPicked(sid);
  };

  const byAgent = stored !== null && !dirty;
  const [agentTest, setAgentTest] = useState<{ key: string; value: TestState } | null>(null);
  const agentKey = `${stored?.id}|${stored?.revision}|${sessionId}|${from}|${to}|${nonce}`;
  useEffect(() => {
    if (!byAgent || !stored || !sessionId) return;
    let live = true;
    api.testSequence(stored.id, sessionId, { from: from || null, to: to || null }).then(
      (r) => live && setAgentTest({ key: agentKey, value: { state: "ok", result: r.result, open: r.open, by: "agent" } }),
      (e: unknown) => live && setAgentTest({ key: agentKey, value: { state: "error", message: errText(e) } }),
    );
    return () => {
      live = false;
    };
  }, [api, byAgent, stored, sessionId, from, to, agentKey]);

  const pageTest: TestState = useMemo(() => {
    if (byAgent || !sessionId) return { state: "idle" };
    if (!check.ok) return { state: "error", message: "The sequence is not valid yet (see the builder)." };
    if (eventsLoad?.state !== "ok") return eventsLoad?.state === "error" ? { state: "error", message: eventsLoad.message } : { state: "loading" };
    const open = option?.capturing ?? false;
    try {
      return { state: "ok", result: evaluateSequence(events, check.value, { from: from || null, to: to || null, open }), open, by: "page" };
    } catch (e) {
      return { state: "error", message: e instanceof SequenceWindowError ? e.message : errText(e) };
    }
  }, [byAgent, sessionId, check, eventsLoad, events, from, to, option?.capturing]);

  const test: TestState = byAgent ? (agentTest?.key === agentKey ? agentTest.value : { state: "loading" }) : pageTest;
  const shownSequence = byAgent && stored ? stored.sequence : check.ok ? check.value : draft;

  return (
    <div className="grid items-start gap-5 min-[1280px]:grid-cols-[minmax(380px,0.85fr)_minmax(0,1.5fr)]">
      {children(eventNames, parameterNames)}
      <Card
        title="Test"
        icon="check"
        actions={
          test.state === "ok" ? (
            <Badge tone={test.result.attempts.length === 0 ? "error" : ATTEMPT_TONE[test.result.attempts.at(-1)!.status]}>{summaryText(test.result)}</Badge>
          ) : undefined
        }
        bodyClassName="p-4"
      >
        {capturesError && <Banner tone="error">Could not list the captures: {capturesError}</Banner>}
        {captures && options.length === 0 && (
          <p className="text-[13px] text-sub">
            No stored capture of <span className="font-mono">{app}</span> yet. Capture it on the{" "}
            <a href={href.live()} className="text-accent-ink hover:underline">
              Live debugger
            </a>
            , or import a session export on Sessions.
          </p>
        )}
        {options.length > 0 && (
          <div className="flex flex-col gap-3">
            <div>
              <label className="mb-1 block text-[12px] font-semibold text-ink" htmlFor="nx-seq-capture">
                Capture
              </label>
              <select id="nx-seq-capture" value={sessionId ?? ""} onChange={(e) => choose(e.target.value)} className={`${inputClass} w-full`}>
                {options.some((o) => o.kind === "run") && (
                  <optgroup label="Saved runs">
                    {options
                      .filter((o) => o.kind === "run")
                      .map((o) => (
                        <option key={o.sessionId} value={o.sessionId}>
                          {o.label}
                          {o.baseline ? " (baseline)" : ""}
                        </option>
                      ))}
                  </optgroup>
                )}
                {options.some((o) => o.kind === "session") && (
                  <optgroup label="Sessions">
                    {options
                      .filter((o) => o.kind === "session")
                      .map((o) => (
                        <option key={o.sessionId} value={o.sessionId}>
                          {o.label}
                          {o.capturing ? " (capturing)" : ""}
                        </option>
                      ))}
                  </optgroup>
                )}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <WindowSelect id="nx-seq-from" label="Start at" value={from} onChange={setFrom} events={ordered} empty="First event" />
              <WindowSelect id="nx-seq-to" label="End at" value={to} onChange={setTo} events={ordered} empty="Last event" />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-sub">
              <Button
                icon="refresh"
                onClick={() => {
                  reloadEvents();
                  setNonce((n) => n + 1);
                }}
              >
                Refresh
              </Button>
              {sessionId && (
                <a href={href.session(sessionId)} className="text-accent-ink hover:underline">
                  Open in Session Timeline
                </a>
              )}
              {sessionId && <ReportLink sessionId={sessionId} capturing={option?.capturing ?? false} sequence={stored?.id ?? null} />}
              <span className="ml-auto">
                {test.state === "ok" && (test.by === "agent" ? "Tested by the agent on the saved sequence." : "Tested here on your unsaved draft.")}
              </span>
            </div>
            {truncated && <Banner tone="warn">Only the first 50,000 events are listed here; a saved sequence's test by the agent covers them all.</Banner>}
            {option?.capturing && <Banner tone="info">This session is still capturing: steps not reached yet in the last attempt show as waiting. Refresh to include new events.</Banner>}
            <TestResult test={test} sequence={shownSequence} events={byId} sessionId={sessionId} />
          </div>
        )}
      </Card>
    </div>
  );
}

function WindowSelect({ id, label, value, onChange, events, empty }: { id: string; label: string; value: string; onChange: (v: string) => void; events: NormalizedEvent[]; empty: string }) {
  return (
    <div className="min-w-0">
      <label className="mb-1 block text-[12px] font-semibold text-ink" htmlFor={id}>
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputClass} w-full`}>
        <option value="">{empty}</option>
        {events.map((e) => (
          <option key={e.id} value={e.id}>
            {deviceTime(e)} · {e.eventName}
          </option>
        ))}
      </select>
    </div>
  );
}

function TestResult({ test, sequence, events, sessionId }: { test: TestState; sequence: Sequence; events: ReadonlyMap<string, NormalizedEvent>; sessionId: string | null }) {
  if (test.state === "idle") return null;
  if (test.state === "loading") return <p className="text-[13px] text-muted">Testing…</p>;
  if (test.state === "error") return <Banner tone="error">{test.message}</Banner>;
  const r = test.result;
  const target = { kind: "link" as const, href: (eventId: string) => href.session(sessionId ?? "", eventId) };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12.5px] text-sub">
        {r.windowEventCount} event{r.windowEventCount === 1 ? "" : "s"} tested · {sequence.steps.length} step{sequence.steps.length === 1 ? "" : "s"} ·{" "}
        {sequence.strict ? "strict" : "order only"}
        {r.beforeFirstAttempt > 0 && ` · ${r.beforeFirstAttempt} before the first attempt`}
      </p>
      {r.attempts.length === 0 && r.stepCounts && <Banner tone="warn">No attempt: {noAttemptText(sequence.steps, r.stepCounts)}</Banner>}
      {r.attempts.map((a, i) => (
        <AttemptCard key={`${a.index}|${a.startEventId}`} attempt={a} sequence={sequence} events={events} target={target} latest={i === r.attempts.length - 1 && r.attempts.length > 1} />
      ))}
    </div>
  );
}
