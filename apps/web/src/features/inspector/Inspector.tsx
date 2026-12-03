/**
 * Event Inspector (spec §6C). Reads the stored event and its raw evidence
 * lines from the agent. Every captured value renders as text; `rawValue` is
 * always on screen; types stay as stated (or "unknown").
 */
import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { EvidenceLine, JsonValue, NormalizedEvent, QaResult } from "@ga4md/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { Badge, Button } from "../../components/ui.tsx";
import { createStore } from "../../lib/store.ts";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { deviceTime } from "../live-events/format.ts";
import { JsonTree } from "./JsonTree.tsx";
import { failingItemRows, resultsForParam } from "../qa/model.ts";
import { QaParamMarks, QaSection, type EventQaState } from "../qa/QaViews.tsx";
import {
  ATTRIBUTION_NOTES,
  iosFacts,
  confidenceTone,
  eventJson,
  highlightRanges,
  itemsView,
  orderedEvidence,
  paramRows,
  rawChecks,
  ROLE_NOTES,
  roleLabel,
  segments,
  typeNote,
  type ItemsView,
  type ParamRow,
  type RawCheck,
} from "./model.ts";

type View = "table" | "compare" | "tree" | "json";
const VIEWS: Array<{ id: View; label: string; title: string }> = [
  { id: "table", label: "Parameters", title: "Parameter table: exact logged text, type, typed value" },
  { id: "compare", label: "Raw ⇄ normalized", title: "Raw log lines next to the normalized parameters" },
  { id: "tree", label: "Tree", title: "The normalized event as an expandable tree" },
  { id: "json", label: "JSON", title: "The normalized event exactly as stored" },
];
/** The chosen view sticks while moving between events. */
const viewStore = createStore<View>("table");

type Detail = { id: string } & ({ state: "error"; message: string } | { state: "ok"; event: NormalizedEvent; evidence: EvidenceLine[] });

/**
 * `qa`: the event's QA results as the list beside it computed them (Live
 * stream, Timeline). Without it (the event's own page) the agent computes them.
 */
export function Inspector({
  eventId,
  liveEvent = null,
  showOpenLink = true,
  qa,
  onSelectEvent,
}: {
  eventId: string | null;
  liveEvent?: NormalizedEvent | null;
  showOpenLink?: boolean;
  qa?: EventQaState;
  onSelectEvent?: (id: string) => void;
}) {
  const api = useApi();
  const [fetched, setFetched] = useState<Detail | null>(null);

  // Re-read when the selection changes, or when the live stream reports a newer version of the event (typed upgrade).
  useEffect(() => {
    if (!eventId) return;
    let live = true;
    api.eventDetail(eventId).then(
      (r) => live && setFetched({ id: eventId, state: "ok", event: r.event, evidence: r.evidence }),
      (e: unknown) => live && setFetched({ id: eventId, state: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [api, eventId, liveEvent]);

  // A result for another event is stale: show the live copy (no evidence yet) until this one arrives.
  const detail = fetched && fetched.id === eventId ? fetched : null;
  if (!eventId) {
    return (
      <div className="p-4 text-neutral-500">
        <p>Select an event to inspect it.</p>
        <p className="mt-2 text-[12px]">
          Use <span className="font-mono">↑</span>/<span className="font-mono">↓</span> in the list to move between events.
        </p>
      </div>
    );
  }
  if (detail?.state === "error") {
    return (
      <p role="alert" className="m-4 rounded border border-red-900 bg-red-950/50 px-2 py-1.5 text-red-200">
        Could not read this event from the agent: {detail.message}
      </p>
    );
  }
  const event = detail?.state === "ok" ? detail.event : liveEvent;
  if (!event) return <p className="p-4 text-neutral-500">Loading event…</p>;
  return <InspectorBody event={event} evidence={detail?.state === "ok" ? detail.evidence : null} showOpenLink={showOpenLink} qa={qa} onSelectEvent={onSelectEvent} />;
}

/** The event's QA results computed by the agent over its whole session (used where no list computed them). */
function useAgentQa(e: NormalizedEvent, skip: boolean): EventQaState {
  const api = useApi();
  const changed = useApp((s) => s.rulesChangedAt[e.app.packageName] ?? null);
  const [qa, setQa] = useState<{ key: string; value: EventQaState } | null>(null);
  const key = `${e.sessionId}|${e.id}|${changed ?? ""}`;
  useEffect(() => {
    if (skip) return;
    let live = true;
    api.findings(e.sessionId, e.id).then(
      (f) =>
        live &&
        setQa({
          key,
          value: {
            state: "ok",
            results: f.results,
            rules: { appIdentifier: f.appIdentifier, stored: f.ruleSetStored, revision: f.ruleSetRevision },
            note: `Computed by the agent over all ${f.eventCount} stored events of this session.`,
          },
        }),
      (err: unknown) => live && setQa({ key, value: { state: "error", message: err instanceof Error ? err.message : String(err) } }),
    );
    return () => {
      live = false;
    };
  }, [api, e.sessionId, e.id, key, skip]);
  return qa && qa.key === key ? qa.value : { state: "loading" };
}

function InspectorBody(props: { event: NormalizedEvent; evidence: EvidenceLine[] | null; showOpenLink: boolean; qa?: EventQaState; onSelectEvent?: (id: string) => void }) {
  const { event: e, evidence, showOpenLink, onSelectEvent } = props;
  const agentQa = useAgentQa(e, props.qa !== undefined);
  const qa = props.qa ?? agentQa;
  const qaResults: QaResult[] = qa.state === "ok" ? qa.results : [];
  const view = useSyncExternalStore(viewStore.subscribe, viewStore.get);
  const rows = useMemo(() => paramRows(e), [e]);
  const items = useMemo(() => itemsView(e), [e]);
  const checks = useMemo(() => (evidence ? rawChecks(e, evidence) : e.parameters.map((): RawCheck => "not_checked")), [e, evidence]);
  const [exporting, setExporting] = useState<{ kind: "event"; event: NormalizedEvent; evidence: EvidenceLine[] } | null>(null);
  const [focusParam, setFocusParam] = useState<number | null>(null);
  const closeExport = useCallback(() => setExporting(null), []);

  return (
    <div className="@container flex flex-col gap-4 p-4">
      <Header event={e} />
      <div className="flex flex-wrap items-center gap-1.5">
        <CopyButton text={() => eventJson(e)} label="Copy event JSON" title="The normalized event as stored" className="border border-neutral-700 px-2 py-0.5" />
        <Button disabled={!evidence} onClick={() => evidence && setExporting({ kind: "event", event: e, evidence })} title="Event + raw evidence lines + versions, as a file">
          Export event JSON…
        </Button>
        {showOpenLink ? (
          <a href={href.event(e.id)} className="ml-auto text-[12px] text-sky-400 hover:underline" title="Open this event on its own page">
            Open full page ↗
          </a>
        ) : (
          <a href={href.session(e.sessionId, e.id)} className="ml-auto text-[12px] text-sky-400 hover:underline">
            Show in session timeline →
          </a>
        )}
      </div>

      {e.warnings.length > 0 && (
        <section aria-label="Parse warnings">
          <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-amber-400 uppercase">Parse warnings ({e.warnings.length})</h3>
          <ul className="flex flex-col gap-1">
            {e.warnings.map((w, i) => (
              <li key={i} className="rounded border border-amber-900/60 bg-amber-950/30 px-2 py-1 text-[12px] break-words text-amber-200">
                {w}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div role="tablist" aria-label="Inspector view" className="flex flex-wrap gap-1 border-b border-neutral-800">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={view === v.id}
            title={v.title}
            onClick={() => viewStore.set(v.id)}
            className={`-mb-px border-b-2 px-2 py-1 text-[12px] ${view === v.id ? "border-sky-500 text-neutral-100" : "border-transparent text-neutral-500 hover:text-neutral-300"}`}
          >
            {v.label}
          </button>
        ))}
      </div>

      <QaSection qa={qa} event={e} onSelectEvent={onSelectEvent} />

      {view === "table" && <ParamTable rows={rows} checks={checks} event={e} qa={qaResults} />}
      {view === "compare" && <Compare event={e} rows={rows} checks={checks} evidence={evidence} focus={focusParam} onFocus={setFocusParam} />}
      {view === "tree" && <JsonTree value={e as unknown as JsonValue} rootLabel="event" initialDepth={2} />}
      {view === "json" && (
        <pre className="overflow-x-auto rounded border border-neutral-800 bg-black/30 p-2 font-mono text-[11.5px] whitespace-pre-wrap text-neutral-200">{eventJson(e)}</pre>
      )}

      {items && <Items items={items} failing={failingItemRows(qaResults, items.paramIndex)} />}
      {view !== "compare" && <Evidence event={e} evidence={evidence} />}

      <p className="rounded border border-neutral-800 px-2 py-1.5 text-[11px] text-neutral-500">
        This is the local device log. It shows the SDK logged the event; it does not prove GA4 received or accepted it.
      </p>
      {exporting && <ExportDialog source={exporting} onClose={closeExport} />}
    </div>
  );
}

function Header({ event: e }: { event: NormalizedEvent }) {
  return (
    <div>
      <div className="flex items-start gap-2">
        <h2 className="font-mono text-base break-all text-neutral-100">{e.eventName}</h2>
        {e.eventShortName && <span className="mt-0.5 font-mono text-[12px] text-neutral-500">({e.eventShortName})</span>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]">
        <span className="font-mono text-neutral-400">{deviceTime(e)}</span>
        <Badge tone={confidenceTone(e.capture.confidence)} title="Parse confidence">
          confidence {e.capture.confidence}
        </Badge>
        <Badge tone={e.capture.attribution === "unknown" || e.capture.attribution === "ambiguous" ? "warn" : "neutral"} title={ATTRIBUTION_NOTES[e.capture.attribution]}>
          attribution {e.capture.attribution}
        </Badge>
        <Badge title="Which kind of log record this event was read from">{e.capture.recordKind}</Badge>
        {e.origin && <Badge title="origin= in the log line">origin {e.origin}</Badge>}
        {e.capture.typedFromRawRecordIds && <Badge tone="info">typed from upload</Badge>}
      </div>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
        <dt className="text-neutral-500">Device time</dt>
        <dd className="font-mono break-all" title="Exactly as logged">
          {e.timestamps.deviceText}
        </dd>
        <dt className="text-neutral-500">Received</dt>
        <dd className="font-mono">{e.timestamps.received}</dd>
        <dt className="text-neutral-500">Platform</dt>
        <dd>{e.platform}</dd>
        <dt className="text-neutral-500">Device</dt>
        <dd>
          {e.device.model ?? "unknown model"} · {e.device.osVersion ?? "unknown OS"} · <span className="font-mono">{e.device.id}</span>
        </dd>
        <dt className="text-neutral-500">App</dt>
        <dd className="font-mono break-all">
          {e.app.packageName} {e.app.versionName ?? "(version unknown)"}
          {e.app.versionCode ? ` (${e.app.versionCode})` : ""}
        </dd>
        {e.app.gmpAppId && (
          <>
            <dt className="text-neutral-500">gmp_app_id</dt>
            <dd className="font-mono break-all">{e.app.gmpAppId}</dd>
          </>
        )}
        <dt className="text-neutral-500">Parser</dt>
        <dd className="font-mono">{e.capture.parserVersion}</dd>
        <dt className="text-neutral-500">Event id</dt>
        <dd className="font-mono break-all">{e.id}</dd>
      </dl>
      <IosSection event={e} />
    </div>
  );
}

function IosSection({ event: e }: { event: NormalizedEvent }) {
  const facts = iosFacts(e);
  if (facts.length === 0) return null;
  const logged = e.capture.ios?.sdkLoggedParameters;
  return (
    <section aria-label="iOS record" className="mt-3 rounded border border-neutral-800 px-2 py-1.5">
      <div className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">iOS record</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
        {facts.map((f) => (
          <Fragment key={f.label}>
            <dt className="text-neutral-500">{f.label}</dt>
            <dd className={`break-all ${f.tone === "warn" ? "text-amber-300" : f.tone === "info" ? "text-sky-300" : ""}`} title={f.note}>
              {f.value}
              {f.note && <span className="block text-[11px] break-words text-neutral-500">{f.note}</span>}
            </dd>
          </Fragment>
        ))}
      </dl>
      {logged && logged.length > 0 && (
        <details className="mt-1 text-[12px]">
          <summary className="cursor-pointer text-neutral-400">SDK “Event logged” parameters (I-ACS023072): {logged.length}</summary>
          <ul className="mt-1 font-mono text-[11px]">
            {logged.map((p, i) => (
              <li key={`${p.name}-${i}`} className="break-all">
                {p.name}
                {p.shortName ? ` (${p.shortName})` : ""} = {p.rawValue}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const CHECK_BADGE: Record<RawCheck, { text: string; tone: "ok" | "warn" | "neutral"; title: string }> = {
  found: { text: "in log ✓", tone: "ok", title: "The parameter appears verbatim in the logged record (Android: name=value; iOS: name = value;)" },
  not_found: { text: "not found", tone: "warn", title: "The parameter was not found verbatim in the logged record" },
  not_checked: { text: "", tone: "neutral", title: "" },
};

function ParamTable({ rows, checks, event, qa }: { rows: ParamRow[]; checks: RawCheck[]; event: NormalizedEvent; qa: readonly QaResult[] }) {
  if (rows.length === 0) return <p className="text-neutral-500">No parameters were logged.</p>;
  return (
    <section aria-label="Parameters">
      <table className="w-full table-fixed text-[12px]">
        <colgroup>
          <col className="w-[34%]" />
          <col />
          <col className="w-[86px]" />
        </colgroup>
        <thead>
          <tr className="border-b border-neutral-800 text-left text-[10.5px] tracking-wider text-neutral-500 uppercase">
            <th className="py-1 font-semibold">Name</th>
            <th className="py-1 font-semibold">Value (exact logged text)</th>
            <th className="py-1 text-right font-semibold">Type</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.index} className="group border-b border-neutral-900 align-top">
              <td className="py-1 pr-2 font-mono break-all text-neutral-300">
                {p.name}
                {p.shortName && <span className="block text-[10px] text-neutral-600">{p.shortName}</span>}
                {p.duplicateName && (
                  <span className="block">
                    <Badge tone="warn" title="This name appears more than once in the event">
                      duplicate name
                    </Badge>
                  </span>
                )}
              </td>
              <td className="py-1 pr-2">
                <div className="flex items-start gap-1">
                  <span className="flex-1 font-mono break-all whitespace-pre-wrap text-neutral-100">{p.rawValue === "" ? <span className="text-neutral-600">(empty)</span> : p.rawValue}</span>
                  <CopyButton text={() => p.rawValue} title="Copy the exact logged value" className="opacity-0 group-hover:opacity-100 focus:opacity-100" />
                </div>
                {p.typedValueJson !== null && (p.differsFromRaw || p.nested) && (
                  <div className="mt-0.5 font-mono text-[11px] break-all text-sky-300/80" title="Typed value from a typed source (JSON)">
                    typed: {p.nested ? `${p.type} (see Tree)` : p.typedValueJson}
                  </div>
                )}
                {checks[p.index] !== "not_checked" && (
                  <span className="mt-0.5 inline-block">
                    <Badge tone={CHECK_BADGE[checks[p.index]].tone} title={CHECK_BADGE[checks[p.index]].title}>
                      {CHECK_BADGE[checks[p.index]].text}
                    </Badge>
                  </span>
                )}
                <QaParamMarks results={resultsForParam(qa, p.index)} />
              </td>
              <td className="py-1 text-right">
                <Badge tone={p.type === "unknown" ? "neutral" : "info"} title={typeNote(p)}>
                  {p.type}
                </Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-neutral-600">
        Values are the exact logged text, never converted. {event.platform === "android" ? "On Android they are listed in Bundle order, not the order the app set them." : ""}
      </p>
    </section>
  );
}

function Compare(props: { event: NormalizedEvent; rows: ParamRow[]; checks: RawCheck[]; evidence: EvidenceLine[] | null; focus: number | null; onFocus: (i: number | null) => void }) {
  const { event: e, rows, checks, evidence, focus, onFocus } = props;
  return (
    <section aria-label="Raw and normalized side by side" className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
      <div className="min-w-0">
        <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Raw log lines</h3>
        {!evidence ? (
          <p className="text-neutral-500">Loading raw lines…</p>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {orderedEvidence(evidence).map((l) => (
              <li key={`${l.rawRecordId}-${l.role}`} className="rounded border border-neutral-800 bg-black/30 p-1.5">
                <div className="mb-0.5 flex items-center gap-1.5 text-[10.5px] text-neutral-500">
                  <Badge tone={l.role === "event" ? "info" : "neutral"} title={ROLE_NOTES[l.role] ?? "Role recorded by the agent"}>
                    {roleLabel(l.role)}
                  </Badge>
                  <span className="font-mono">#{l.rawRecordId}</span>
                </div>
                <p className="font-mono text-[11.5px] break-all whitespace-pre-wrap text-neutral-300">
                  {l.role === "event"
                    ? segments(l.rawText, highlightRanges(l.rawText, e)).map((s, i) =>
                        s.paramIndex === null ? (
                          <span key={i}>{s.text}</span>
                        ) : (
                          <mark
                            key={i}
                            onMouseEnter={() => onFocus(s.paramIndex)}
                            onMouseLeave={() => onFocus(null)}
                            className={`rounded-sm text-neutral-100 ${focus === s.paramIndex ? "bg-sky-700/70" : "bg-sky-900/40"}`}
                          >
                            {s.text}
                          </mark>
                        ),
                      )
                    : l.rawText}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="min-w-0">
        <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Normalized parameters</h3>
        {rows.length === 0 ? (
          <p className="text-neutral-500">No parameters were logged.</p>
        ) : (
          <table className="w-full table-fixed text-[12px]">
            <tbody>
              {rows.map((p) => (
                <tr
                  key={p.index}
                  onMouseEnter={() => onFocus(p.index)}
                  onMouseLeave={() => onFocus(null)}
                  className={`border-b border-neutral-900 align-top ${focus === p.index ? "bg-sky-950/60" : ""}`}
                >
                  <td className="w-[40%] py-1 pr-2 font-mono break-all text-neutral-300">{p.name}</td>
                  <td className="py-1 pr-2 font-mono break-all whitespace-pre-wrap text-neutral-100">{p.rawValue}</td>
                  <td className="w-[70px] py-1 text-right">
                    {checks[p.index] === "not_checked" ? (
                      <Badge>{p.type}</Badge>
                    ) : (
                      <Badge tone={CHECK_BADGE[checks[p.index]].tone} title={CHECK_BADGE[checks[p.index]].title}>
                        {CHECK_BADGE[checks[p.index]].text}
                      </Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {e.capture.recordKind === "upload_batch" && (
          <p className="mt-2 text-[11px] text-neutral-500">Upload-batch events print parameters in another layout, so they are not matched against the raw text.</p>
        )}
      </div>
    </section>
  );
}

function Items({ items, failing }: { items: ItemsView; failing: ReadonlySet<number> }) {
  return (
    <section aria-label="Ecommerce items">
      <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">items ({items.rows.length})</h3>
      <div className="overflow-x-auto">
        <table className="text-[12px]">
          <thead>
            <tr className="border-b border-neutral-800 text-left text-[10.5px] text-neutral-500">
              <th className="py-1 pr-3 font-semibold">#</th>
              {items.columns.map((c) => (
                <th key={c} className="py-1 pr-3 font-mono font-semibold">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.rows.map((r, i) => (
              <tr key={i} className={`border-b border-neutral-900 align-top ${failing.has(i) ? "bg-red-950/30" : ""}`}>
                <td className="py-1 pr-3 text-neutral-500" title={failing.has(i) ? "A QA rule failed on this item (see QA checks)" : undefined}>
                  {failing.has(i) ? "✕ " : ""}
                  {i}
                </td>
                {r.map((c, j) => (
                  <td key={j} className="py-1 pr-3 font-mono break-all whitespace-pre-wrap">
                    {c === null ? <span className="text-neutral-700">—</span> : <span title={c.kind}>{c.text}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[11px] text-neutral-600">From the typed `items` value. Nested values are shown as JSON; open the Tree view for the full structure.</p>
    </section>
  );
}

function Evidence({ event: e, evidence }: { event: NormalizedEvent; evidence: EvidenceLine[] | null }) {
  return (
    <section aria-label="Raw source log lines">
      <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
        Raw source log lines {evidence ? `(${evidence.length})` : ""}
      </h3>
      {!evidence ? (
        <p className="text-neutral-500">Loading raw lines…</p>
      ) : evidence.length === 0 ? (
        <p className="text-amber-300">The agent has no raw lines linked to this event.</p>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {orderedEvidence(evidence).map((l) => (
            <li key={`${l.rawRecordId}-${l.role}`} className="group rounded border border-neutral-800 bg-black/30 p-1.5">
              <div className="mb-0.5 flex items-center gap-1.5 text-[10.5px] text-neutral-500">
                <Badge tone={l.role === "event" ? "info" : "neutral"} title={ROLE_NOTES[l.role] ?? "Role recorded by the agent"}>
                  {roleLabel(l.role)}
                </Badge>
                <span className="font-mono">#{l.rawRecordId}</span>
                <span title="Line status in the agent">{l.parseStatus}</span>
                <span className="ml-auto font-mono" title="When the agent received the line">
                  {l.receivedAt}
                </span>
                <CopyButton text={() => l.rawText} title="Copy the raw line" className="opacity-0 group-hover:opacity-100 focus:opacity-100" />
              </div>
              <p className="font-mono text-[11.5px] break-all whitespace-pre-wrap text-neutral-300">{l.rawText}</p>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-1 text-[11px] text-neutral-600">
        Raw record ids: <span className="font-mono">{e.capture.rawRecordIds.join(", ")}</span>
        {e.capture.typedFromRawRecordIds ? (
          <>
            {" "}· typed from <span className="font-mono">{e.capture.typedFromRawRecordIds.join(", ")}</span>
          </>
        ) : null}
      </p>
    </section>
  );
}
