/**
 * Milestone 18: the QA report of one stored capture. The setup panel (left,
 * never printed) picks the optional sections, the redaction rules and the
 * reviewer's verdict; the report (right) is exactly what prints, always in the
 * light theme. "Print / Save as PDF" opens the browser's print dialog.
 *
 * Nothing is stored: the report is built from what the agent stored each time
 * the page opens. Captured values render as text, never HTML.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ALL_REDACTION_RULES,
  type NormalizedEvent,
  type RedactionRule,
  type SavedRunWithSession,
  type SequenceTestResult,
  type SessionDetail,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Banner, Button, Card, inputClass } from "../../components/ui.tsx";
import { Icon } from "../../components/icons.tsx";
import { RedactionCounts, RedactionFields } from "../export/ExportDialog.tsx";
import { activeRules, type RedactionChoice } from "../export/model.ts";
import { loadAllEvents } from "../sessions/timeline.ts";
import { loadReportReviewer, saveReportReviewer } from "../../lib/prefs.ts";
import { plural } from "../../lib/plural.ts";
import {
  buildReport,
  comparisonChoices,
  currentQa,
  frozenQa,
  MAX_REPORT_SEQUENCES,
  MAX_REVIEWER_NAME,
  MAX_REVIEWER_NOTES,
  printState,
  reportBlocked,
  toggleSequence,
  VERDICT_LABELS,
  VERDICTS,
  type LoadPart,
  type ReportModel,
  type ReportQa,
  type Reviewer,
  type Verdict,
} from "./model.ts";
import { ReportDocument } from "./ReportDocument.tsx";

interface Base {
  session: SessionDetail;
  run: SavedRunWithSession | null;
  runs: SavedRunWithSession[];
  sequences: StoredSequence[];
  qa: ReportQa;
  events: NormalizedEvent[];
  agentVersion: string | null;
  /** When the report's data was read. */
  generatedAt: Date;
}

type Load<T> = { state: "loading"; detail?: string } | { state: "ok"; value: T } | { state: "error"; message: string };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ReportPage({ sessionId, sequenceId, against }: { sessionId: string; sequenceId: string | null; against: string | null }) {
  const api = useApi();
  const [base, setBase] = useState<Load<Base>>({ state: "loading", detail: "Reading the session…" });
  const [blocked, setBlocked] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>(sequenceId ? [sequenceId] : []);
  const [compareOn, setCompareOn] = useState(against !== null);
  const [againstId, setAgainstId] = useState<string | null>(against);
  const [appendix, setAppendix] = useState(false);
  const [choice, setChoice] = useState<RedactionChoice>(() => ({ on: true, rules: new Set(ALL_REDACTION_RULES) }));
  const [reviewer, setReviewer] = useState<Reviewer>(() => ({ verdict: null, name: loadReportReviewer(), notes: "" }));
  const [results, setResults] = useState<Record<string, Load<SequenceTestResult>>>({});
  const [comparison, setComparison] = useState<{ key: string; load: Load<Parameters<typeof buildReport>[0]["comparison"]> } | null>(null);

  // The session, its run, the app's runs and sequences, the QA and every stored event.
  useEffect(() => {
    let live = true;
    (async () => {
      const { session } = await api.session(sessionId);
      const why = reportBlocked(session.status);
      if (why) {
        if (live) setBlocked(why);
        return;
      }
      const [{ runs }, { sequences }, health] = await Promise.all([api.savedRuns(), api.sequences(session.app_identifier), api.health().catch(() => null)]);
      const run = runs.find((r) => r.sessionId === sessionId) ?? null;
      if (live) setBase({ state: "loading", detail: "Reading the QA findings…" });
      const qa = run ? frozenQa((await api.runFindings(run.id)).qa) : currentQa(await api.findings(sessionId));
      const events = await loadAllEvents(
        (offset) => api.eventPage(sessionId, offset),
        (loaded, total) => live && setBase({ state: "loading", detail: `Reading events: ${loaded.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}` }),
      );
      if (!live) return;
      const appRuns = runs.filter((r) => r.appIdentifier === session.app_identifier);
      setBase({ state: "ok", value: { session, run, runs: appRuns, sequences, qa, events, agentVersion: health?.version ?? null, generatedAt: new Date() } });
      // Preselected from a link: keep only what exists for this capture.
      setChosen((c) => c.filter((id) => sequences.some((s) => s.id === id)));
      if (run) {
        const others = comparisonChoices(run, appRuns);
        setAgainstId((a) => (a && others.some((r) => r.id === a) ? a : (others[0]?.id ?? null)));
        if (others.length === 0) setCompareOn(false);
      } else setCompareOn(false);
    })().catch((e: unknown) => {
      if (live) setBase({ state: "error", message: messageOf(e) });
    });
    return () => {
      live = false;
    };
  }, [api, sessionId]);

  const ready = base.state === "ok" ? base.value : null;

  // Each chosen sequence, tested on the whole capture by the agent (once per sequence while the page is open).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Not yet in `results`: loading. Each is requested once.
  const requested = useRef(new Set<string>());
  const missing = ready ? chosen.filter((id) => !results[id]).join(",") : "";
  useEffect(() => {
    if (!missing) return;
    for (const id of missing.split(",")) {
      if (requested.current.has(id)) continue;
      requested.current.add(id);
      api
        .testSequence(id, sessionId)
        .then((x) => mounted.current && setResults((r) => ({ ...r, [id]: { state: "ok", value: x.result } })))
        .catch((e: unknown) => mounted.current && setResults((r) => ({ ...r, [id]: { state: "error", message: messageOf(e) } })));
    }
  }, [api, sessionId, missing]);

  // The comparison with the chosen run, as the Compare page's defaults (sequence matching, volatile ignored).
  const runId = ready?.run?.id ?? null;
  const compareKey = runId && compareOn && againstId ? `${runId}|${againstId}` : null;
  useEffect(() => {
    if (!compareKey || !runId || !againstId) return;
    let live = true;
    api
      .compareRuns(runId, againstId, "ignore", "sequence")
      .then((r) => live && setComparison({ key: compareKey, load: { state: "ok", value: { reference: r.baseline, comparison: r.comparison } } }))
      .catch((e: unknown) => live && setComparison({ key: compareKey, load: { state: "error", message: messageOf(e) } }));
    return () => {
      live = false;
    };
  }, [api, compareKey, runId, againstId]);

  const parts: LoadPart[] = [];
  if (base.state !== "ok") parts.push({ label: "The capture", state: base.state, message: base.state === "error" ? base.message : undefined });
  if (ready) {
    for (const id of chosen) {
      const r = results[id];
      const name = ready.sequences.find((s) => s.id === id)?.sequence.name ?? id;
      parts.push({ label: `Sequence “${name}”`, state: r?.state ?? "loading", message: r?.state === "error" ? r.message : undefined });
    }
    if (compareKey) {
      const c = comparison?.key === compareKey ? comparison.load : { state: "loading" as const };
      parts.push({ label: "The comparison", state: c.state, message: c.state === "error" ? c.message : undefined });
    }
  }
  const status = printState(parts);

  const rules = useMemo(() => activeRules(choice), [choice]);
  const model: ReportModel | null = useMemo(() => {
    if (!ready || !status.ready) return null;
    const cmp = compareKey && comparison?.key === compareKey && comparison.load.state === "ok" ? comparison.load.value : null;
    return buildReport({
      session: ready.session,
      run: ready.run,
      events: ready.events,
      qa: ready.qa,
      sequences: chosen.flatMap((id) => {
        const r = results[id];
        const s = ready.sequences.find((x) => x.id === id);
        return r?.state === "ok" && s ? [{ sequence: s, result: r.value }] : [];
      }),
      comparison: cmp,
      appendix,
      redactionRules: rules,
      reviewer,
      agentVersion: ready.agentVersion,
      generatedAt: ready.generatedAt,
    });
  }, [ready, status.ready, chosen, results, compareKey, comparison, appendix, rules, reviewer]);

  usePrintLight(model?.fileName ?? null);

  if (blocked) {
    return (
      <>
        <PageIntro page="Sessions" title="QA report" description="A report of one stopped capture, to save as a PDF." />
        <Banner tone="info" actions={<a href={href.session(sessionId)} className="text-[13px] font-medium text-accent-ink hover:underline">Open the session</a>}>
          {blocked}.
        </Banner>
      </>
    );
  }

  return (
    <div className="nx-report-page">
      <div className="nx-no-print">
        <PageIntro
          page="Sessions"
          title="QA report"
          description={ready ? `${ready.run ? `Run “${ready.run.name}”` : "Session"} · ${ready.session.app_identifier} · nothing here is saved` : "A report of one stopped capture, to save as a PDF."}
          actions={
            <>
              <a href={href.session(sessionId)} className="text-[13px] font-medium text-accent-ink hover:underline">
                ← Session timeline
              </a>
              <a
                href={href.passReport([sessionId], { sequences: chosen })}
                title="A QA pass report over this capture and others (2 to 6), to save as one PDF"
                className="inline-flex min-h-[38px] items-center justify-center gap-2 rounded-[7px] border border-line-strong bg-control px-[13px] py-2 text-[14px] font-semibold whitespace-nowrap text-ink hover:bg-hover"
              >
                <Icon name="layers" size={16} />
                Add captures…
              </a>
              <Button kind="primary" size="md" icon="file" disabled={!model} onClick={() => window.print()} title={model ? "Opens the print dialog: choose Save as PDF" : "Waiting for the report to load"}>
                Print / Save as PDF
              </Button>
            </>
          }
        />
      </div>
      <div className="nx-report-layout grid gap-6 min-[1280px]:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
        <aside className="nx-no-print flex min-w-0 flex-col gap-4" aria-label="Report setup">
          {ready && (
            <>
              <Card title="Sections" icon="list" bodyClassName="flex flex-col gap-3 p-4 text-[13px]">
                <p className="text-sub">Events by name and their QA findings are always included.</p>
                <fieldset>
                  <legend className="mb-1 font-semibold text-ink">Sequences</legend>
                  {ready.sequences.length === 0 ? (
                    <p className="text-muted">
                      This app has no sequence. <a href={href.newSequence(ready.session.app_identifier)} className="text-accent-ink hover:underline">New sequence</a>
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {ready.sequences.map((s) => {
                        const on = chosen.includes(s.id);
                        const full = !on && chosen.length >= MAX_REPORT_SEQUENCES;
                        return (
                          <li key={s.id}>
                            <label className={`flex items-start gap-2 ${full ? "opacity-60" : ""}`} title={full ? `At most ${MAX_REPORT_SEQUENCES} sequences` : undefined}>
                              <input type="checkbox" className="mt-0.5" checked={on} disabled={full} onChange={() => setChosen((c) => toggleSequence(c, s.id))} />
                              <span>
                                {s.sequence.name} <span className="text-muted">· {plural(s.sequence.steps.length, "step")} · {s.sequence.strict ? "strict" : "order only"}</span>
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
                  <ComparisonChoice run={ready.run} runs={ready.runs} on={compareOn} setOn={setCompareOn} againstId={againstId} setAgainstId={setAgainstId} />
                </fieldset>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={appendix} onChange={(e) => setAppendix(e.target.checked)} />
                  <span>
                    <span className="font-semibold text-ink">Appendix: every event with its values</span>
                    <span className="block text-[12px] text-muted">{plural(ready.events.length, "event")}; at most 2,000 are listed.</span>
                  </span>
                </label>
              </Card>
              <Card title="Redaction" icon="warning" bodyClassName="p-4 text-[12.5px]">
                <RedactionSetup
                  choice={choice}
                  setChoice={setChoice}
                  rules={rules}
                  redaction={model?.redaction ?? null}
                  description="Replaces identifiers in the report's header, its comparison values, its sequence near misses and its appendix with same-shaped placeholders. Event names, findings and sequence names are kept. Not anonymisation: read the report before sharing it."
                />
              </Card>
              <Card title="Reviewer" icon="check" bodyClassName="flex flex-col gap-3 p-4 text-[13px]">
                <ReviewerFields reviewer={reviewer} setReviewer={setReviewer} />
              </Card>
            </>
          )}
        </aside>
        <div className="min-w-0">
          {status.errors.length > 0 && (
            <div className="nx-no-print mb-4">
              <Banner tone="error">
                The report cannot be printed: {status.errors.join(" · ")}
              </Banner>
            </div>
          )}
          {!model && status.errors.length === 0 && (
            <p role="status" className="nx-no-print rounded-xl border border-line bg-surface p-6 text-sub">
              {base.state === "loading" ? base.detail : `Waiting for ${status.waiting.join(", ")}…`}
            </p>
          )}
          {model && <ReportDocument model={model} />}
        </div>
      </div>
    </div>
  );
}

/** The comparison choice of a capture: saved runs only, against another run of the app. Shared with the pass report. */
export function ComparisonChoice({
  run,
  runs,
  on,
  setOn,
  againstId,
  setAgainstId,
}: {
  run: SavedRunWithSession | null;
  runs: readonly SavedRunWithSession[];
  on: boolean;
  setOn: (v: boolean) => void;
  againstId: string | null;
  setAgainstId: (v: string) => void;
}) {
  if (!run) return <p className="text-muted">Only a saved run can be compared. Save this session as a run first.</p>;
  const others = comparisonChoices(run, runs);
  if (others.length === 0) return <p className="text-muted">This app has no other saved run to compare with.</p>;
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span>Compare with another run (sequence matching, volatile parameters ignored)</span>
      </label>
      {on && (
        <select aria-label="Compare with" className={`${inputClass} ml-6`} value={againstId ?? ""} onChange={(e) => setAgainstId(e.target.value)}>
          {others.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.isBaseline ? " (baseline)" : ""}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/**
 * Prints in the light theme whatever the screen shows (dark, Windows 98): the
 * root's theme is switched to light just before printing and back after. The
 * title becomes the report's file name meanwhile, since browsers use it as the
 * PDF's default name. Also covers the browser's own Print command.
 */
export function usePrintLight(fileName: string | null) {
  useEffect(() => {
    const root = document.documentElement;
    let theme: string | undefined;
    let title: string | null = null;
    const before = () => {
      theme = root.dataset.theme;
      root.dataset.theme = "light";
      if (fileName && document.title !== fileName) {
        title = document.title;
        document.title = fileName;
      }
    };
    const after = () => {
      if (theme !== undefined) root.dataset.theme = theme;
      theme = undefined;
      if (title !== null) document.title = title;
      title = null;
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, [fileName]);
}

/** The reviewer's verdict, name (remembered) and notes (not saved). Shared with the pass report. */
export function ReviewerFields({ reviewer, setReviewer }: { reviewer: Reviewer; setReviewer: (f: (r: Reviewer) => Reviewer) => void }) {
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className="font-semibold text-ink">Verdict</span>
        <select
          className={inputClass}
          value={reviewer.verdict ?? ""}
          onChange={(e) => setReviewer((r) => ({ ...r, verdict: (e.target.value || null) as Verdict | null }))}
        >
          <option value="">Not set (left out of the report)</option>
          {VERDICTS.map((v) => (
            <option key={v} value={v}>
              {VERDICT_LABELS[v]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold text-ink">Reviewer</span>
        <input
          className={inputClass}
          value={reviewer.name}
          maxLength={MAX_REVIEWER_NAME}
          onChange={(e) => {
            const name = e.target.value;
            setReviewer((r) => ({ ...r, name }));
            saveReportReviewer(name);
          }}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold text-ink">Notes</span>
        <textarea className={`${inputClass} min-h-[110px]`} value={reviewer.notes} maxLength={MAX_REVIEWER_NOTES} onChange={(e) => setReviewer((r) => ({ ...r, notes: e.target.value }))} />
        <span className="text-[11.5px] text-muted">
          {reviewer.notes.length.toLocaleString("en-US")} / {MAX_REVIEWER_NOTES.toLocaleString("en-US")}. The verdict and notes are not saved: they are lost when you leave this page. Your name is remembered.
        </span>
      </label>
    </>
  );
}

/** The redaction rules, the warning when none is ticked, and what was replaced. Shared with the pass report. */
export function RedactionSetup({
  choice,
  setChoice,
  rules,
  redaction,
  description,
}: {
  choice: RedactionChoice;
  setChoice: (next: RedactionChoice | ((c: RedactionChoice) => RedactionChoice)) => void;
  rules: readonly RedactionRule[];
  redaction: ReportModel["redaction"] | null;
  description: string;
}) {
  return (
    <>
      <RedactionFields choice={choice} onChange={setChoice} description={description} noRuleText="No rule is ticked: the report shows identifiers as logged." />
      {rules.length === 0 && (
        <div className="mt-3">
          <Banner tone="warn">Not redacted: the report will show device and app identifiers as logged.</Banner>
        </div>
      )}
      {redaction && redaction.on && (
        <div className="mt-3">
          <RedactionCounts rules={redaction.rules} byRule={redaction.byRule} replacements={redaction.replacements} />
        </div>
      )}
    </>
  );
}
