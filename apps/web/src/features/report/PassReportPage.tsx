/**
 * Milestone 20: the QA pass report over 2–6 stopped captures. The setup panel
 * (left, never printed) orders the captures and picks each one's sections,
 * the redaction and the reviewer's verdict; the report (right) is exactly what
 * prints, always in the light theme.
 *
 * Nothing is stored: the report is built from what the agent stored each time
 * the page opens, and the URL carries the selection. Every read goes through
 * one limiter, so at most 2 reach the agent at a time. Print stays disabled
 * until every part of every capture has loaded: a partial pass never prints.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ALL_REDACTION_RULES,
  type NormalizedEvent,
  type SavedRunWithSession,
  type SequenceTestResult,
  type SessionDetail,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Banner, Button, Card, inputClass } from "../../components/ui.tsx";
import { activeRules, type RedactionChoice } from "../export/model.ts";
import { loadAllEvents } from "../sessions/timeline.ts";
import { formatLocal } from "../sessions/history.ts";
import { loadReportReviewer } from "../../lib/prefs.ts";
import { plural } from "../../lib/plural.ts";
import { comparisonChoices, currentQa, frozenQa, MAX_REPORT_SEQUENCES, printState, reportBlocked, sessionLabel, toggleSequence, type LoadPart, type ReportInput, type ReportQa, type Reviewer } from "./model.ts";
import {
  addCapture,
  buildPassReport,
  createLimiter,
  DEFAULT_PASS_NAME,
  MAX_PASS_CAPTURES,
  MAX_PASS_NAME,
  MIN_PASS_CAPTURES,
  moveCapture,
  passInputError,
  type PassReportModel,
} from "./pass.ts";
import { PassDocument } from "./PassDocument.tsx";
import { ComparisonChoice, RedactionSetup, ReviewerFields, usePrintLight } from "./ReportPage.tsx";

interface CaptureBase {
  session: SessionDetail;
  run: SavedRunWithSession | null;
  /** The app's runs (comparison choices). */
  runs: SavedRunWithSession[];
  sequences: StoredSequence[];
  qa: ReportQa;
  events: NormalizedEvent[];
  readAt: Date;
}

interface CaptureOpts {
  sequences: string[];
  compareOn: boolean;
  againstId: string | null;
  appendix: boolean;
}

type Load<T> = { state: "loading"; detail?: string } | { state: "ok"; value: T } | { state: "error"; message: string };
type Comparison = NonNullable<ReportInput["comparison"]>;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_OPTS: CaptureOpts = { sequences: [], compareOn: false, againstId: null, appendix: false };

/** A capture's comparison, as `<run>|<against>`, when it is on (saved runs only). */
function compareKeyOf(bases: Record<string, Load<CaptureBase>>, opts: Record<string, CaptureOpts>, id: string): string | null {
  const b = bases[id];
  const o = opts[id];
  return b?.state === "ok" && b.value.run && o?.compareOn && o.againstId ? `${b.value.run.id}|${o.againstId}` : null;
}

/**
 * The pass page keeps the URL in step with its selection (replaceState), and
 * that must not remount it. A pass link the page did not write itself (pasted,
 * or followed from another link) is a new pass, so it gets a new key.
 */
let writtenHash: string | null = null;
let pageKey = "";
export function passPageKey(hash: string): string {
  if (hash !== writtenHash) pageKey = hash;
  return pageKey;
}
/** Records a pass link the page wrote itself, which keeps its key. */
export function notePassHash(hash: string): void {
  writtenHash = hash;
}

export function PassReportPage({ sessionIds, name: initialName, sequenceIds, notice }: { sessionIds: string[]; name: string | null; sequenceIds: string[]; notice: string | null }) {
  const api = useApi();
  const limit = useMemo(() => createLimiter(2), []);
  const [ids, setIds] = useState<string[]>(sessionIds);
  const [name, setName] = useState(initialName ?? "");
  const [bases, setBases] = useState<Record<string, Load<CaptureBase>>>({});
  const [opts, setOpts] = useState<Record<string, CaptureOpts>>({});
  const [results, setResults] = useState<Record<string, Load<SequenceTestResult>>>({});
  const [comparisons, setComparisons] = useState<Record<string, Load<Comparison>>>({});
  const [choice, setChoice] = useState<RedactionChoice>(() => ({ on: true, rules: new Set(ALL_REDACTION_RULES) }));
  const [reviewer, setReviewer] = useState<Reviewer>(() => ({ verdict: null, name: loadReportReviewer(), notes: "" }));
  const [shared, setShared] = useState<{ runs: SavedRunWithSession[]; sessions: SessionSummary[]; agentVersion: string | null } | null>(null);
  const [sharedError, setSharedError] = useState<string | null>(null);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The saved runs, the stored sessions (for Add capture…) and the agent's version: read once.
  const runsPromise = useRef<Promise<SavedRunWithSession[]> | null>(null);
  // These shared reads never go through the limiter: a capture's load, which holds a slot, waits on them.
  const savedRuns = useCallback(() => (runsPromise.current ??= api.savedRuns().then((r) => r.runs)), [api]);
  useEffect(() => {
    Promise.all([savedRuns(), api.sessions(200, 0), api.health().catch(() => null)])
      .then(([runs, list, health]) => mounted.current && setShared({ runs, sessions: list.sessions, agentVersion: health?.version ?? null }))
      .catch((e: unknown) => mounted.current && setSharedError(messageOf(e)));
  }, [api, savedRuns]);

  // Each app's sequences, read once per app.
  const sequencesByApp = useRef(new Map<string, Promise<StoredSequence[]>>());
  const appSequences = useCallback(
    (app: string) => {
      let p = sequencesByApp.current.get(app);
      if (!p) {
        p = api.sequences(app).then((r) => r.sequences);
        p.catch(() => sequencesByApp.current.delete(app));
        sequencesByApp.current.set(app, p);
      }
      return p;
    },
    [api],
  );

  // Each capture: the session, its run, its app's runs and sequences, its QA and every stored event.
  const requested = useRef(new Set<string>());
  const loadBase = useCallback(
    (id: string) => {
      requested.current.add(id);
      const set = (v: Load<CaptureBase>) => mounted.current && setBases((b) => ({ ...b, [id]: v }));
      set({ state: "loading", detail: "Waiting to be read…" });
      limit(async () => {
        set({ state: "loading", detail: "Reading the session…" });
        const { session } = await api.session(id);
        const why = reportBlocked(session.status);
        if (why) throw new Error(why);
        const [runs, sequences] = await Promise.all([savedRuns(), appSequences(session.app_identifier)]);
        const run = runs.find((r) => r.sessionId === id) ?? null;
        set({ state: "loading", detail: "Reading the QA findings…" });
        const qa = run ? frozenQa((await api.runFindings(run.id)).qa) : currentQa(await api.findings(id));
        const events = await loadAllEvents(
          (offset) => api.eventPage(id, offset),
          (loaded, total) => set({ state: "loading", detail: `Reading events: ${loaded.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}` }),
        );
        const appRuns = runs.filter((r) => r.appIdentifier === session.app_identifier);
        return { session, run, runs: appRuns, sequences, qa, events, readAt: new Date() };
      }).then(
        (value) => {
          set({ state: "ok", value });
          if (!mounted.current) return;
          // Preselected sequences go on every capture whose app they belong to; at most 5.
          setOpts((o) => {
            if (o[id]) return o;
            const preset = sequenceIds.filter((s) => value.sequences.some((x) => x.id === s)).slice(0, MAX_REPORT_SEQUENCES);
            const against = value.run ? (comparisonChoices(value.run, value.runs)[0]?.id ?? null) : null;
            return { ...o, [id]: { ...NO_OPTS, sequences: preset, againstId: against } };
          });
        },
        (e: unknown) => set({ state: "error", message: messageOf(e) }),
      );
    },
    [api, limit, savedRuns, appSequences, sequenceIds],
  );
  useEffect(() => {
    for (const id of ids) if (!requested.current.has(id)) loadBase(id);
  }, [ids, loadBase]);

  const retry = (id: string) => {
    for (const k of Object.keys(results)) if (k.endsWith(`|${id}`)) requestedResults.current.delete(k);
    setResults((r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => !(k.endsWith(`|${id}`) && v.state === "error"))));
    const run = bases[id]?.state === "ok" ? (bases[id] as { value: CaptureBase }).value.run : null;
    if (run) {
      for (const k of Object.keys(comparisons)) if (k.startsWith(`${run.id}|`)) requestedComparisons.current.delete(k);
      setComparisons((c) => Object.fromEntries(Object.entries(c).filter(([k, v]) => !(k.startsWith(`${run.id}|`) && v.state === "error"))));
    }
    if (bases[id]?.state === "error") loadBase(id);
  };

  // Each chosen sequence, tested on the whole capture by the agent (once per pair while the page is open).
  const requestedResults = useRef(new Set<string>());
  const wantedResults = ids
    .flatMap((id) => (bases[id]?.state === "ok" ? (opts[id]?.sequences ?? []).map((s) => `${s}|${id}`) : []))
    .filter((k) => !results[k])
    .join(",");
  useEffect(() => {
    if (!wantedResults) return;
    for (const key of wantedResults.split(",")) {
      if (requestedResults.current.has(key)) continue;
      requestedResults.current.add(key);
      const [seq, id] = key.split("|");
      limit(() => api.testSequence(seq, id))
        .then((x) => mounted.current && setResults((r) => ({ ...r, [key]: { state: "ok", value: x.result } })))
        .catch((e: unknown) => mounted.current && setResults((r) => ({ ...r, [key]: { state: "error", message: messageOf(e) } })));
    }
  }, [api, limit, wantedResults]);

  // Each comparison, as the Compare page's defaults (sequence matching, volatile ignored).
  const compareKey = (id: string) => compareKeyOf(bases, opts, id);
  const requestedComparisons = useRef(new Set<string>());
  const wantedComparisons = ids
    .map(compareKey)
    .filter((k): k is string => k !== null && !comparisons[k])
    .join(",");
  useEffect(() => {
    if (!wantedComparisons) return;
    for (const key of wantedComparisons.split(",")) {
      if (requestedComparisons.current.has(key)) continue;
      requestedComparisons.current.add(key);
      const [runId, against] = key.split("|");
      limit(() => api.compareRuns(runId, against, "ignore", "sequence"))
        .then((r) => mounted.current && setComparisons((c) => ({ ...c, [key]: { state: "ok", value: { reference: r.baseline, comparison: r.comparison } } })))
        .catch((e: unknown) => mounted.current && setComparisons((c) => ({ ...c, [key]: { state: "error", message: messageOf(e) } })));
    }
  }, [api, limit, wantedComparisons]);

  // What each capture waits for: its base, its sequences, its comparison.
  const partsOf = (id: string, i: number): LoadPart[] => {
    const b = bases[id] ?? { state: "loading" as const };
    const who = `Capture ${i + 1}`;
    if (b.state !== "ok") return [{ label: who, state: b.state, message: b.state === "error" ? b.message : undefined }];
    const parts: LoadPart[] = [];
    for (const s of opts[id]?.sequences ?? []) {
      const r = results[`${s}|${id}`];
      const seqName = b.value.sequences.find((x) => x.id === s)?.sequence.name ?? s;
      parts.push({ label: `${who}: sequence “${seqName}”`, state: r?.state ?? "loading", message: r?.state === "error" ? r.message : undefined });
    }
    const k = compareKey(id);
    if (k) {
      const c = comparisons[k] ?? { state: "loading" as const };
      parts.push({ label: `${who}: the comparison`, state: c.state, message: c.state === "error" ? c.message : undefined });
    }
    return parts;
  };
  const perCapture = ids.map((id, i) => printState(partsOf(id, i)));
  const status = printState(ids.flatMap(partsOf));
  const countError = passInputError(ids);

  const rules = useMemo(() => activeRules(choice), [choice]);
  const model: PassReportModel | null = useMemo(() => {
    if (countError || !status.ready || !shared) return null;
    const ready = ids.map((id) => (bases[id] as { value: CaptureBase }).value);
    return buildPassReport({
      name,
      captures: ready.map((b, i) => {
        const id = ids[i];
        const o = opts[id] ?? NO_OPTS;
        const k = compareKeyOf(bases, opts, id);
        const c = k ? comparisons[k] : null;
        return {
          session: b.session,
          run: b.run,
          events: b.events,
          qa: b.qa,
          sequences: o.sequences.flatMap((s) => {
            const r = results[`${s}|${id}`];
            const seq = b.sequences.find((x) => x.id === s);
            return r?.state === "ok" && seq ? [{ sequence: seq, result: r.value }] : [];
          }),
          comparison: c?.state === "ok" ? c.value : null,
          appendix: o.appendix,
        };
      }),
      redactionRules: rules,
      reviewer,
      agentVersion: shared.agentVersion,
      generatedAt: new Date(Math.max(...ready.map((b) => b.readAt.getTime()))),
    });
  }, [countError, status.ready, shared, ids, bases, opts, results, comparisons, name, rules, reviewer]);

  usePrintLight(model?.fileName ?? null);

  // The URL carries the selection: reloading or sharing the link opens the same pass.
  useEffect(() => {
    const next = href.passReport(ids, { name: name.trim() || null, sequences: sequenceIds });
    notePassHash(next);
    if (window.location.hash !== next) window.history.replaceState(null, "", next);
  }, [ids, name, sequenceIds]);

  const setOpt = (id: string, f: (o: CaptureOpts) => CaptureOpts) => setOpts((o) => ({ ...o, [id]: f(o[id] ?? NO_OPTS) }));
  const remove = (id: string) => setIds((l) => l.filter((x) => x !== id));

  const printTitle = model
    ? "Opens the print dialog: choose Save as PDF"
    : countError
      ? countError
      : status.errors.length > 0
        ? "A capture could not be read: fix or remove it to print"
        : "Waiting for every capture to load";

  return (
    <div className="nx-report-page">
      <div className="nx-no-print">
        <PageIntro
          page="Sessions"
          title="QA pass report"
          description={`One report over ${MIN_PASS_CAPTURES} to ${MAX_PASS_CAPTURES} stopped captures, to save as a PDF · nothing here is saved`}
          actions={
            <>
              <a href={href.sessions()} className="text-[13px] font-medium text-accent-ink hover:underline">
                ← Sessions
              </a>
              <Button kind="primary" size="md" icon="file" disabled={!model} onClick={() => window.print()} title={printTitle}>
                Print / Save as PDF
              </Button>
            </>
          }
        />
        {notice && (
          <div className="mb-4">
            <Banner tone="warn">{notice}</Banner>
          </div>
        )}
        {sharedError && (
          <div className="mb-4">
            <Banner tone="error">Could not read the saved runs and sessions: {sharedError}</Banner>
          </div>
        )}
      </div>
      <div className="nx-report-layout grid gap-6 min-[1280px]:grid-cols-[minmax(340px,400px)_minmax(0,1fr)]">
        <aside className="nx-no-print flex min-w-0 flex-col gap-4" aria-label="Pass report setup">
          <Card title="Pass" icon="layers" bodyClassName="flex flex-col gap-3 p-4 text-[13px]">
            <label className="flex flex-col gap-1">
              <span className="font-semibold text-ink">Pass name</span>
              <input className={inputClass} value={name} maxLength={MAX_PASS_NAME} placeholder={DEFAULT_PASS_NAME} onChange={(e) => setName(e.target.value)} />
            </label>
          </Card>
          <Card title="Captures" icon="list" count={`${ids.length} / ${MAX_PASS_CAPTURES}`} bodyClassName="flex flex-col gap-2 p-3 text-[13px]">
            {ids.length < MIN_PASS_CAPTURES && <p className="px-1 text-sub">Add at least {MIN_PASS_CAPTURES} captures. One capture is a QA report.</p>}
            <ol className="flex flex-col gap-2">
              {ids.map((id, i) => (
                <CaptureItem
                  key={id}
                  index={i}
                  count={ids.length}
                  id={id}
                  base={bases[id] ?? { state: "loading" }}
                  waiting={perCapture[i]}
                  opts={opts[id] ?? NO_OPTS}
                  setOpt={(f) => setOpt(id, f)}
                  onMove={(by) => setIds((l) => moveCapture(l, i, by))}
                  onRemove={() => remove(id)}
                  onRetry={() => retry(id)}
                />
              ))}
            </ol>
            <AddCapture shared={shared} ids={ids} onAdd={(id) => setIds((l) => addCapture(l, id))} />
          </Card>
          <Card title="Redaction" icon="warning" bodyClassName="p-4 text-[12.5px]">
            <RedactionSetup
              choice={choice}
              setChoice={setChoice}
              rules={rules}
              redaction={model?.redaction ?? null}
              description="One redactor for the whole pass: the same identifier gets the same placeholder in every capture. Replaces identifiers in each capture's header, comparison values, sequence near misses and appendix. The summary shows device models, never serials. Not anonymisation: read the report before sharing it."
            />
          </Card>
          <Card title="Reviewer" icon="check" bodyClassName="flex flex-col gap-3 p-4 text-[13px]">
            <p className="text-sub">One verdict for the whole pass, printed on its summary.</p>
            <ReviewerFields reviewer={reviewer} setReviewer={setReviewer} />
          </Card>
        </aside>
        <div className="min-w-0">
          {status.errors.length > 0 && (
            <div className="nx-no-print mb-4">
              <Banner tone="error">The pass report cannot be printed: {status.errors.join(" · ")}</Banner>
            </div>
          )}
          {!model && status.errors.length === 0 && (
            <p role="status" className="nx-no-print rounded-xl border border-line bg-surface p-6 text-sub">
              {countError ?? (shared ? `Waiting for ${status.waiting.join(", ")}…` : "Reading the saved runs and sessions…")}
            </p>
          )}
          {model && <PassDocument model={model} />}
        </div>
      </div>
    </div>
  );
}

function CaptureItem({
  index,
  count,
  id,
  base,
  waiting,
  opts,
  setOpt,
  onMove,
  onRemove,
  onRetry,
}: {
  index: number;
  count: number;
  id: string;
  base: Load<CaptureBase>;
  waiting: ReturnType<typeof printState>;
  opts: CaptureOpts;
  setOpt: (f: (o: CaptureOpts) => CaptureOpts) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onRetry: () => void;
}) {
  const [open, setOpen] = useState(false);
  const b = base.state === "ok" ? base.value : null;
  const label = b ? (b.run ? b.run.name : sessionLabel(b.session)) : id;
  const sections = [opts.sequences.length > 0 ? plural(opts.sequences.length, "sequence") : null, opts.compareOn ? "comparison" : null, opts.appendix ? "appendix" : null].filter(Boolean).join(" · ");
  return (
    <li className="rounded-lg border border-line bg-surface">
      <div className="flex items-start gap-2 p-2.5">
        <span className="mt-0.5 w-5 flex-none text-right font-mono text-[12px] text-muted">{index + 1}.</span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-words text-ink">{label}</p>
          {b ? (
            <p className="text-[11.5px] break-words text-muted">
              <span className="font-mono">{b.session.app_identifier}</span> {b.session.app_version ?? "version unknown"} · {b.session.device_model ?? "unknown model"} · {plural(b.events.length, "event")}
              {b.run && (
                <>
                  {" "}
                  · <Badge tone={b.run.isBaseline ? "ok" : "neutral"}>{b.run.isBaseline ? "baseline run" : "run"}</Badge>
                </>
              )}
            </p>
          ) : base.state === "error" ? (
            <p className="text-[12px] text-error">
              {base.message} <span className="font-mono text-muted">({id})</span>
            </p>
          ) : (
            <p role="status" className="text-[12px] text-muted">
              {(base.state === "loading" && base.detail) || "Waiting to be read…"}
            </p>
          )}
          {b && waiting.errors.length > 0 && <p className="text-[12px] text-error">{waiting.errors.join(" · ")}</p>}
          {b && waiting.waiting.length > 0 && (
            <p role="status" className="text-[11.5px] text-muted">
              Waiting for {waiting.waiting.map((w) => w.replace(/^Capture \d+: /, "")).join(", ")}…
            </p>
          )}
        </div>
        <div className="flex flex-none items-center gap-0.5">
          <Button kind="ghost" onClick={() => onMove(-1)} disabled={index === 0} aria-label={`Move capture ${index + 1} up`} title="Move up">
            ↑
          </Button>
          <Button kind="ghost" onClick={() => onMove(1)} disabled={index === count - 1} aria-label={`Move capture ${index + 1} down`} title="Move down">
            ↓
          </Button>
          <Button kind="ghost" onClick={onRemove} aria-label={`Remove capture ${index + 1} from the pass`} title="Remove from the pass (nothing is deleted)">
            ×
          </Button>
        </div>
      </div>
      {(base.state === "error" || waiting.errors.length > 0) && (
        <div className="border-t border-line px-2.5 py-1.5">
          <Button onClick={onRetry}>Retry</Button>
        </div>
      )}
      {b && (
        <div className="border-t border-line">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[12px] font-semibold text-sub hover:bg-hover"
          >
            <Icon name="chevron" size={13} className={open ? "rotate-90" : ""} />
            Sections
            <span className="font-normal text-muted">{sections ? `· ${sections}` : "· events by name only"}</span>
          </button>
          {open && <CaptureSections base={b} opts={opts} setOpt={setOpt} />}
        </div>
      )}
    </li>
  );
}

function CaptureSections({ base: b, opts, setOpt }: { base: CaptureBase; opts: CaptureOpts; setOpt: (f: (o: CaptureOpts) => CaptureOpts) => void }) {
  return (
    <div className="flex flex-col gap-3 px-3 pt-1 pb-3">
      <fieldset>
        <legend className="mb-1 font-semibold text-ink">Sequences</legend>
        {b.sequences.length === 0 ? (
          <p className="text-muted">
            This app has no sequence.{" "}
            <a href={href.newSequence(b.session.app_identifier)} className="text-accent-ink hover:underline">
              New sequence
            </a>
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {b.sequences.map((s) => {
              const on = opts.sequences.includes(s.id);
              const full = !on && opts.sequences.length >= MAX_REPORT_SEQUENCES;
              return (
                <li key={s.id}>
                  <label className={`flex items-start gap-2 ${full ? "opacity-60" : ""}`} title={full ? `At most ${MAX_REPORT_SEQUENCES} sequences` : undefined}>
                    <input type="checkbox" className="mt-0.5" checked={on} disabled={full} onChange={() => setOpt((o) => ({ ...o, sequences: toggleSequence(o.sequences, s.id) }))} />
                    <span>
                      {s.sequence.name} <span className="text-muted">· {plural(s.sequence.steps.length, "step")}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </fieldset>
      <fieldset>
        <legend className="mb-1 font-semibold text-ink">Comparison</legend>
        <ComparisonChoice
          run={b.run}
          runs={b.runs}
          on={opts.compareOn}
          setOn={(v) => setOpt((o) => ({ ...o, compareOn: v }))}
          againstId={opts.againstId}
          setAgainstId={(v) => setOpt((o) => ({ ...o, againstId: v }))}
        />
      </fieldset>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={opts.appendix} onChange={(e) => setOpt((o) => ({ ...o, appendix: e.target.checked }))} />
        <span>
          <span className="font-semibold text-ink">Appendix: every event with its values</span>
          <span className="block text-[12px] text-muted">{plural(b.events.length, "event")}; at most 2,000 per capture and 6,000 in the pass.</span>
        </span>
      </label>
    </div>
  );
}

/** Add capture…: stored sessions not in the pass and not capturing, saved runs first, then the newest. */
function AddCapture({ shared, ids, onAdd }: { shared: { runs: SavedRunWithSession[]; sessions: SessionSummary[] } | null; ids: readonly string[]; onAdd: (id: string) => void }) {
  const [pick, setPick] = useState("");
  if (!shared) return null;
  const full = ids.length >= MAX_PASS_CAPTURES;
  const runs = shared.runs.filter((r) => !ids.includes(r.sessionId)).sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
  const runSessions = new Set(shared.runs.map((r) => r.sessionId));
  const sessions = shared.sessions.filter((s) => !ids.includes(s.id) && !runSessions.has(s.id) && !reportBlocked(s.status));
  const none = runs.length === 0 && sessions.length === 0;
  return (
    <form
      className="mt-1 flex flex-wrap items-center gap-2 border-t border-line px-1 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pick) return;
        onAdd(pick);
        setPick("");
      }}
    >
      <select aria-label="Capture to add" className={`${inputClass} min-w-0 flex-1`} value={pick} disabled={full || none} onChange={(e) => setPick(e.target.value)}>
        <option value="">{full ? `The pass holds ${MAX_PASS_CAPTURES} captures` : none ? "No other stopped capture" : "Choose a capture…"}</option>
        {runs.length > 0 && (
          <optgroup label="Saved runs">
            {runs.map((r) => (
              <option key={r.id} value={r.sessionId}>
                {r.name} · {r.appIdentifier} {r.session.app_version ?? ""}
                {r.isBaseline ? " (baseline)" : ""}
              </option>
            ))}
          </optgroup>
        )}
        {sessions.length > 0 && (
          <optgroup label="Sessions, newest first">
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {formatLocal(s.started_at)} · {s.device_model ?? "unknown model"} · {s.app_identifier}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <Button type="submit" disabled={!pick || full} title={full ? `A pass report holds at most ${MAX_PASS_CAPTURES} captures` : undefined}>
        Add capture…
      </Button>
    </form>
  );
}
