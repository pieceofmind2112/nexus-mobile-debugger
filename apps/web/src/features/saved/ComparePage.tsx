/**
 * `#/runs/<runId>/compare/<baselineId>` (Milestones 12 and 13): a saved run
 * compared with its app's baseline. The agent computes the comparison
 * (compare.ts); this page shows it, as a list of differences or as the two
 * runs aligned side by side. Captured values render as text only.
 */
import { useEffect, useState, type ReactNode } from "react";
import { DIFF_KIND_LABELS, DIFF_KINDS, type DiffKind, type MatchMode, type RunComparison, type RunComparisonResponse } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Banner, Button, Card, Segmented } from "../../components/ui.tsx";
import { draftRuleStore } from "../qa/useRules.ts";
import { formatLocal } from "../sessions/history.ts";
import {
  alignedMarker,
  canTreatAsVolatile,
  countsText,
  DIFF_TONE,
  differenceLinks,
  filterAligned,
  filterDifferences,
  keyText,
  matchNote,
  offsetText,
  versionBanner,
  VOLATILE_TEXT,
} from "./model.ts";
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
  const banner = c ? versionBanner(c) : null;
  return (
    <>
      <PageIntro
        page="Saved runs"
        title={r ? `${r.run.name} vs baseline` : "Compare with baseline"}
        description={
          r ? (
            <>
              Baseline: <b className="text-ink">{r.baseline.name}</b> (saved {formatLocal(r.baseline.savedAt)}) · app <span className="font-mono">{r.run.appIdentifier}</span>
            </>
          ) : (
            "Reading both runs…"
          )
        }
        actions={
          <a href={href.runs()} className="inline-flex h-[38px] items-center gap-1.5 rounded-[7px] border border-line-strong bg-control px-3 text-[14px] font-semibold text-ink hover:bg-hover">
            ← Saved runs
          </a>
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
                onChange={setMatch}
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
              {countsText(c)} · {plural(c.matchedEvents, "matched event")} · baseline {plural(c.baselineEvents, "event")}, this run {plural(c.runEvents, "event")}
              {c.volatile === "ignore" && c.volatileSkipped > 0 ? ` · ${c.volatileSkipped} volatile value change${c.volatileSkipped === 1 ? "" : "s"} not shown` : ""}
              {c.versionLinked > 0 ? ` · ${c.versionLinked} follow${c.versionLinked === 1 ? "s" : ""} the version` : ""}
            </p>
            <Note c={c} r={r} />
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
          {view === "differences" ? <DifferencesTable c={c} r={r} kinds={kinds} hideVersion={hideVersion} /> : <AlignedList c={c} r={r} onlyDifferent={onlyDifferent} />}
        </Card>
      )}
    </>
  );
}

function Note({ c, r }: { c: RunComparison; r: RunComparisonResponse }) {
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
      (<span className="font-mono">comparison.volatileParameters</span>). Findings are each run’s QA results frozen when it was saved (rules {r.baseline.qa.ruleSetRevision === null ? "defaults" : `rev ${r.baseline.qa.ruleSetRevision}`} for the
      baseline, {r.run.qa.ruleSetRevision === null ? "defaults" : `rev ${r.run.qa.ruleSetRevision}`} for this run).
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

function DifferencesTable({ c, r, kinds, hideVersion }: { c: RunComparison; r: RunComparisonResponse; kinds: ReadonlySet<DiffKind>; hideVersion: boolean }) {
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
            <th className="py-2 pr-3 font-semibold">Baseline</th>
            <th className="py-2 pr-4 font-semibold">This run</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((d, i) => (
            <tr key={`${d.key}|${d.kind}|${d.parameter ?? ""}|${i}`} className="border-b border-line align-top">
              <td className="px-4 py-2">
                <span className="block font-mono break-all text-ink">{keyText(d)}</span>
                <span className="mt-0.5 flex gap-2 text-[11.5px]">
                  {differenceLinks(d, r.run.sessionId, r.baseline.sessionId).map((l) => (
                    <a key={l.side} href={l.href} title={l.title} className="text-accent-ink hover:underline">
                      {l.label}
                    </a>
                  ))}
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

function AlignedList({ c, r, onlyDifferent }: { c: RunComparison; r: RunComparisonResponse; onlyDifferent: boolean }) {
  const rows = filterAligned(c.aligned, onlyDifferent);
  if (c.aligned.length === 0) return <Empty title="No events">Neither run has events.</Empty>;
  if (rows.length === 0) return <Empty title="No differences found">Every paired event is the same.</Empty>;
  const side = (eventName: string, id: string | null, occurrence: number | null, offset: number | null, sessionId: string, title: string) =>
    id === null ? (
      <span className="text-muted" aria-label="no event">
        —
      </span>
    ) : (
      <a href={href.session(sessionId, id)} title={title} className="flex min-w-0 items-baseline gap-2 hover:underline">
        <span className="truncate font-mono text-ink">
          {eventName} #{occurrence}
        </span>
        <span className="shrink-0 text-[11px] text-muted tabular-nums">{offsetText(offset)}</span>
      </a>
    );
  return (
    <div className="nx-scroll max-h-[calc(100vh-380px)] min-h-[260px] overflow-auto">
      <table className="w-full table-fixed text-[12.5px]">
        <thead className="sticky top-0 bg-soft">
          <tr className="border-b border-line text-left text-[10.5px] tracking-[1px] text-muted uppercase">
            <th className="w-[44%] px-4 py-2 font-semibold">Baseline · {r.baseline.name}</th>
            <th className="w-[12%] py-2 text-center font-semibold">
              <span className="sr-only">Difference</span>
            </th>
            <th className="w-[44%] py-2 pr-4 font-semibold">This run · {r.run.name}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const m = alignedMarker(row);
            return (
              <tr key={row.position} className="border-b border-line">
                <td className="px-4 py-1.5">{side(row.eventName, row.baselineEventId, row.baselineOccurrence, row.baselineOffsetMs, r.baseline.sessionId, "Open in the baseline's timeline")}</td>
                <td className={`py-1.5 text-center font-mono font-semibold ${MARKER_TONE[m.tone]}`} title={m.label}>
                  {m.text}
                  <span className="sr-only">: {m.label}</span>
                </td>
                <td className="py-1.5 pr-4">{side(row.eventName, row.runEventId, row.runOccurrence, row.runOffsetMs, r.run.sessionId, "Open in this run's timeline")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
