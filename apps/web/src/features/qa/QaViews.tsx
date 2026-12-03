/**
 * QA findings in the Live stream, the Inspector and the Session Timeline.
 * Captured values are never part of a result; where one is shown, it comes
 * from the event and renders as text.
 */
import { useState } from "react";
import { QA_STATUS_LABELS, type NormalizedEvent, type QaResult, type QaStatus } from "@ga4md/event-engine/protocol";
import { href } from "../../app/route.ts";
import { Badge, Button } from "../../components/ui.tsx";
import { checkLabel, countResults, expectedText, sortForDisplay, starterRuleFor, targetText } from "./model.ts";
import { draftRuleStore } from "./useRules.ts";

const STATUS_TONE: Record<QaStatus, "error" | "warn" | "neutral" | "ok"> = { fail: "error", warning: "warn", not_checkable: "neutral", pass: "ok" };
const STATUS_TITLE: Record<QaStatus, string> = {
  fail: "The rule did not hold on what was logged.",
  warning: "Heuristic match: a possible duplicate, not a proof of one.",
  not_checkable: "The capture does not carry what this rule needs. Not a failure, not a pass.",
  pass: "The rule held on what was logged. This does not prove GA4 accepted the event.",
};

export function QaStatusBadge({ status }: { status: QaStatus }) {
  return (
    <Badge tone={STATUS_TONE[status]} title={STATUS_TITLE[status]}>
      {status === "fail" ? "✕ " : status === "warning" ? "≈ " : status === "pass" ? "✓ " : "? "}
      {QA_STATUS_LABELS[status]}
    </Badge>
  );
}

/** Compact counts for a list row: rule failures and heuristic warnings only. */
export function QaRowBadges({ results }: { results: readonly QaResult[] | undefined }) {
  const c = countResults(results);
  if (c.fail + c.warning === 0) return null;
  const list = (s: QaStatus) =>
    (results ?? [])
      .filter((r) => r.status === s)
      .map((r) => `${r.ruleLabel}: ${targetText(r)}`)
      .join("\n");
  return (
    <>
      {c.fail > 0 && (
        <Badge tone="error" title={`QA rule failures:\n${list("fail")}`}>
          ✕ {c.fail} rule{c.fail === 1 ? "" : "s"}
        </Badge>
      )}
      {c.warning > 0 && (
        <Badge tone="warn" title={`Possible duplicate (heuristic, not proof):\n${list("warning")}`}>
          ≈ duplicate?
        </Badge>
      )}
    </>
  );
}

/** Small marks next to a parameter in the Inspector's table. */
export function QaParamMarks({ results }: { results: readonly QaResult[] }) {
  const shown = results.filter((r) => r.status !== "pass");
  if (shown.length === 0) return null;
  return (
    <span className="mt-0.5 flex flex-wrap gap-1">
      {sortForDisplay(shown).map((r) => (
        <Badge key={r.id} tone={STATUS_TONE[r.status]} title={`${r.ruleLabel}\n${r.message}`}>
          {r.status === "fail" ? "✕" : r.status === "warning" ? "≈" : "?"} {checkLabel(r)}
        </Badge>
      ))}
    </span>
  );
}

export type EventQaState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ok"; results: QaResult[]; rules: { appIdentifier: string; stored: boolean; revision: number | null }; note?: string };

export function QaSection({ qa, event, onSelectEvent }: { qa: EventQaState; event: NormalizedEvent; onSelectEvent?: (id: string) => void }) {
  const [showPasses, setShowPasses] = useState(false);
  const app = event.app.packageName;
  const startRule = () => {
    draftRuleStore.set({ app, rule: starterRuleFor(event), fromEventId: event.id });
    window.location.hash = href.rules(app);
  };
  const header = (
    <div className="mb-1 flex flex-wrap items-center gap-2">
      <h3 className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">QA checks</h3>
      {qa.state === "ok" && (
        <a href={href.rules(app)} className="text-[11px] text-sky-400 hover:underline" title="Edit the rules for this app">
          {qa.rules.stored ? `rules rev ${qa.rules.revision}` : "default rules"} →
        </a>
      )}
      <Button kind="ghost" className="ml-auto" onClick={startRule} title="Open the QA Rules page with a draft rule for this event name (not saved until you save)">
        Start a rule from this event…
      </Button>
    </div>
  );
  if (qa.state === "loading") {
    return (
      <section aria-label="QA checks">
        {header}
        <p className="text-[12px] text-neutral-500">Checking rules…</p>
      </section>
    );
  }
  if (qa.state === "error") {
    return (
      <section aria-label="QA checks">
        {header}
        <p role="alert" className="text-[12px] text-red-300">
          Could not check the QA rules: {qa.message}
        </p>
      </section>
    );
  }
  const c = countResults(qa.results);
  const sorted = sortForDisplay(qa.results);
  const shown = showPasses ? sorted : sorted.filter((r) => r.status !== "pass");
  return (
    <section aria-label="QA checks">
      {header}
      <p className="mb-1.5 flex flex-wrap gap-1.5 text-[11px]">
        <span className={c.fail ? "text-red-300" : "text-neutral-500"}>{c.fail} failed</span>·
        <span className={c.warning ? "text-amber-300" : "text-neutral-500"}>{c.warning} possible duplicate (heuristic)</span>·
        <span className="text-neutral-500">{c.not_checkable} not checkable</span>·<span className="text-neutral-500">{c.pass} passed</span>
        {c.pass > 0 && (
          <button type="button" className="text-sky-400 hover:underline" onClick={() => setShowPasses((x) => !x)}>
            {showPasses ? "hide passes" : "show passes"}
          </button>
        )}
      </p>
      {qa.results.length === 0 ? (
        <p className="text-[12px] text-neutral-500">No rule applies to this event.</p>
      ) : shown.length === 0 ? (
        <p className="text-[12px] text-emerald-300/80">Every rule that applies held on what was logged.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {shown.map((r) => (
            <li key={r.id} className="rounded border border-neutral-800 bg-neutral-900/40 px-2 py-1 text-[12px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <QaStatusBadge status={r.status} />
                <span className="text-neutral-400">{checkLabel(r)}</span>
                <span className="font-mono text-neutral-200">{targetText(r)}</span>
              </div>
              <p className="mt-0.5 break-words text-neutral-300">{r.message}</p>
              <p className="mt-0.5 font-mono text-[10.5px] break-all text-neutral-500" title={r.rulePath}>
                rule: {r.ruleLabel}
                {expectedText(r) !== null && <> · expected: {expectedText(r)}</>}
              </p>
              {r.relatedEventIds && r.relatedEventIds.length > 0 && (
                <p className="mt-0.5 text-[11px] text-neutral-400">
                  Matched events:{" "}
                  {r.relatedEventIds.map((id, i) => (
                    <span key={id}>
                      {i > 0 && ", "}
                      {onSelectEvent ? (
                        <button type="button" className="font-mono text-sky-400 hover:underline" onClick={() => onSelectEvent(id)}>
                          {id}
                        </button>
                      ) : (
                        <a href={href.event(id)} className="font-mono text-sky-400 hover:underline">
                          {id}
                        </a>
                      )}
                    </span>
                  ))}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {qa.note && <p className="mt-1 text-[11px] text-neutral-500">{qa.note}</p>}
      <p className="mt-1 text-[11px] text-neutral-600">A passing rule describes what the device logged. It does not prove GA4 received or accepted the event.</p>
    </section>
  );
}
