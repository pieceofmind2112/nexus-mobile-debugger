/**
 * The pair Inspector (Milestone 16): the side panel of the Compare page's
 * Aligned view. It shows one aligned row's two events together: a parameter
 * comparison table first, then each event's own Inspector (the Timeline's),
 * side by side when there is room, otherwise behind a switch. Every captured
 * value renders as text, as stored.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { DIFF_KIND_LABELS, type AlignedRow, type NormalizedEvent, type RunComparison, type RunComparisonResponse } from "@nexus-mobile/event-engine/protocol";
import { useApi } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Button, Kbd, Segmented, SectionLabel } from "../../components/ui.tsx";
import { Inspector } from "../inspector/Inspector.tsx";
import { capitalize, DIFF_TONE, type RefWord } from "./model.ts";
import { filterPairRows, pairFindings, pairLayout, pairParameterRows, pairText, type PairParamRow } from "./pair.ts";

type Loaded = { state: "loading" } | { state: "error"; message: string } | { state: "ok"; event: NormalizedEvent };

/** One event read from the agent (null id: nothing to read). */
function useEvent(id: string | null): Loaded | null {
  const api = useApi();
  const [got, setGot] = useState<{ id: string; value: Loaded } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    api.eventDetail(id).then(
      (r) => live && setGot({ id, value: { state: "ok", event: r.event } }),
      (e: unknown) => live && setGot({ id, value: { state: "error", message: e instanceof Error ? e.message : String(e) } }),
    );
    return () => {
      live = false;
    };
  }, [api, id]);
  if (!id) return null;
  return got && got.id === id ? got.value : { state: "loading" };
}

function useWidth(el: HTMLElement | null): number {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    // Fires once on observe (before the first paint), then on every size change.
    const ro = new ResizeObserver(([entry]) => setW(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return w;
}

const ROW_TONE = { error: "bg-error-soft", warn: "bg-warn-soft", info: "bg-info-soft", ok: "bg-ok-soft" } as const;
const LEFT_TONE = { error: "shadow-[inset_3px_0_0_var(--color-error)]", warn: "shadow-[inset_3px_0_0_var(--color-warn)]", info: "shadow-[inset_3px_0_0_var(--color-info)]", ok: "" } as const;

export function PairInspector({ c, r, row, word, onClose }: { c: RunComparison; r: RunComparisonResponse; row: AlignedRow; word: RefWord; onClose: () => void }) {
  const base = useEvent(row.baselineEventId);
  const run = useEvent(row.runEventId);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const width = useWidth(box);
  const [onlyDiffering, setOnlyDiffering] = useState(false);
  const [shown, setShown] = useState<"baseline" | "run">("run");
  const Word = capitalize(word);
  const paired = row.baselineEventId !== null && row.runEventId !== null;
  const findings = paired ? pairFindings(c, row) : [];

  return (
    <div ref={setBox} className="flex min-w-0 flex-col" aria-label="Pair inspector">
      <header className="sticky top-0 z-10 flex flex-col gap-1 border-b border-line bg-surface px-4 py-3">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 font-mono text-[15px] font-semibold break-all text-ink">{row.eventName}</h2>
          <Button kind="ghost" onClick={onClose} title="Close the pair inspector (Esc)" aria-label="Close the pair inspector">
            <Icon name="close" size={14} />
          </Button>
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-sub">
          <span>{pairText(row, word, c.aligned.length)}</span>
          {row.moved && <Badge tone="info">moved</Badge>}
          {row.runEventId && (
            <a href={href.session(r.run.sessionId, row.runEventId)} className="text-accent-ink hover:underline" title="Open in this run's timeline">
              Run
            </a>
          )}
          {row.baselineEventId && (
            <a href={href.session(r.baseline.sessionId, row.baselineEventId)} className="text-accent-ink hover:underline" title={`Open in the ${word}'s timeline`}>
              {Word}
            </a>
          )}
        </p>
        <p className="text-[11px] text-muted">
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> move through the aligned rows · <Kbd>Esc</Kbd> closes
        </p>
      </header>

      {!paired ? (
        <>
          <p className="mx-4 mt-3 rounded-md border border-line bg-soft px-2.5 py-1.5 text-[12px] text-sub">
            {row.runEventId === null ? `Only the ${word} has this event: this run has no partner for it.` : `Only this run has this event: the ${word} has no partner for it.`}
          </p>
          <Inspector eventId={row.runEventId ?? row.baselineEventId} />
        </>
      ) : (
        <>
          <section aria-label="Parameters compared" className="flex flex-col gap-2 px-4 pt-3 pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <SectionLabel>Parameters</SectionLabel>
              <label className="ml-auto flex items-center gap-1.5 text-[12px] text-sub">
                <input type="checkbox" className="accent-accent" checked={onlyDiffering} onChange={(e) => setOnlyDiffering(e.target.checked)} />
                Only differing parameters
              </label>
            </div>
            {base?.state === "ok" && run?.state === "ok" ? (
              <ParamCompare rows={pairParameterRows(base.event, run.event, c)} onlyDiffering={onlyDiffering} word={word} />
            ) : base?.state === "error" || run?.state === "error" ? (
              <p role="alert" className="rounded-lg border border-error-line bg-error-soft px-2 py-1.5 text-[12px] text-error">
                Could not read {base?.state === "error" ? `the ${word}'s event` : "this run's event"} from the agent:{" "}
                {base?.state === "error" ? base.message : run?.state === "error" ? run.message : ""}
              </p>
            ) : (
              <p className="text-[12px] text-muted">Reading both events…</p>
            )}
            {findings.length > 0 && (
              <ul aria-label="Findings that differ" className="flex flex-col gap-1">
                {findings.map((f, i) => (
                  <li key={i} className="flex items-start gap-2 text-[12px]">
                    <Badge tone={DIFF_TONE[f.kind]}>{DIFF_KIND_LABELS[f.kind]}</Badge>
                    <span className="nx-wrap min-w-0 flex-1 text-ink">{f.after ?? f.before}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <BothInspectors row={row} word={word} layout={pairLayout(width)} shown={shown} onShow={setShown} />
        </>
      )}
    </div>
  );
}

function ParamCompare({ rows, onlyDiffering, word }: { rows: PairParamRow[]; onlyDiffering: boolean; word: RefWord }) {
  const shown = filterPairRows(rows, onlyDiffering);
  if (rows.length === 0) return <p className="text-[12px] text-muted">Neither event has parameters.</p>;
  if (shown.length === 0) return <p className="text-[12px] text-muted">Every parameter is the same on both sides.</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <table className="w-full table-fixed font-mono text-[12px]">
        <thead className="bg-soft">
          <tr className="text-left font-sans text-[10.5px] tracking-[1px] text-muted uppercase">
            <th className="w-[30%] px-2.5 py-1.5 font-semibold">Parameter</th>
            <th className="px-2.5 py-1.5 font-semibold">{capitalize(word)}</th>
            <th className="px-2.5 py-1.5 font-semibold">Run</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => {
            const tone = p.volatile ? null : p.tone;
            return (
              <tr
                key={p.name}
                data-kind={p.kind}
                className={`border-t border-line align-top ${tone ? ROW_TONE[tone] : ""} ${p.volatile ? "text-muted" : ""}`}
                title={p.kind === "same" ? undefined : DIFF_KIND_LABELS[p.kind]}
              >
                <td className={`nx-wrap px-2.5 py-1.5 ${tone ? LEFT_TONE[tone] : ""} ${p.volatile ? "" : "text-ink"}`}>
                  {p.name}
                  {p.kind !== "same" && <span className="sr-only"> ({DIFF_KIND_LABELS[p.kind].toLowerCase()})</span>}
                  {p.volatile && <span className="mt-0.5 block font-sans text-[10.5px] text-muted">volatile</span>}
                  {p.versionLinked && (
                    <span className="mt-0.5 block font-sans text-[10.5px] text-info" title={`The value goes from the ${word}'s app version to this run's`}>
                      version
                    </span>
                  )}
                </td>
                <Value side={p.baseline} showType={p.typeDiffers} volatile={p.volatile} />
                <Value side={p.run} showType={p.typeDiffers} volatile={p.volatile} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Value({ side, showType, volatile }: { side: PairParamRow["baseline"]; showType: boolean; volatile: boolean }) {
  if (side === null)
    return (
      <td className="px-2.5 py-1.5 text-muted" aria-label="not logged">
        —
      </td>
    );
  return (
    <td className={`nx-wrap px-2.5 py-1.5 ${volatile ? "" : "text-ink"}`}>
      {side.rawValue === "" ? <span className="font-sans text-muted">(empty)</span> : side.rawValue}
      {showType && <span className="mt-0.5 block font-sans text-[11px] text-sub">{side.type}</span>}
    </td>
  );
}

function BothInspectors({
  row,
  word,
  layout,
  shown,
  onShow,
}: {
  row: AlignedRow;
  word: RefWord;
  layout: "side" | "switch";
  shown: "baseline" | "run";
  onShow: (s: "baseline" | "run") => void;
}) {
  const Word = capitalize(word);
  if (layout === "side") {
    return (
      <div className="grid grid-cols-2 gap-4 border-t border-line" data-pair-layout="side">
        <section aria-label={`${Word} event`} className="min-w-0 border-r border-line">
          <h3 className="px-4 pt-3 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">{Word}</h3>
          <Inspector eventId={row.baselineEventId} />
        </section>
        <section aria-label="Run event" className="min-w-0">
          <h3 className="px-4 pt-3 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Run</h3>
          <Inspector eventId={row.runEventId} />
        </section>
      </div>
    );
  }
  return (
    <div className="border-t border-line" data-pair-layout="switch">
      <div className="flex items-center gap-2 px-4 pt-3">
        <Segmented<"baseline" | "run">
          label="Event to inspect"
          value={shown}
          onChange={onShow}
          options={[
            { value: "baseline", label: Word, title: `The ${word}'s event` },
            { value: "run", label: "Run", title: "This run's event" },
          ]}
        />
        <span className="text-[11px] text-muted">Widen the panel to see both side by side.</span>
      </div>
      <Inspector key={shown} eventId={shown === "baseline" ? row.baselineEventId : row.runEventId} />
    </div>
  );
}
