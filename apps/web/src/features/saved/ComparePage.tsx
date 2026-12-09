/**
 * `#/runs/<runId>/compare/<referenceId>` (Milestones 12, 13 and 16): a saved
 * run compared with another run of its app: the app's baseline, or any other
 * run (the "reference"). The agent computes the comparison (compare.ts); this
 * page shows it, as a list of differences or as the two runs aligned side by
 * side, where choosing a row opens the pair Inspector. Captured values render
 * as text only.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DIFF_KIND_LABELS, DIFF_KINDS, type AlignedRow, type DiffKind, type MatchMode, type RunComparison, type RunComparisonResponse, type RunDifference } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { SplitView } from "../../components/SplitView.tsx";
import { Badge, Banner, Button, Card, Segmented } from "../../components/ui.tsx";
import { draftRuleStore } from "../qa/useRules.ts";
import { formatLocal } from "../sessions/history.ts";
import {
  alignedMarker,
  canTreatAsVolatile,
  capitalize,
  countsText,
  DIFF_TONE,
  differenceLinks,
  filterAligned,
  filterDifferences,
  keyText,
  matchNote,
  offsetText,
  referenceWording,
  versionBanner,
  VOLATILE_TEXT,
  type RefWord,
} from "./model.ts";
import { PairInspector } from "./PairInspector.tsx";
import { ReportLink } from "../report/ReportLink.tsx";
import { alignedKey, rowOfDifference, type AlignedSelection } from "./pair.ts";
import { plural } from "../../lib/plural.ts";

type View = "differences" | "aligned";

const segment = (on: boolean) =>
  `rounded-md border px-2 py-0.5 text-[12px] font-medium ${on ? "border-accent bg-accent-soft text-accent-ink" : "border-line bg-control text-sub hover:bg-hover"}`;

export function ComparePage({ runId, baselineId }: { runId: string; baselineId: string }) {
  const api = useApi();
  // Milestone 15: a run renamed, made the baseline or removed in any tab re-reads the comparison.
  const savedChangedAt = useApp((s) => s.savedChangedAt);
  const [volatile, setVolatile] = useState<"ignore" | "include">("ignore");
  const [match, setMatch] = useState<MatchMode>("sequence");
  const [view, setView] = useState<View>("differences");
  const [kinds, setKinds] = useState<ReadonlySet<DiffKind>>(new Set());
  const [hideVersion, setHideVersion] = useState(false);
  const [onlyDifferent, setOnlyDifferent] = useState(false);
  // Milestone 16: the Aligned view's highlighted row and whether the pair Inspector shows it (page state, not in the URL).
  const [selection, setSelection] = useState<AlignedSelection>({ active: null, open: false });
  const [data, setData] = useState<{ key: string; value: RunComparisonResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${runId}|${baselineId}|${volatile}|${match}`;

  useEffect(() => {
    let live = true;
    api.compareRuns(runId, baselineId, volatile, match).then(
      (r) => {
        if (!live) return;
        setData({ key, value: r });
        setError(null);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [api, runId, baselineId, volatile, match, key, savedChangedAt]);

  const r = data?.value ?? null;
  const c = r?.comparison ?? null;
  const wording = r ? referenceWording(r) : null;
  const word: RefWord = wording?.word ?? "baseline";
  const banner = c ? versionBanner(c, word) : null;

  const inspect = useCallback(
    (d: RunDifference) => {
      const position = c ? rowOfDifference(c, d) : null;
      if (position === null) return;
      setView("aligned");
      setSelection({ active: position, open: true });
    },
    [c],
  );

  return (
    <>
      <PageIntro
        page="Saved runs"
        title={wording ? wording.title : "Compare runs"}
        description={
          r ? (
            word === "baseline" ? (
              <>
                Baseline: <b className="text-ink">{r.baseline.name}</b> (saved {formatLocal(r.baseline.savedAt)}) · app <span className="font-mono">{r.run.appIdentifier}</span>
              </>
            ) : (
              <>
                Reference: <b className="text-ink">{r.baseline.name}</b> (saved {formatLocal(r.baseline.savedAt)}), not this app&apos;s baseline · app{" "}
                <span className="font-mono">{r.run.appIdentifier}</span>
              </>
            )
          ) : (
            "Reading both runs…"
          )
        }
        actions={
          <>
            {wording && (
              <a
                href={wording.swapHref}
                title={`Compare “${r!.baseline.name}” with “${r!.run.name}” instead`}
                className="inline-flex h-[38px] items-center gap-1.5 rounded-[7px] border border-line-strong bg-control px-3 text-[14px] font-semibold text-ink hover:bg-hover"
              >
                <Icon name="compare" size={15} /> Swap
              </a>
            )}
            {r && <ReportLink sessionId={r.run.sessionId} capturing={false} against={r.baseline.id} size="md" />}
            <a href={href.runs()} className="inline-flex h-[38px] items-center gap-1.5 rounded-[7px] border border-line-strong bg-control px-3 text-[14px] font-semibold text-ink hover:bg-hover">
              ← Saved runs
            </a>
          </>
        }
      />
      {error && (
        <div className="mb-4">
          <Banner tone="error">Could not compare the runs: {error}</Banner>
        </div>
      )}
      {banner && (
        <div className="mb-4">
          <Banner tone="info" icon="info">
            <b>{banner.title}</b>
            {banner.detail && <span className="block text-[12.5px]">{banner.detail}</span>}
          </Banner>
        </div>
      )}
      {c && r && (
        <Card
          title={view === "differences" ? "Differences" : "Aligned events"}
          icon="compare"
          count={view === "differences" ? c.differences.length : c.aligned.length}
          actions={
            <Segmented<View>
              label="View"
              value={view}
              onChange={setView}
              options={[
                { value: "differences", label: "Differences" },
                { value: "aligned", label: "Aligned", title: "Both runs side by side, paired as the comparison paired them" },
              ]}
            />
          }
          bodyClassName="p-0"
        >
          <div className="flex flex-col gap-2 border-b border-line px-4 py-3 text-[12.5px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="flex items-center gap-2 text-[12px] text-muted">
                Match events by
                <Segmented<MatchMode>
                  label="Match events by"
                value={match}
                onChange={(m) => {
                  setMatch(m);
                  // Another pairing means other rows: start again.
                  setSelection({ active: null, open: false });
                }}
                options={[
                  { value: "sequence", label: "Sequence", title: "Align the two runs' event sequences, like a text diff" },
                  { value: "occurrence", label: "Occurrence", title: "The 1st event of a name with the 1st, the 2nd with the 2nd (Milestone 12)" },
                ]}
                />
              </span>
              <label className="flex items-center gap-2 text-[12.5px] text-sub" title="Value and type changes of the volatile parameters listed below">
                <input type="checkbox" checked={volatile === "include"} onChange={(e) => setVolatile(e.target.checked ? "include" : "ignore")} />
                Include volatile parameters
              </label>
              {c.versionLinked > 0 && view === "differences" && (
                <label className="flex items-center gap-2 text-[12.5px] text-sub">
                  <input type="checkbox" checked={hideVersion} onChange={(e) => setHideVersion(e.target.checked)} />
                  Hide changes that follow the version
                </label>
              )}
              {view === "aligned" && (
                <label className="flex items-center gap-2 text-[12.5px] text-sub">
                  <input type="checkbox" checked={onlyDifferent} onChange={(e) => setOnlyDifferent(e.target.checked)} />
                  Only rows with differences
                </label>
              )}
            </div>
            <p className="text-ink">
              {countsText(c)} · {plural(c.matchedEvents, "matched event")}
              {c.movedEvents > 0 ? ` · ${plural(c.movedEvents, "moved event")}` : ""} · {word} {plural(c.baselineEvents, "event")}, this run {plural(c.runEvents, "event")}
              {c.volatile === "ignore" && c.volatileSkipped > 0 ? ` · ${c.volatileSkipped} volatile value change${c.volatileSkipped === 1 ? "" : "s"} not shown` : ""}
              {c.versionLinked > 0 ? ` · ${c.versionLinked} follow${c.versionLinked === 1 ? "s" : ""} the version` : ""}
            </p>
            <Note c={c} r={r} word={word} />
            {view === "differences" && (
              <div role="group" aria-label="Show only these kinds" className="flex flex-wrap gap-1.5">
                {DIFF_KINDS.filter((k) => (c.counts[k] ?? 0) > 0).map((k) => {
                  const on = kinds.has(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setKinds((s) => {
                          const n = new Set(s);
                          if (on) n.delete(k);
                          else n.add(k);
                          return n;
                        })
                      }
                      className={segment(on)}
                    >
                      {DIFF_KIND_LABELS[k]} ({c.counts[k]})
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {view === "differences" ? (
            <DifferencesTable c={c} r={r} kinds={kinds} hideVersion={hideVersion} word={word} onInspect={inspect} />
          ) : (
            <AlignedView c={c} r={r} onlyDifferent={onlyDifferent} word={word} selection={selection} onSelection={setSelection} />
          )}
        </Card>
      )}
    </>
  );
}

function Note({ c, r, word }: { c: RunComparison; r: RunComparisonResponse; word: RefWord }) {
  const app = c.volatileParameters.app;
  return (
    <p className="text-[11.5px] text-muted">
      {matchNote(c)} Parameters are compared on the logged value and stored type exactly, never converted. Volatile parameters differ on every run, so only their being added or
      missing is shown unless you include them: built in, {VOLATILE_TEXT}
      {app.length > 0 ? (
        <>
          ; for this app, <span className="font-mono">{app.join(", ")}</span>
          {c.volatileParameters.ruleSetRevision === null ? "" : ` (rules revision ${c.volatileParameters.ruleSetRevision})`}
        </>
      ) : (
        "; none of this app's own yet"
      )}
      . Set this app's own in its{" "}
      <a href={href.rules(r.run.appIdentifier)} className="text-accent-ink hover:underline">
        QA rules
      </a>{" "}
      (<span className="font-mono">comparison.volatileParameters</span>). Findings are each run’s QA results frozen when it was saved (rules {r.baseline.qa.ruleSetRevision === null ? "defaults" : `rev ${r.baseline.qa.ruleSetRevision}`} for the{" "}
      {word}, {r.run.qa.ruleSetRevision === null ? "defaults" : `rev ${r.run.qa.ruleSetRevision}`} for this run).
    </p>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid place-content-center justify-items-center gap-2 p-10 text-center">
      <Icon name="check" size={24} className="text-ok" />
      <b className="text-ink">{title}</b>
      <p className="text-[12.5px] text-muted">{children}</p>
    </div>
  );
}

function DifferencesTable({
  c,
  r,
  kinds,
  hideVersion,
  word,
  onInspect,
}: {
  c: RunComparison;
  r: RunComparisonResponse;
  kinds: ReadonlySet<DiffKind>;
  hideVersion: boolean;
  word: RefWord;
  onInspect: (d: RunDifference) => void;
}) {
  if (c.differences.length === 0) return <Empty title="No differences found">Matched events have the same parameters, values, types and findings.</Empty>;
  const shown = filterDifferences(c, kinds, { hideVersionLinked: hideVersion });
  if (shown.length === 0) return <Empty title="Nothing to show">Every difference is hidden by the filters above.</Empty>;
  const app = r.run.appIdentifier;
  const treatAsVolatile = (parameter: string) => {
    draftRuleStore.set({ app, kind: "volatile", parameter });
    window.location.hash = href.rules(app);
  };
  return (
    <div className="nx-scroll max-h-[calc(100vh-380px)] min-h-[260px] overflow-auto">
      <table className="w-full table-fixed text-[12.5px]">
        <thead className="sticky top-0 bg-soft">
          <tr className="border-b border-line text-left text-[10.5px] tracking-[1px] text-muted uppercase">
            <th className="w-[22%] px-4 py-2 font-semibold">Event</th>
            <th className="w-[15%] py-2 pr-3 font-semibold">Change</th>
            <th className="w-[15%] py-2 pr-3 font-semibold">Parameter</th>
            <th className="py-2 pr-3 font-semibold">{capitalize(word)}</th>
            <th className="py-2 pr-4 font-semibold">This run</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((d, i) => (
            <tr key={`${d.key}|${d.kind}|${d.parameter ?? ""}|${i}`} className="border-b border-line align-top">
              <td className="px-4 py-2">
                <span className="block font-mono break-all text-ink">{keyText(d, word)}</span>
                <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11.5px]">
                  {differenceLinks(d, r.run.sessionId, r.baseline.sessionId, word).map((l) => (
                    <a key={l.side} href={l.href} title={l.title} className="text-accent-ink hover:underline">
                      {l.label}
                    </a>
                  ))}
                  <button type="button" onClick={() => onInspect(d)} title="Show both events together in the Aligned view" className="text-accent-ink hover:underline">
                    Inspect pair
                  </button>
                </span>
              </td>
              <td className="py-2 pr-3">
                <Badge tone={DIFF_TONE[d.kind]}>{DIFF_KIND_LABELS[d.kind]}</Badge>
                {d.volatile && <span className="mt-0.5 block text-[10.5px] text-muted">volatile</span>}
                {d.versionLinked && (
                  <span className="mt-0.5 block text-[10.5px] text-info" title="The value goes from the baseline's app version to this run's">
                    version
                  </span>
                )}
                {canTreatAsVolatile(d) && (
                  <Button
                    kind="ghost"
                    className="mt-0.5 -ml-2 h-6 px-2 text-[11px]"
                    title={`Open this app's QA rules with ${d.parameter} added to comparison.volatileParameters (not saved until you save)`}
                    onClick={() => treatAsVolatile(d.parameter)}
                  >
                    Treat as volatile…
                  </Button>
                )}
              </td>
              <td className="py-2 pr-3 font-mono break-all">{d.parameter ?? "—"}</td>
              <td className="py-2 pr-3 font-mono break-all whitespace-pre-wrap text-sub">{d.before ?? "—"}</td>
              <td className="py-2 pr-4 font-mono break-all whitespace-pre-wrap text-ink">{d.after ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const MARKER_TONE = { ok: "text-ok", warn: "text-warn", error: "text-error", info: "text-info" } as const;

/** The pair Inspector's panel width until the user resizes it: room for both Inspectors on a wide screen. */
const PAIR_PANEL_WIDTH = 840;
/** The Aligned list keeps room for both columns' event names. */
const ALIGNED_MIN_WIDTH = 520;

function AlignedView({
  c,
  r,
  onlyDifferent,
  word,
  selection,
  onSelection,
}: {
  c: RunComparison;
  r: RunComparisonResponse;
  onlyDifferent: boolean;
  word: RefWord;
  selection: AlignedSelection;
  onSelection: (s: AlignedSelection | ((s: AlignedSelection) => AlignedSelection)) => void;
}) {
  const rows = useMemo(() => filterAligned(c.aligned, onlyDifferent), [c.aligned, onlyDifferent]);
  const shown = useMemo(() => rows.map((x) => x.position), [rows]);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = selection.open && selection.active !== null ? (c.aligned[selection.active] ?? null) : null;

  // ↑ ↓ Home End move the highlighted row; Enter opens the pair Inspector; Escape closes it (as the Timeline's list).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A key sent to the window itself has no element target.
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector("dialog[open],[role=dialog],[role=alertdialog]")) return;
      // Enter on a link or button keeps its own meaning.
      if (e.key === "Enter" && t && t !== document.body && !listRef.current?.contains(t)) return;
      if (e.key === "Enter" && t?.closest("a, button")) return;
      const next = alignedKey(selection, e.key, shown);
      if (next === null) return;
      e.preventDefault();
      onSelection(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, shown, onSelection]);

  // Keep the highlighted row in view.
  useEffect(() => {
    if (selection.active === null) return;
    listRef.current?.querySelector(`[data-position="${selection.active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selection.active]);

  const choose = useCallback((position: number) => onSelection({ active: position, open: true }), [onSelection]);
  const close = useCallback(() => onSelection((s) => ({ ...s, open: false })), [onSelection]);

  if (c.aligned.length === 0) return <Empty title="No events">Neither run has events.</Empty>;
  const Word = capitalize(word);
  const main =
    rows.length === 0 ? (
      <Empty title="No differences found">Every paired event is the same.</Empty>
    ) : (
      <div ref={listRef} tabIndex={0} aria-label="Aligned events" className="nx-scroll min-h-0 flex-1 overflow-auto focus-visible:outline-offset-[-2px]">
        <table className="w-full table-fixed text-[12.5px]">
          <thead className="sticky top-0 z-[1] bg-soft">
            <tr className="border-b border-line text-left text-[10.5px] tracking-[1px] text-muted uppercase">
              <th className="w-[52px] py-2 pl-4 text-right font-semibold">
                <span className="sr-only">Row</span>#
              </th>
              <th className="w-[43%] px-3 py-2 font-semibold">
                {Word} · {r.baseline.name}
              </th>
              <th className="w-[72px] py-2 text-center font-semibold">
                <span className="sr-only">Difference</span>
              </th>
              <th className="py-2 pr-4 font-semibold">This run · {r.run.name}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <AlignedTr
                key={row.position}
                row={row}
                active={row.position === selection.active}
                selected={selection.open && row.position === selection.active}
                runSessionId={r.run.sessionId}
                baselineSessionId={r.baseline.sessionId}
                word={word}
                onChoose={choose}
              />
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <div className="h-[clamp(420px,calc(100vh-330px),1100px)] border-t border-line">
      <SplitView
        name="compare"
        sideLabel="Pair inspector"
        defaultWidth={PAIR_PANEL_WIDTH}
        minMain={ALIGNED_MIN_WIDTH}
        main={main}
        side={selected ? <PairInspector key={selected.position} c={c} r={r} row={selected} word={word} onClose={close} /> : null}
      />
    </div>
  );
}

/** One aligned row. Memoized: moving the selection re-renders two rows, not 2,000. */
const AlignedTr = memo(function AlignedTr({
  row,
  active,
  selected,
  runSessionId,
  baselineSessionId,
  word,
  onChoose,
}: {
  row: AlignedRow;
  active: boolean;
  selected: boolean;
  runSessionId: string;
  baselineSessionId: string;
  word: RefWord;
  onChoose: (position: number) => void;
}) {
  const m = alignedMarker(row);
  return (
    <tr
      data-position={row.position}
      aria-selected={selected}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a, button")) return;
        if (!window.getSelection()?.isCollapsed) return;
        onChoose(row.position);
      }}
      title="Inspect this pair"
      className={`cursor-pointer border-b border-line [contain-intrinsic-size:auto_31px] [content-visibility:auto] ${
        selected ? "bg-accent-soft" : active ? "bg-hover" : "hover:bg-hover"
      } ${active ? "shadow-[inset_3px_0_0_var(--color-accent)]" : ""}`}
    >
      <td className="py-1.5 pl-4 text-right text-[11px] text-muted tabular-nums">{row.position + 1}</td>
      <td className="px-3 py-1.5">
        <Side
          eventName={row.eventName}
          id={row.baselineEventId}
          occurrence={row.baselineOccurrence}
          offset={row.baselineOffsetMs}
          href={row.baselineEventId ? href.session(baselineSessionId, row.baselineEventId) : null}
          title={`Open in the ${word}'s timeline`}
          note={row.moved && row.movedFrom !== null ? `from row ${row.movedFrom + 1}` : null}
        />
      </td>
      <td className={`py-1.5 text-center font-mono font-semibold whitespace-nowrap ${MARKER_TONE[m.tone]}`} title={m.label}>
        {m.text}
        <span className="sr-only">: {m.label}</span>
      </td>
      <td className="py-1.5 pr-4">
        <Side
          eventName={row.eventName}
          id={row.runEventId}
          occurrence={row.runOccurrence}
          offset={row.runOffsetMs}
          href={row.runEventId ? href.session(runSessionId, row.runEventId) : null}
          title="Open in this run's timeline"
          note={null}
        />
      </td>
    </tr>
  );
});

function Side({
  eventName,
  id,
  occurrence,
  offset,
  href: link,
  title,
  note,
}: {
  eventName: string;
  id: string | null;
  occurrence: number | null;
  offset: number | null;
  href: string | null;
  title: string;
  note: string | null;
}) {
  if (id === null || link === null)
    return (
      <span className="text-muted" aria-label="no event">
        —
      </span>
    );
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <a href={link} title={title} className="truncate font-mono text-ink hover:underline">
        {eventName} #{occurrence}
      </a>
      <span className="shrink-0 text-[11px] text-muted tabular-nums">{offsetText(offset)}</span>
      {note && <span className="shrink-0 text-[11px] text-info">↕ {note}</span>}
    </span>
  );
}
