/**
 * `#/runs/<runId>/compare/<baselineId>` (Milestone 12): a saved run compared
 * with its app's baseline. The agent computes the comparison (compare.ts);
 * this page shows it. Captured values render as text only.
 */
import { useEffect, useState } from "react";
import { DIFF_KIND_LABELS, DIFF_KINDS, type DiffKind, type RunComparisonResponse } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Banner, Card } from "../../components/ui.tsx";
import { formatLocal } from "../sessions/history.ts";
import { countsText, DIFF_TONE, filterDifferences, VOLATILE_TEXT } from "./model.ts";

export function ComparePage({ runId, baselineId }: { runId: string; baselineId: string }) {
  const api = useApi();
  const [volatile, setVolatile] = useState<"ignore" | "include">("ignore");
  const [kinds, setKinds] = useState<ReadonlySet<DiffKind>>(new Set());
  const [data, setData] = useState<{ key: string; value: RunComparisonResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${runId}|${baselineId}|${volatile}`;

  useEffect(() => {
    let live = true;
    api.compareRuns(runId, baselineId, volatile).then(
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
  }, [api, runId, baselineId, volatile, key]);

  const r = data?.value ?? null;
  const c = r?.comparison ?? null;
  const shown = c ? filterDifferences(c, kinds) : [];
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
      {c && r && (
        <Card
          title="Differences"
          icon="compare"
          count={c.differences.length}
          actions={
            <label className="flex items-center gap-2 text-[12.5px] text-sub" title={`Value and type changes of ${VOLATILE_TEXT}`}>
              <input type="checkbox" checked={volatile === "include"} onChange={(e) => setVolatile(e.target.checked ? "include" : "ignore")} />
              Include volatile parameters
            </label>
          }
          bodyClassName="p-0"
        >
          <div className="flex flex-col gap-2 border-b border-line px-4 py-3 text-[12.5px]">
            <p className="text-ink">
              {countsText(c)} · {c.matchedEvents} matched events · baseline {c.baselineEvents} events, this run {c.runEvents} events
              {c.volatile === "ignore" && c.volatileSkipped > 0 ? ` · ${c.volatileSkipped} volatile value change${c.volatileSkipped === 1 ? "" : "s"} not shown` : ""}
            </p>
            <p className="text-[11.5px] text-muted">
              Events are matched by name and occurrence order (the 1st <span className="font-mono">screen_view</span> with the 1st, and so on, in device-time order). Parameters
              are compared on the logged value and stored type exactly, never converted. Volatile parameters ({VOLATILE_TEXT}) differ on every run, so only their being added
              or missing is shown unless you include them. Findings are each run’s QA results frozen when it was saved (rules{" "}
              {r.baseline.qa.ruleSetRevision === null ? "defaults" : `rev ${r.baseline.qa.ruleSetRevision}`} for the baseline,{" "}
              {r.run.qa.ruleSetRevision === null ? "defaults" : `rev ${r.run.qa.ruleSetRevision}`} for this run).
            </p>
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
                    className={`rounded-md border px-2 py-0.5 text-[12px] font-medium ${on ? "border-accent bg-accent-soft text-accent-ink" : "border-line bg-control text-sub hover:bg-hover"}`}
                  >
                    {DIFF_KIND_LABELS[k]} ({c.counts[k]})
                  </button>
                );
              })}
            </div>
          </div>
          {c.differences.length === 0 ? (
            <div className="grid place-content-center justify-items-center gap-2 p-10 text-center">
              <Icon name="check" size={24} className="text-ok" />
              <b className="text-ink">No differences found</b>
              <p className="text-[12.5px] text-muted">Matched events have the same parameters, values, types and findings.</p>
            </div>
          ) : (
            <div className="nx-scroll max-h-[calc(100vh-360px)] min-h-[260px] overflow-auto">
              <table className="w-full table-fixed text-[12.5px]">
                <thead className="sticky top-0 bg-soft">
                  <tr className="border-b border-line text-left text-[10.5px] tracking-[1px] text-muted uppercase">
                    <th className="w-[22%] px-4 py-2 font-semibold">Event</th>
                    <th className="w-[14%] py-2 pr-3 font-semibold">Change</th>
                    <th className="w-[16%] py-2 pr-3 font-semibold">Parameter</th>
                    <th className="py-2 pr-3 font-semibold">Baseline</th>
                    <th className="py-2 pr-4 font-semibold">This run</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((d, i) => {
                    const target = d.runEventId ? href.session(r.run.sessionId, d.runEventId) : d.baselineEventId ? href.session(r.baseline.sessionId, d.baselineEventId) : null;
                    return (
                      <tr key={`${d.key}|${d.kind}|${d.parameter ?? ""}|${i}`} className="border-b border-line align-top">
                        <td className="px-4 py-2 font-mono break-all">
                          {target ? (
                            <a href={target} className="text-accent-ink hover:underline" title={d.runEventId ? "Open in this run's timeline" : "Open in the baseline's timeline"}>
                              {d.key}
                            </a>
                          ) : (
                            d.key
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <Badge tone={DIFF_TONE[d.kind]}>{DIFF_KIND_LABELS[d.kind]}</Badge>
                          {d.volatile && <span className="mt-0.5 block text-[10.5px] text-muted">volatile</span>}
                        </td>
                        <td className="py-2 pr-3 font-mono break-all">{d.parameter ?? "—"}</td>
                        <td className="py-2 pr-3 font-mono break-all whitespace-pre-wrap text-sub">{d.before ?? "—"}</td>
                        <td className="py-2 pr-4 font-mono break-all whitespace-pre-wrap text-ink">{d.after ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
