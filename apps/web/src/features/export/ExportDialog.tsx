/**
 * Export with a redaction preview (spec §6F). The file is built from what the
 * agent stored; "Redact identifiers" applies the rules you tick (the same
 * rules as `pnpm redact`) to a copy and shows what changes, per rule, before
 * anything is saved. The saved file records the rules applied (JSON:
 * `redaction.rules`; CSV: the `redaction_rules` column). Stored captures are
 * never altered.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ALL_REDACTION_RULES,
  buildEventExport,
  buildEventQa,
  QA_ENGINE_VERSION,
  REDACTION_RULES,
  type EvidenceLine,
  type NormalizedEvent,
  type RedactionRule,
} from "@ga4md/event-engine/protocol";
import { useApi } from "../../app/context.tsx";
import { Badge, Button } from "../../components/ui.tsx";
import { downloadText } from "./download.ts";
import { activeRules, exportFile, initialChoice, redact as redactData, toggleRule, type ExportData, type RedactionChoice } from "./model.ts";

type Source =
  | { kind: "session"; sessionId: string }
  | { kind: "event"; event: NormalizedEvent; evidence: readonly EvidenceLine[] }
  /** CSV of the events a list shows (Session Timeline). */
  | { kind: "csv"; sessionId: string; events: readonly NormalizedEvent[]; filtered: boolean };

export function ExportDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  const api = useApi();
  const [data, setData] = useState<ExportData | null>(source.kind === "csv" ? { kind: "csv", sessionId: source.sessionId, events: source.events, filtered: source.filtered } : null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<RedactionChoice>(initialChoice);

  useEffect(() => {
    if (source.kind === "csv") return;
    let live = true;
    const load = async () => {
      try {
        if (source.kind === "session") {
          const x = await api.exportSession(source.sessionId);
          if (live) setData({ kind: "session", data: x });
        } else {
          const e = source.event;
          const [h, rules, findings] = await Promise.all([api.health(), api.rules(e.app.packageName), api.findings(e.sessionId, e.id)]);
          const now = new Date().toISOString();
          // The agent's results over the whole session, with the rules read alongside (same revision, or the file says nothing it cannot back up).
          const qa =
            rules.revision === findings.ruleSetRevision
              ? buildEventQa({ engineVersion: QA_ENGINE_VERSION, computedAt: now, ruleSet: rules.ruleSet, ruleSetRevision: rules.revision }, findings.results)
              : undefined;
          if (live) setData({ kind: "event", data: buildEventExport(e, source.evidence, { exportedAt: now, agentVersion: h.version, parserVersions: h.parserVersions }, qa) });
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, [api, source]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Recomputed on every rule change: the preview always shows what would be saved.
  const redacted = useMemo(() => (data ? redactData(data, choice) : null), [data, choice]);

  const title =
    source.kind === "session"
      ? "Export session (JSON)"
      : source.kind === "csv"
        ? `Export ${source.events.length} event${source.events.length === 1 ? "" : "s"} (CSV)`
        : `Export event ${source.event.eventName} (JSON)`;
  const save = () => {
    if (!data) return;
    const f = exportFile(data, redacted);
    downloadText(f.name, f.text, f.mime);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-[720px] max-w-full flex-col rounded-md border border-neutral-700 bg-neutral-900 shadow-xl"
      >
        <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-2">
          <h2 className="font-semibold text-neutral-100">{title}</h2>
          <Button kind="ghost" onClick={onClose} aria-label="Close">
            ✕
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[12.5px]">
          {error && (
            <p role="alert" className="rounded border border-red-900 bg-red-950/50 px-2 py-1.5 text-red-200">
              Could not build the export: {error}
            </p>
          )}
          {!data && !error && <p className="text-neutral-500">Reading what the agent stored…</p>}
          {data && <Contents data={data} />}
          {data && (
            <section className="mt-4">
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={choice.on} onChange={(e) => setChoice({ ...choice, on: e.target.checked })} className="mt-0.5" />
                <span>
                  <span className="text-neutral-100">Redact identifiers</span>
                  <span className="block text-[11.5px] text-neutral-500">
                    Replaces the identifiers of the rules you tick with same-shaped placeholders, consistently across raw lines and parameters, in the exported copy only. Event
                    names and other values are kept as logged. This is not anonymisation: check the preview. The file records the rules applied.
                  </span>
                </span>
              </label>
              {choice.on && (
                <fieldset className="mt-2 ml-6 grid grid-cols-2 gap-x-4 gap-y-1" aria-label="Redaction rules">
                  {ALL_REDACTION_RULES.map((k) => (
                    <label key={k} className="flex items-start gap-1.5 text-[12px]" title={REDACTION_RULES[k]}>
                      <input type="checkbox" checked={choice.rules.has(k)} onChange={() => setChoice((c) => toggleRule(c, k))} className="mt-0.5" />
                      <span>
                        <span className="font-mono text-neutral-200">{k}</span>
                        <span className="block text-[11px] text-neutral-500">{REDACTION_RULES[k]}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {choice.on && activeRules(choice).length === 0 && <p className="mt-2 ml-6 text-amber-300">No rule is ticked: the file is saved unredacted.</p>}
            </section>
          )}
          {redacted && <Preview rules={redacted.rules} byRule={redacted.byRule} replacements={redacted.replacements} samples={redacted.samples} />}
        </div>
        <footer className="flex items-center justify-end gap-2 border-t border-neutral-800 px-4 py-2">
          <span className="mr-auto text-[11px] text-neutral-500">Saved to this computer only.</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={!data} onClick={save}>
            {redacted ? "Save redacted file" : "Save file"}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function Contents({ data: d }: { data: ExportData }) {
  if (d.kind === "csv") {
    const rows = d.events.reduce((n, e) => n + Math.max(1, e.parameters.length), 0);
    return (
      <div className="flex flex-col gap-2">
        <p>
          {d.events.length} event{d.events.length === 1 ? "" : "s"}
          {d.filtered ? " (the ones the list shows now)" : ""}, one row per parameter ({rows} rows). Raw values are the exact logged text; values are not escaped against spreadsheet
          formulas (import the file as text).
        </p>
        <p className="text-neutral-400">The last column, redaction_rules, lists the redaction rules applied (empty when the file is not redacted).</p>
      </div>
    );
  }
  if (d.kind === "event") {
    const data = d.data;
    return (
      <div className="flex flex-col gap-2">
        <p>
          The event as stored ({data.event.parameters.length} parameters), its {data.evidence.length} raw log line{data.evidence.length === 1 ? "" : "s"}, the parser version (
          <span className="font-mono">{data.event.capture.parserVersion}</span>) and the event model version ({data.eventModelVersion}).
        </p>
        <p className="text-neutral-400">
          {data.qa
            ? `QA: ${data.qa.results.length} result${data.qa.results.length === 1 ? "" : "s"} for this event (passes included), with the rules they were computed with (${data.qa.ruleSetRevision === null ? "defaults" : `revision ${data.qa.ruleSetRevision}`}).`
            : "QA results are not included: the rules changed while the export was read. Close and export again."}
        </p>
        <RawWarning />
      </div>
    );
  }
  const data = d.data;
  const otherApp = data.rawRecords.filter((r) => r.parse_status === "other_app").length;
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
        <dt className="text-neutral-500">Session</dt>
        <dd className="font-mono break-all">{data.session.id}</dd>
        <dt className="text-neutral-500">Events</dt>
        <dd>{data.events.length}</dd>
        <dt className="text-neutral-500">Raw log lines</dt>
        <dd>
          {data.rawRecords.length}
          {otherApp > 0 && <span className="text-amber-300"> (including {otherApp} logged for other apps)</span>}
        </dd>
        <dt className="text-neutral-500">Rejected events</dt>
        <dd>{data.rejectedEvents.length}</dd>
        <dt className="text-neutral-500">Diagnostics</dt>
        <dd>{data.diagnostics.length}</dd>
        <dt className="text-neutral-500">QA findings</dt>
        <dd>
          {data.qa
            ? `${data.qa.summary.fail} failed · ${data.qa.summary.warning} possible duplicate (heuristic) · ${data.qa.summary.not_checkable} not checkable, with the rules used (${data.qa.ruleSetRevision === null ? "defaults" : `revision ${data.qa.ruleSetRevision}`}), computed now`
            : "none in this file"}
        </dd>
        <dt className="text-neutral-500">Versions</dt>
        <dd>
          format {data.formatVersion}, event model {data.eventModelVersion}, parser {data.session.parser_version}
        </dd>
      </dl>
      <p className="text-neutral-400">The file reopens in this tool with Sessions → Import, with the same events and evidence.</p>
      <RawWarning />
    </div>
  );
}

function RawWarning() {
  return (
    <p className="rounded border border-amber-900/60 bg-amber-950/30 px-2 py-1.5 text-amber-200">
      This file contains raw device log lines exactly as captured. Do not commit it to a repository or share it unredacted.
    </p>
  );
}

function Preview({
  rules,
  byRule,
  replacements,
  samples,
}: {
  rules: readonly RedactionRule[];
  byRule: Readonly<Record<RedactionRule, number>>;
  replacements: number;
  samples: Array<{ where: string; before: string; after: string }>;
}) {
  return (
    <section className="mt-3 rounded border border-neutral-800 p-3">
      <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Redaction preview: {replacements} replacements</h3>
      <ul className="mb-3 flex flex-wrap gap-1.5">
        {ALL_REDACTION_RULES.map((k) => (
          <li key={k}>
            <Badge tone={!rules.includes(k) ? "neutral" : byRule[k] > 0 ? "info" : "neutral"} title={REDACTION_RULES[k]}>
              {k}: {rules.includes(k) ? byRule[k] : "off"}
            </Badge>
          </li>
        ))}
      </ul>
      {samples.length === 0 ? (
        <p className="text-neutral-500">Nothing in this file matched a redaction rule.</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {samples.map((s, i) => (
            <li key={i} className="font-mono text-[11px]">
              <div className="mb-0.5 font-sans text-neutral-500">{s.where}</div>
              <div className="break-all whitespace-pre-wrap text-red-300/90">− {s.before}</div>
              <div className="break-all whitespace-pre-wrap text-emerald-300/90">+ {s.after}</div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
