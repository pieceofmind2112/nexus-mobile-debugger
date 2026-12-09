/**
 * Milestone 17: the Live debugger's Sequence tab. One sequence of the shown
 * session's app is tracked; it is tested here, with the shared engine, on the
 * events the page holds, again on new events at most every 250 ms. While the
 * session captures, the latest attempt's unreached steps are waiting.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ATTEMPT_STATUS_LABELS,
  evaluateSequence,
  type NormalizedEvent,
  type Sequence,
  type SequenceTestResult,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Banner, inputClass } from "../../components/ui.tsx";
import { loadSequenceChoice, saveSequenceChoice } from "../../lib/prefs.ts";
import { liveTabLabel, nextEvalDelay, noAttemptText } from "../sequences/model.ts";
import { ATTEMPT_TONE, NoAttemptNearMisses, StepList } from "../sequences/SequenceResult.tsx";
import { useSequences } from "../sequences/useSequences.ts";
import { plural } from "../../lib/plural.ts";

export interface LiveSequenceState {
  app: string | null;
  sequences: StoredSequence[] | null;
  error: string | null;
  chosen: StoredSequence | null;
  choose: (id: string | null) => void;
  result: SequenceTestResult | null;
  open: boolean;
  label: { text: string; tone: "error" | "ok" | null };
}

interface EvalInputs {
  events: readonly NormalizedEvent[];
  sequence: Sequence | null;
  open: boolean;
}

/** Re-evaluates when the inputs change, at most once every 250 ms (the last change always gets a run). */
function useThrottledResult(inputs: EvalInputs): SequenceTestResult | null {
  const [result, setResult] = useState<SequenceTestResult | null>(null);
  const lastRun = useRef<number | null>(null);
  useEffect(() => {
    const delay = nextEvalDelay(lastRun.current, performance.now());
    const t = setTimeout(() => {
      lastRun.current = performance.now();
      setResult(inputs.sequence ? evaluateSequence(inputs.events, inputs.sequence, { open: inputs.open }) : null);
    }, delay);
    return () => clearTimeout(t);
  }, [inputs]);
  return inputs.sequence ? result : null;
}

export function useLiveSequence(app: string | null, capturing: boolean): LiveSequenceState {
  const stream = useApp((s) => s.stream);
  const list = useSequences(app);
  const sequences = app && list.state === "ok" ? list.data : null;
  const [choice, setChoice] = useState<{ app: string | null; id: string | null }>(() => ({ app, id: app ? loadSequenceChoice(app) : null }));
  const remembered = choice.app === app ? choice.id : app ? loadSequenceChoice(app) : null;
  // The remembered sequence, else the app's most recently updated one.
  const chosen = sequences ? (sequences.find((s) => s.id === remembered) ?? sequences[0] ?? null) : null;
  const choose = (id: string | null) => {
    setChoice({ app, id });
    if (app) saveSequenceChoice(app, id);
  };
  const events = useMemo(() => [...stream.byId.values()].filter((e: NormalizedEvent) => e.sessionId === stream.sessionId), [stream.byId, stream.sessionId]);
  const sequence = chosen?.sequence ?? null;
  const inputs = useMemo(() => ({ events, sequence, open: capturing }), [events, sequence, capturing]);
  const result = useThrottledResult(inputs);
  return {
    app,
    sequences,
    error: list.state === "error" ? list.message : null,
    chosen,
    choose,
    result,
    open: capturing,
    label: liveTabLabel(result, chosen?.sequence.steps.length ?? 0),
  };
}

/** The tab's panel: the sequence select, the latest attempt's steps, earlier attempts in one line. */
export function LiveSequencePanel({ s, onSelect, notLoaded }: { s: LiveSequenceState; onSelect: (eventId: string) => void; notLoaded: number }) {
  const stream = useApp((x) => x.stream);
  const sessionId = stream.sessionId;
  if (!s.app) return <p className="px-4 py-6 text-[13px] text-muted">No session is shown yet. Start a capture, or open one from Sessions.</p>;
  if (s.error) {
    return (
      <div className="p-4">
        <Banner tone="error">Could not read the sequences: {s.error}</Banner>
      </div>
    );
  }
  if (!s.sequences) return <p className="px-4 py-6 text-[13px] text-muted">Loading sequences…</p>;
  if (s.sequences.length === 0) {
    return (
      <div className="px-4 py-6 text-[13px] text-sub">
        <p className="font-medium text-ink">
          No sequence for <span className="font-mono">{s.app}</span> yet.
        </p>
        <p className="mt-1">
          Write down the journey you expect, then follow it here while you walk it on the phone.{" "}
          <a href={href.newSequence(s.app)} className="font-semibold text-accent-ink hover:underline">
            New sequence
          </a>
        </p>
      </div>
    );
  }
  const r = s.result;
  const latest = r?.attempts.at(-1) ?? null;
  const earlier = r ? r.attempts.slice(0, -1) : [];
  const byId = stream.byId;
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <label className="sr-only" htmlFor="nx-live-sequence">
          Sequence
        </label>
        <select id="nx-live-sequence" value={s.chosen?.id ?? ""} onChange={(e) => s.choose(e.target.value || null)} className={`${inputClass} min-w-0 flex-1`}>
          {s.sequences.map((q) => (
            <option key={q.id} value={q.id}>
              {q.sequence.name}
            </option>
          ))}
        </select>
        {s.chosen && sessionId && (
          <a href={href.sequence(s.chosen.id, sessionId)} className="text-[12px] font-semibold text-accent-ink hover:underline">
            Open in Sequences
          </a>
        )}
      </div>
      {notLoaded > 0 && (
        <p className="border-b border-line bg-soft px-4 py-1.5 text-[11.5px] text-sub">
          This covers the events loaded on this page; {notLoaded.toLocaleString("en-US")} older events are not.{" "}
          {s.chosen && sessionId && (
            <a href={href.sequence(s.chosen.id, sessionId)} className="text-accent-ink hover:underline">
              Test the whole session →
            </a>
          )}
        </p>
      )}
      <div className="nx-scroll h-[clamp(325px,50vh,620px)] overflow-y-auto px-4 py-2">
        {!r || !s.chosen ? (
          <p className="py-4 text-[13px] text-muted">Testing…</p>
        ) : !latest ? (
          <>
            <p className="py-4 text-[13px] text-sub">
              {r.stepCounts && r.windowEventCount > 0 ? `Waiting for the first step. ${noAttemptText(s.chosen.sequence.steps, r.stepCounts)}` : "Waiting for the first step."}
            </p>
            <NoAttemptNearMisses result={r} sequence={s.chosen.sequence} events={byId} target={{ kind: "select", onSelect }} />
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 py-1.5">
              <span className="text-[13px] font-semibold text-ink">Attempt {latest.index}</span>
              <Badge tone={ATTEMPT_TONE[latest.status]}>{ATTEMPT_STATUS_LABELS[latest.status]}</Badge>
              {s.open && <Badge tone="live">live</Badge>}
              {earlier.length > 0 && (
                <span className="text-[12px] text-sub">
                  {earlier.length} earlier attempt{earlier.length === 1 ? "" : "s"}: {earlier.filter((a) => a.status === "passed").length} passed,{" "}
                  {earlier.filter((a) => a.status === "failed").length} failed
                </span>
              )}
            </div>
            <StepList attempt={latest} sequence={s.chosen.sequence} events={byId} target={{ kind: "select", onSelect }} />
            {(() => {
              const unexpected = latest.events.filter((e) => e.mark === "unexpected").length;
              const duplicates = s.chosen.sequence.strict ? latest.events.filter((e) => e.mark === "duplicate").length : 0;
              const parts = [unexpected > 0 ? plural(unexpected, "unexpected event") : null, duplicates > 0 ? plural(duplicates, "duplicate") : null].filter(Boolean);
              return parts.length > 0 ? <p className="mt-2 text-[12px] text-error">{parts.join(" and ")} between the steps.</p> : null;
            })()}
          </>
        )}
      </div>
    </div>
  );
}
