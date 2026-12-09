/**
 * Milestone 17: a sequence test's result. Used on the Sequences page (every
 * attempt) and on the Live tab (the latest attempt, compact). Event names and
 * values render as text only.
 */
import { useState, type ReactNode } from "react";
import {
  ATTEMPT_STATUS_LABELS,
  conditionText,
  EVENT_MARK_LABELS,
  STEP_STATUS_LABELS,
  stepTitle,
  type AttemptStatus,
  type EventMark,
  type NormalizedEvent,
  type Sequence,
  type SequenceAttempt,
  type StepStatus,
} from "@nexus-mobile/event-engine/protocol";
import { Icon, type IconName } from "../../components/icons.tsx";
import { Badge, type Tone } from "../../components/ui.tsx";
import { deviceTime } from "../live-events/format.ts";

export const ATTEMPT_TONE: Record<AttemptStatus, Tone> = { passed: "ok", failed: "error", in_progress: "info" };
const STEP_TONE: Record<StepStatus, Tone> = { matched: "ok", out_of_order: "error", missing: "error", waiting: "slate" };
const STEP_ICON: Record<StepStatus, IconName> = { matched: "check", out_of_order: "warning", missing: "error", waiting: "clock" };
const MARK_TONE: Record<EventMark, Tone> = { step: "ok", out_of_order: "error", duplicate: "error", unexpected: "error", ignored: "neutral", other: "neutral", after: "neutral" };

/** How an event is reached from a row: a link (Sequences page) or a click (Live tab, selects it in the Inspector). */
export type EventTarget = { kind: "link"; href: (eventId: string) => string } | { kind: "select"; onSelect: (eventId: string) => void };

function EventRef({ id, target, children, className = "" }: { id: string; target: EventTarget; children: ReactNode; className?: string }) {
  if (target.kind === "link") {
    return (
      <a href={target.href(id)} className={`text-accent-ink hover:underline ${className}`}>
        {children}
      </a>
    );
  }
  return (
    <button type="button" onClick={() => target.onSelect(id)} className={`text-left text-accent-ink hover:underline ${className}`}>
      {children}
    </button>
  );
}

/** The steps of one attempt, each marked; a tied event shows its device time. */
export function StepList({
  attempt,
  sequence,
  events,
  target,
}: {
  attempt: SequenceAttempt;
  sequence: Sequence;
  events: ReadonlyMap<string, NormalizedEvent>;
  target: EventTarget;
}) {
  return (
    <ol className="flex flex-col">
      {attempt.steps.map((s) => {
        const step = sequence.steps[s.step];
        const e = s.eventId ? events.get(s.eventId) : undefined;
        const cond = step ? conditionText(step) : "";
        return (
          <li key={s.step} className="flex items-start gap-2.5 border-b border-line py-2 last:border-b-0">
            <span className="w-6 flex-none pt-0.5 text-right font-mono text-[12px] text-muted">{s.step + 1}</span>
            <span className={`flex-none pt-0.5 ${s.status === "matched" ? "text-ok" : s.status === "waiting" ? "text-muted" : "text-error"}`} aria-hidden>
              <Icon name={STEP_ICON[s.status]} size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[13px] font-semibold break-words text-ink">{step ? stepTitle(step) : `step ${s.step + 1}`}</p>
              {step && (step.label !== undefined || cond) && (
                <p className="text-[12px] break-words text-sub">
                  {step.label !== undefined && <span className="font-mono">{step.eventName}</span>}
                  {step.label !== undefined && cond && " · "}
                  {cond}
                </p>
              )}
              {s.eventId && (
                <p className="text-[12px] text-sub">
                  <EventRef id={s.eventId} target={target} className="font-mono">
                    {e ? deviceTime(e) : s.eventId}
                  </EventRef>
                  {s.status === "out_of_order" && " · logged after a later step"}
                </p>
              )}
            </div>
            <Badge tone={STEP_TONE[s.status]}>{STEP_STATUS_LABELS[s.status]}</Badge>
          </li>
        );
      })}
    </ol>
  );
}

/** Every event of an attempt with its mark. Findings are in the error tone; ignored and "after" events are muted. */
export function AttemptEvents({
  attempt,
  sequence,
  events,
  target,
}: {
  attempt: SequenceAttempt;
  sequence: Sequence;
  events: ReadonlyMap<string, NormalizedEvent>;
  target: EventTarget;
}) {
  return (
    <table className="w-full text-[12.5px]">
      <thead>
        <tr className="text-left text-[10.5px] tracking-[1.1px] text-muted uppercase">
          <th className="py-1 pr-2 font-bold">Device time</th>
          <th className="py-1 pr-2 font-bold">Event</th>
          <th className="py-1 pr-2 font-bold">Step</th>
          <th className="py-1 font-bold">Mark</th>
        </tr>
      </thead>
      <tbody>
        {attempt.events.map((x) => {
          const e = events.get(x.eventId);
          const finding = x.mark === "unexpected" || x.mark === "out_of_order" || (x.mark === "duplicate" && sequence.strict);
          const muted = x.mark === "ignored" || x.mark === "after" || x.mark === "other" || (x.mark === "duplicate" && !sequence.strict);
          return (
            <tr key={x.eventId} className={`border-t border-line ${finding ? "bg-error-soft" : ""} ${muted ? "text-muted" : "text-ink"}`}>
              <td className="py-1 pr-2 font-mono whitespace-nowrap">
                <EventRef id={x.eventId} target={target}>
                  {e ? deviceTime(e) : "—"}
                </EventRef>
              </td>
              <td className="py-1 pr-2 font-mono break-all">{x.eventName}</td>
              <td className="py-1 pr-2 font-mono">{x.step === null ? "" : x.step + 1}</td>
              <td className="py-1">
                <Badge tone={finding ? "error" : MARK_TONE[x.mark]}>{EVENT_MARK_LABELS[x.mark]}</Badge>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** One attempt as a card: its status, steps, and (expandable) all its events. Failed attempts start open. */
export function AttemptCard({
  attempt,
  sequence,
  events,
  target,
  latest,
}: {
  attempt: SequenceAttempt;
  sequence: Sequence;
  events: ReadonlyMap<string, NormalizedEvent>;
  target: EventTarget;
  latest: boolean;
}) {
  const [showEvents, setShowEvents] = useState(attempt.status === "failed");
  const start = events.get(attempt.startEventId);
  return (
    <section className="rounded-lg border border-line bg-surface" aria-label={`Attempt ${attempt.index}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2">
        <h3 className="text-[14px] font-semibold text-ink">Attempt {attempt.index}</h3>
        <Badge tone={ATTEMPT_TONE[attempt.status]}>{ATTEMPT_STATUS_LABELS[attempt.status]}</Badge>
        {latest && <Badge tone="info">latest</Badge>}
        <span className="text-[12px] text-sub">
          {start ? `from ${deviceTime(start)}` : ""} · {attempt.events.length} event{attempt.events.length === 1 ? "" : "s"}
          {attempt.findings > 0 && ` · ${attempt.findings} finding${attempt.findings === 1 ? "" : "s"}`}
        </span>
        <button type="button" className="ml-auto text-[12px] font-semibold text-accent-ink hover:underline" aria-expanded={showEvents} onClick={() => setShowEvents((v) => !v)}>
          {showEvents ? "Hide events" : "Show all events"}
        </button>
      </header>
      <div className="px-3.5 py-1">
        <StepList attempt={attempt} sequence={sequence} events={events} target={target} />
      </div>
      {showEvents && (
        <div className="border-t border-line px-3.5 py-2">
          <AttemptEvents attempt={attempt} sequence={sequence} events={events} target={target} />
        </div>
      )}
    </section>
  );
}
