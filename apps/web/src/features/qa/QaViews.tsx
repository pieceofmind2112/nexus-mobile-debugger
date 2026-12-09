/**
 * QA findings in the Live stream, the Inspector and the Session Timeline.
 * Captured values are never part of a result; where one is shown, it comes
 * from the event and renders as text.
 */
import { useState } from "react";
import { QA_STATUS_LABELS, type NormalizedEvent, type QaResult, type QaStatus } from "@nexus-mobile/event-engine/protocol";
import { href } from "../../app/route.ts";
import { Icon, type IconName } from "../../components/icons.tsx";
import { Badge, Button } from "../../components/ui.tsx";
import { checkLabel, countResults, expectedText, sortForDisplay, starterRuleFor, targetText } from "./model.ts";
import { draftRuleStore } from "./useRules.ts";
import { plural } from "../../lib/plural.ts";

const STATUS_TONE: Record<QaStatus, "error" | "warn" | "slate" | "ok"> = { fail: "error", warning: "warn", not_checkable: "slate", pass: "ok" };
const STATUS_TITLE: Record<QaStatus, string> = {
  fail: "The rule did not hold on what was logged.",
  warning: "Heuristic match: a possible duplicate, not a proof of one.",
  not_checkable: "The capture does not carry what this rule needs. Not a failure, not a pass.",
  pass: "The rule held on what was logged. This does not prove GA4 accepted the event.",
};

const STATUS_ICON: Record<QaStatus, IconName> = { fail: "error", warning: "warning", not_checkable: "info", pass: "check" };

export function QaStatusBadge({ status }: { status: QaStatus }) {
  return (
    <Badge tone={STATUS_TONE[status]} title={STATUS_TITLE[status]}>
      <Icon name={STATUS_ICON[status]} size={12} />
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
    draftRuleStore.set({ app, kind: "event_rule", rule: starterRuleFor(event), fromEventId: event.id });
    window.location.hash = href.rules(app);
  };
  const c = qa.state === "ok" ? countResults(qa.results) : null;
  const n = c ? c.fail + c.warning : null;
  return (
    <section aria-label="QA rules" className="rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className={n ? (c!.fail ? "text-error" : "text-warn") : "text-muted"}>
          <Icon name={n ? (c!.fail ? "error" : "warning") : "check"} size={15} />
        </span>
        <h3 className="text-[13px] font-semibold text-ink">
          QA rules · {n === null ? "…" : `${n} finding${n === 1 ? "" : "s"}`}
        </h3>
        {qa.state === "ok" && (
          <a href={href.rules(app)} className="ml-auto truncate text-[11.5px] text-accent-ink hover:underline" title="Open this app's QA rules">
            QA rules · <span className="font-mono">{app}</span> · {qa.rules.stored ? `revision ${qa.rules.revision}` : "default rules"}
          </a>
        )}
      </header>
      <div className="px-3 py-2.5">
        {qa.state === "loading" ? (
          <p className="text-[12px] text-muted">Checking rules…</p>
        ) : qa.state === "error" ? (
          <p role="alert" className="text-[12px] text-error">
            Could not check the QA rules: {qa.message}
          </p>
        ) : (
          <QaList qa={qa} showPasses={showPasses} setShowPasses={setShowPasses} onSelectEvent={onSelectEvent} app={app} />
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button kind="ghost" onClick={startRule} title="Open the Rules page with a draft rule for this event name (not saved until you save)">
            Start a rule from this event…
          </Button>
        </div>
        {qa.state === "ok" && qa.note && <p className="mt-1 text-[11px] text-muted">{qa.note}</p>}
        <p className="mt-1 text-[11px] text-muted">A passing rule describes what the device logged. It does not prove GA4 received or accepted the event.</p>
      </div>
    </section>
  );
}

function QaList({
  qa,
  showPasses,
  setShowPasses,
  onSelectEvent,
  app,
}: {
  qa: Extract<EventQaState, { state: "ok" }>;
  showPasses: boolean;
  setShowPasses: (f: (x: boolean) => boolean) => void;
  onSelectEvent?: (id: string) => void;
  app: string;
}) {
  const c = countResults(qa.results);
  const sorted = sortForDisplay(qa.results);
  const shown = showPasses ? sorted : sorted.filter((r) => r.status !== "pass");
  return (
    <>
      <p className="mb-2 flex flex-wrap gap-x-2 gap-y-0.5 text-[11.5px] text-muted">
        <span className={c.fail ? "font-medium text-error" : ""}>{c.fail} failed</span>·
        <span className={c.warning ? "font-medium text-warn" : ""}>{plural(c.warning, "possible duplicate")} (heuristic)</span>·<span>{c.not_checkable} not checkable</span>·
        <span>{c.pass} passed</span>
        {c.pass > 0 && (
          <button type="button" className="text-accent-ink hover:underline" onClick={() => setShowPasses((x) => !x)}>
            {showPasses ? "hide passes" : "show passes"}
          </button>
        )}
      </p>
      {c.fail + c.warning === 0 && (
        <p className="mb-2 flex items-center gap-1.5 text-[12.5px] text-ink">
          <span className="text-ok">
            <Icon name="check" size={14} />
          </span>
          No QA findings
          <a href={href.rules(app)} className="ml-1 text-accent-ink hover:underline">
            {qa.results.length === 0 ? "No rule applies to this event. Edit the rules for this app →" : "Rules for this app →"}
          </a>
        </p>
      )}
      {shown.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {shown.map((r) => (
            <li key={r.id} className={`rounded-md border px-2.5 py-1.5 text-[12px] ${r.status === "fail" ? "border-error-line bg-error-soft" : r.status === "warning" ? "border-warn-line bg-warn-soft" : "border-line bg-soft"}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <QaStatusBadge status={r.status} />
                <span className="text-sub">{checkLabel(r)}</span>
                <span className="font-mono break-all text-ink">{targetText(r)}</span>
              </div>
              <p className="mt-0.5 break-words text-ink">{r.message}</p>
              <p className="mt-0.5 font-mono text-[10.5px] break-all text-muted" title={r.rulePath}>
                rule: {r.ruleLabel}
                {expectedText(r) !== null && <> · expected: {expectedText(r)}</>}
              </p>
              {r.relatedEventIds && r.relatedEventIds.length > 0 && (
                <p className="mt-0.5 text-[11px] text-sub">
                  Matched events:{" "}
                  {r.relatedEventIds.map((id, i) => (
                    <span key={id}>
                      {i > 0 && ", "}
                      {onSelectEvent ? (
                        <button type="button" className="font-mono text-accent-ink hover:underline" onClick={() => onSelectEvent(id)}>
                          {id}
                        </button>
                      ) : (
                        <a href={href.event(id)} className="font-mono text-accent-ink hover:underline">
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
    </>
  );
}
