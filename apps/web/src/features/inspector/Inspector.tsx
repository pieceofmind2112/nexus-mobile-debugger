/**
 * Event Inspector (spec §6C). Reads the stored event and its raw evidence
 * lines from the agent. Every captured value renders as text; `rawValue` is
 * always on screen; types stay as stated (or "unknown").
 */
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { EvidenceLine, JsonValue, NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { Icon, type IconName } from "../../components/icons.tsx";
import { Badge, Button, Kbd, Segmented, SectionLabel, SourceBadge } from "../../components/ui.tsx";
import { createStore } from "../../lib/store.ts";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { deviceTime } from "../live-events/format.ts";
import { JsonTree } from "./JsonTree.tsx";
import { checkLabel, failingItemRows, resultsForParam, targetText } from "../qa/model.ts";
import { QaSection, QaStatusBadge, type EventQaState } from "../qa/QaViews.tsx";
import { EventIcon } from "../live/EventIcon.tsx";
import { worstFinding } from "../live/model.ts";
import { annotateEventJson, missingParameters, tokenizeJsonLine, type TokenKind } from "./codeview.ts";
import { tableLayout } from "./table-layout.ts";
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
  searchMarks,
  roleLabel,
  segments,
  typeNote,
  type ItemsView,
  type ParamRow,
  type RawCheck,
} from "./model.ts";
import { BookmarkButton } from "../saved/SavedViews.tsx";

/** Normalized side of the Payload tab. */
type View = "json" | "table" | "tree";
const VIEWS: Array<{ value: View; label: string; title: string; icon: IconName }> = [
  { value: "json", label: "JSON", title: "The normalized event exactly as stored (what Copy JSON copies)", icon: "braces" },
  { value: "table", label: "Table", title: "Parameter, exact logged value, stored type, QA finding", icon: "table" },
  { value: "tree", label: "Tree", title: "The normalized event as an expandable tree", icon: "list" },
];
type Tab = "payload" | "metadata";
/** The chosen view and tab stick while moving between events. */
const viewStore = createStore<View>("json");
const tabStore = createStore<Tab>("payload");

type Detail = { id: string } & ({ state: "error"; message: string } | { state: "ok"; event: NormalizedEvent; evidence: EvidenceLine[] });

/**
 * `qa`: the event's QA results as the list beside it computed them (Live
 * stream, Timeline). Without it (the event's own page) the agent computes them.
 *
 * `searchQuery` (Milestone 10): the list's search. Parameters it matches are
 * marked in the Table and JSON views, with a note naming them.
 */
export function Inspector({
  eventId,
  liveEvent = null,
  showOpenLink = true,
  qa,
  onSelectEvent,
  searchQuery = "",
}: {
  eventId: string | null;
  liveEvent?: NormalizedEvent | null;
  showOpenLink?: boolean;
  qa?: EventQaState;
  onSelectEvent?: (id: string) => void;
  searchQuery?: string;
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
      <div className="grid min-h-[210px] place-content-center justify-items-center gap-2 p-5 text-center text-[14px] text-muted">
        <Icon name="braces" size={25} className="text-accent-ink" />
        <b className="text-[15px] text-ink">Select an event to inspect it</b>
        <p className="text-[12px]">
          Use <Kbd>↑</Kbd> <Kbd>↓</Kbd> in the stream to move between events.
        </p>
      </div>
    );
  }
  if (detail?.state === "error") {
    return (
      <p role="alert" className="m-4 rounded-lg border border-error-line bg-error-soft px-2 py-1.5 text-error">
        Could not read this event from the agent: {detail.message}
      </p>
    );
  }
  const event = detail?.state === "ok" ? detail.event : liveEvent;
  if (!event) return <p className="p-4 text-muted">Loading event…</p>;
  return <InspectorBody event={event} evidence={detail?.state === "ok" ? detail.evidence : null} showOpenLink={showOpenLink} qa={qa} onSelectEvent={onSelectEvent} searchQuery={searchQuery} />;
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

function InspectorBody(props: { event: NormalizedEvent; evidence: EvidenceLine[] | null; showOpenLink: boolean; qa?: EventQaState; onSelectEvent?: (id: string) => void; searchQuery: string }) {
  const { event: e, evidence, showOpenLink, onSelectEvent, searchQuery } = props;
  const agentQa = useAgentQa(e, props.qa !== undefined);
  const qa = props.qa ?? agentQa;
  const qaResults: QaResult[] = qa.state === "ok" ? qa.results : [];
  const view = useSyncExternalStore(viewStore.subscribe, viewStore.get);
  const tab = useSyncExternalStore(tabStore.subscribe, tabStore.get);
  const rows = useMemo(() => paramRows(e), [e]);
  const items = useMemo(() => itemsView(e), [e]);
  const checks = useMemo(() => (evidence ? rawChecks(e, evidence) : e.parameters.map((): RawCheck => "not_checked")), [e, evidence]);
  const [exporting, setExporting] = useState<{ kind: "event"; event: NormalizedEvent; evidence: EvidenceLine[] } | null>(null);
  const [focusParam, setFocusParam] = useState<number | null>(null);
  const marks = useMemo(() => searchMarks(e, searchQuery), [e, searchQuery]);
  const hits = marks.params;
  const closeExport = useCallback(() => setExporting(null), []);
  const tabId = useId();

  return (
    <div className="@container flex min-w-0 flex-col">
      <Header event={e} qa={qa} showOpenLink={showOpenLink} />
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3">
        <CopyButton text={() => eventJson(e)} label="Copy JSON" title="The normalized event as stored" className="border border-line-strong px-2 py-1 text-[12px] font-semibold text-ink" />
        <Button disabled={!evidence} icon="download" onClick={() => evidence && setExporting({ kind: "event", event: e, evidence })} title="Event + raw evidence lines + versions, as a file">
          Export event JSON…
        </Button>
      </div>

      <SearchHits names={marks.names} shown={tab === "payload" && view !== "tree"} />
      <div role="tablist" aria-label="Inspector" className="flex gap-5 border-b border-line px-4">
        {(
          [
            { id: "payload", label: "Payload", icon: "braces" },
            { id: "metadata", label: "Metadata", icon: "info" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            id={`${tabId}-${t.id}`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls={`${tabId}-${t.id}-panel`}
            onClick={() => tabStore.set(t.id)}
            className={`relative flex items-center gap-1.5 py-2.5 text-[13px] font-semibold ${tab === t.id ? "text-accent-ink" : "text-muted hover:text-ink"}`}
          >
            <Icon name={t.icon} size={14} />
            {t.label}
            {tab === t.id && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" aria-hidden />}
          </button>
        ))}
      </div>

      <div id={`${tabId}-${tab}-panel`} role="tabpanel" aria-labelledby={`${tabId}-${tab}`} className="flex flex-col gap-4 p-4">
        {e.warnings.length > 0 && (
          <section aria-label="Parse warnings" className="rounded-md border border-warn-line bg-warn-soft px-3 py-2">
            <h3 className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-warn">
              <Icon name="warning" size={14} /> Parse warnings ({e.warnings.length})
            </h3>
            <ul className="flex flex-col gap-0.5">
              {e.warnings.map((w, i) => (
                <li key={i} className="text-[12px] break-words text-ink">
                  {w}
                </li>
              ))}
            </ul>
          </section>
        )}
        {tab === "payload" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionLabel>Raw ⇄ normalized</SectionLabel>
              <Segmented label="Normalized view" value={view} options={VIEWS} onChange={(v) => viewStore.set(v)} />
            </div>
            {/* Milestone 11: the Table view goes side by side only when each side gets a four-column table (table-layout.ts). */}
            <div className={`grid grid-cols-1 gap-3 ${view === "table" ? "@[68rem]:grid-cols-2" : "@[34rem]:grid-cols-2"}`}>
              <RawSide event={e} evidence={evidence} focus={focusParam} onFocus={setFocusParam} />
              <div className="min-w-0">
                <SectionLabel className="mb-1.5">Normalized (stored event)</SectionLabel>
                {view === "json" && <CodeView event={e} qa={qaResults} focus={focusParam} onFocus={setFocusParam} hits={hits} />}
                {view === "table" && <ParamTable rows={rows} checks={checks} event={e} qa={qaResults} focus={focusParam} onFocus={setFocusParam} hits={hits} />}
                {view === "tree" && (
                  <div className="rounded-lg border border-line p-2">
                    <JsonTree value={e as unknown as JsonValue} rootLabel="event" initialDepth={2} />
                  </div>
                )}
              </div>
            </div>
            {items && <Items items={items} failing={failingItemRows(qaResults, items.paramIndex)} />}
            <QaSection qa={qa} event={e} onSelectEvent={onSelectEvent} />
          </>
        ) : (
          <>
            <Metadata event={e} />
            <IosSection event={e} />
            <Evidence event={e} evidence={evidence} />
          </>
        )}
        <p className="rounded-md border border-line px-2.5 py-1.5 text-[11px] text-muted">
          This is the local device log. It shows the SDK logged the event; it does not prove GA4 received or accepted it.
        </p>
      </div>
      {exporting && <ExportDialog source={exporting} onClose={closeExport} />}
    </div>
  );
}

function Header({ event: e, qa, showOpenLink }: { event: NormalizedEvent; qa: EventQaState; showOpenLink: boolean }) {
  const worst = qa.state === "ok" ? worstFinding(qa.results) : null;
  const n = qa.state === "ok" ? qa.results.filter((r) => r.status === "fail" || r.status === "warning").length : 0;
  return (
    <div className="px-4 pt-4 pb-3">
      <div className="mb-2 flex items-center gap-2.5">
        <EventIcon name={e.eventName} size="lg" />
        <h2 className="min-w-0 font-mono text-[clamp(17px,1.4vw,22px)] leading-[1.3] font-semibold tracking-[-0.8px] break-all text-ink">{e.eventName}</h2>
        {e.eventShortName && <span className="font-mono text-[12px] text-muted">({e.eventShortName})</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 font-mono text-[12px] text-sub">
        <SourceBadge />
        <span className="h-3 w-px bg-line" aria-hidden />
        {qa.state !== "ok" ? (
          <span className="font-sans text-muted">{qa.state === "loading" ? "Checking QA rules…" : "QA rules not checked"}</span>
        ) : worst === "fail" ? (
          <span className="inline-flex items-center gap-1 font-sans font-medium text-error">
            <Icon name="error" size={13} /> {n} QA finding{n === 1 ? "" : "s"} · rule failure
          </span>
        ) : worst === "warning" ? (
          <span className="inline-flex items-center gap-1 font-sans font-medium text-warn">
            <Icon name="warning" size={13} /> {n} QA finding{n === 1 ? "" : "s"} · possible duplicate
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 font-sans font-medium text-ok">
            <Icon name="check" size={13} /> No QA findings
          </span>
        )}
        <span className="h-3 w-px bg-line" aria-hidden />
        <span title="Device clock, as logged">{deviceTime(e)}</span>
        <span className="ml-auto">
          <BookmarkButton eventId={e.id} />
        </span>
        {showOpenLink ? (
          <a href={href.event(e.id)} className=" inline-flex items-center gap-1 font-sans text-[12px] font-medium text-accent-ink hover:underline" title="Open this event on its own page">
            Event page <Icon name="external" size={13} />
          </a>
        ) : (
          <a href={href.session(e.sessionId, e.id)} className="font-sans text-[12px] font-medium text-accent-ink hover:underline">
            Show in session timeline →
          </a>
        )}
      </div>
    </div>
  );
}

/** Session, device, timing, attribution, source and parser facts. */
function Metadata({ event: e }: { event: NormalizedEvent }) {
  const recv = Date.parse(e.timestamps.received);
  const offsetMs = e.timestamps.deviceEpochMs !== null && Number.isFinite(recv) ? recv - e.timestamps.deviceEpochMs : null;
  const groups: Array<{ title: string; rows: Array<[string, ReactNode, string?]> }> = [
    {
      title: "Session",
      rows: [
        ["Session", <a key="s" href={href.session(e.sessionId, e.id)} className="text-accent-ink hover:underline">{e.sessionId}</a>],
        ["Event id", e.id],
      ],
    },
    {
      title: "Device and app",
      rows: [
        ["Platform", e.platform === "ios" ? "iOS" : "Android"],
        ["Device", `${e.device.model ?? "unknown model"} · ${e.device.osVersion ?? "unknown OS"}`],
        ["Device id", e.device.id],
        ["App", e.app.packageName],
        ["versionName", e.app.versionName ?? "—"],
        ["versionCode", e.app.versionCode ?? "—"],
        ...(e.app.gmpAppId ? [["gmp_app_id", e.app.gmpAppId] as [string, ReactNode]] : []),
      ],
    },
    {
      title: "Timing",
      rows: [
        ["Device clock (as logged)", e.timestamps.deviceText, "Exactly as logged"],
        ["Device time", e.timestamps.device ?? "—", e.timestamps.deviceTimeInferred ? "Year or zone inferred (see the iOS record)" : undefined],
        ["Host clock (received)", e.timestamps.received, "When the agent received the line"],
        ["Offset (host − device)", offsetMs === null ? "—" : `${offsetMs >= 0 ? "+" : ""}${(offsetMs / 1000).toFixed(3)} s`, "Includes logging and transfer delay, not only clock skew"],
      ],
    },
    {
      title: "Attribution and source",
      rows: [
        ["Attribution", e.capture.attribution, ATTRIBUTION_NOTES[e.capture.attribution]],
        ["Confidence", <Badge key="c" tone={confidenceTone(e.capture.confidence)} title="Parse confidence">{e.capture.confidence}</Badge>],
        ["Source", "GA4 (Firebase Analytics SDK log)"],
        ["Record kind", e.capture.recordKind, "Which kind of log record this event was read from"],
        ...(e.origin ? [["origin", e.origin, "origin= in the log line"] as [string, ReactNode, string]] : []),
        ["Types", e.capture.typedFromRawRecordIds ? "from an upload batch dump" : "as logged (unknown when the log states none)"],
      ],
    },
    {
      title: "Parser diagnostics",
      rows: [
        ["Parser", e.capture.parserVersion],
        ["Parse warnings", e.warnings.length === 0 ? "none" : String(e.warnings.length)],
        ["Raw record ids", e.capture.rawRecordIds.join(", ")],
        ...(e.capture.typedFromRawRecordIds ? [["Typed from", e.capture.typedFromRawRecordIds.join(", ")] as [string, ReactNode]] : []),
      ],
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <SectionLabel className="mb-1">{g.title}</SectionLabel>
          <dl className="m-0">
            {g.rows.map(([k, v, title]) => (
              <div key={k} className="flex items-baseline justify-between gap-3 border-b border-line py-2">
                <dt className="flex-none text-[12.5px] text-sub">{k}</dt>
                <dd className="m-0 min-w-0 text-right font-mono text-[12.5px] break-all text-ink" title={title}>
                  {v}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

function RawSide({ event: e, evidence, focus, onFocus }: { event: NormalizedEvent; evidence: EvidenceLine[] | null; focus: number | null; onFocus: (i: number | null) => void }) {
  return (
    <div className="min-w-0">
        <SectionLabel className="mb-1.5">Raw log lines</SectionLabel>
        {!evidence ? (
          <p className="text-muted">Loading raw lines…</p>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {orderedEvidence(evidence).map((l) => (
              <li key={`${l.rawRecordId}-${l.role}`} className="rounded-lg border border-line bg-soft p-1.5">
                <div className="mb-0.5 flex items-center gap-1.5 text-[10.5px] text-muted">
                  <Badge tone={l.role === "event" ? "info" : "neutral"} title={ROLE_NOTES[l.role] ?? "Role recorded by the agent"}>
                    {roleLabel(l.role)}
                  </Badge>
                  <span className="font-mono">#{l.rawRecordId}</span>
                </div>
                <p className="font-mono text-[11.5px] break-all whitespace-pre-wrap text-ink">
                  {l.role === "event"
                    ? segments(l.rawText, highlightRanges(l.rawText, e)).map((s, i) =>
                        s.paramIndex === null ? (
                          <span key={i}>{s.text}</span>
                        ) : (
                          <mark
                            key={i}
                            onMouseEnter={() => onFocus(s.paramIndex)}
                            onMouseLeave={() => onFocus(null)}
                            className={`rounded-sm ${focus === s.paramIndex ? "bg-accent text-on-accent" : "bg-accent-soft text-ink"}`}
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
  );
}

/**
 * Milestone 10: names the parameters the list's search matched. They are marked
 * in the Table and JSON views; from Tree or Metadata one click shows the Table.
 */
function SearchHits({ names, shown }: { names: readonly string[]; shown: boolean }) {
  if (names.length === 0) return null;
  return (
    <p role="status" className="mx-4 mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-line bg-accent-soft px-2.5 py-1.5 text-[12px] text-ink">
      <Icon name="search" size={13} className="text-accent-ink" />
      <span>
        {names.length === 1 ? "1 parameter matches" : `${names.length} parameters match`} the search: <span className="font-mono break-all">{names.join(", ")}</span>
      </span>
      {!shown && (
        <button
          type="button"
          className="font-semibold text-accent-ink underline underline-offset-2"
          onClick={() => {
            tabStore.set("payload");
            viewStore.set("table");
          }}
        >
          Show in Table
        </button>
      )}
    </p>
  );
}

const TOKEN_CLASS: Record<TokenKind, string> = { key: "text-code-key", str: "text-code-str", num: "text-code-num", lit: "text-code-lit", punct: "" };

/**
 * The stored event JSON with line numbers, in a dark code box (both themes).
 * Markers come only from QA findings that name a parameter; required failures
 * for a parameter the event lacks show as dashed rows that are not part of the JSON.
 */
function CodeView({ event: e, qa, focus, onFocus, hits }: { event: NormalizedEvent; qa: readonly QaResult[]; focus: number | null; onFocus: (i: number | null) => void; hits: ReadonlySet<number> }) {
  const json = useMemo(() => eventJson(e), [e]);
  const a = useMemo(() => annotateEventJson(json, qa), [json, qa]);
  const missingRows = a.missing.map((m) => (
    <div key={m.id} className="flex min-w-max border-y border-dashed border-[#bb6979] bg-[#f96b7d14]">
      <span className="w-9 flex-none pr-3 text-right text-code-dim select-none" aria-hidden>
        ·
      </span>
      <span className="pr-3 whitespace-pre text-code-error">
        {"      "}missing: {m.target.kind === "parameter" ? m.target.name : targetText(m)}
        <span className="pl-4 font-sans text-[11px]">{m.message}</span>
      </span>
    </div>
  ));
  return (
    <div data-theme="dark" className="overflow-hidden rounded-lg border border-[#19243b] bg-code-bg text-code-ink">
      <div className="flex min-h-[34px] items-center justify-between gap-2 border-b border-code-line bg-code-top px-3 py-1">
        <span className="flex items-center gap-1.5 font-mono text-[12px] text-code-ink">
          <Icon name="file" size={13} className="text-code-dim" /> event.json
        </span>
        <CopyButton text={() => json} label="Copy" title="Copy the event JSON (same as Copy JSON)" className="text-code-ink hover:bg-[#34415a] hover:text-white" />
      </div>
      <div className="nx-code-scroll max-h-[clamp(240px,40vh,460px)] overflow-auto py-2.5 font-mono text-[12px] leading-[1.8]" role="region" aria-label="Event JSON" tabIndex={0}>
        {a.lines.map((l) => {
          const f = l.findings;
          const sev = f.length === 0 ? null : f[0].status === "fail" ? "fail" : "warning";
          const hit = l.paramIndex !== null && hits.has(l.paramIndex);
          return (
            <div key={l.no} data-search-match={hit || undefined}>
              <div
                onMouseEnter={l.paramIndex !== null ? () => onFocus(l.paramIndex) : undefined}
                onMouseLeave={l.paramIndex !== null ? () => onFocus(null) : undefined}
                className={`flex min-w-max border-l-2 ${sev === "fail" ? "border-[#ef7c8b] bg-[#f96b7d19]" : sev === "warning" ? "border-[#e2ae58] bg-[#ffba4917]" : hit ? "border-[#3de6c3] bg-[#3de6c31f]" : l.paramIndex !== null && focus === l.paramIndex ? "border-transparent bg-[#3de6c314]" : "border-transparent"}`}
              >
                <span className="w-9 flex-none pr-3 text-right text-code-dim select-none" aria-hidden>
                  {l.no}
                </span>
                <span className="pr-3 whitespace-pre">
                  {tokenizeJsonLine(l.text).map((t, i) => (
                    <span key={i} className={TOKEN_CLASS[t.kind]}>
                      {t.text}
                    </span>
                  ))}
                </span>
              </div>
              {f.map((r) => (
                <div key={r.id} className={`flex items-start gap-1.5 py-0.5 pr-3 pl-[54px] font-sans text-[11.5px] leading-[1.4] ${r.status === "fail" ? "text-code-error" : "text-code-warn"}`}>
                  <Icon name={r.status === "fail" ? "error" : "warning"} size={12} className="mt-0.5" />
                  <span>
                    <span className="sr-only">{r.status === "fail" ? "Rule failure: " : "Possible duplicate: "}</span>
                    {checkLabel(r)} · {r.message}
                  </span>
                </div>
              ))}
              {a.missingAfter === l.no && missingRows}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function IosSection({ event: e }: { event: NormalizedEvent }) {
  const facts = iosFacts(e);
  if (facts.length === 0) return null;
  const logged = e.capture.ios?.sdkLoggedParameters;
  return (
    <section aria-label="iOS record" className="mt-3 rounded-lg border border-line px-2 py-1.5">
      <div className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">iOS record</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
        {facts.map((f) => (
          <Fragment key={f.label}>
            <dt className="text-muted">{f.label}</dt>
            <dd className={`break-all ${f.tone === "warn" ? "text-warn" : f.tone === "info" ? "text-accent-ink" : ""}`} title={f.note}>
              {f.value}
              {f.note && <span className="block text-[11px] break-words text-muted">{f.note}</span>}
            </dd>
          </Fragment>
        ))}
      </dl>
      {logged && logged.length > 0 && (
        <details className="mt-1 text-[12px]">
          <summary className="cursor-pointer text-sub">SDK “Event logged” parameters (I-ACS023072): {logged.length}</summary>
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

/** Content width of an element (inside its border), kept current with a ResizeObserver (0 before the first layout). */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function ParamTable(props: { rows: ParamRow[]; checks: RawCheck[]; event: NormalizedEvent; qa: readonly QaResult[]; focus: number | null; onFocus: (i: number | null) => void; hits: ReadonlySet<number> }) {
  const { rows, checks, event, qa, focus, onFocus, hits } = props;
  const missing = useMemo(() => missingParameters(qa), [qa]);
  const [box, width] = useWidth<HTMLDivElement>();
  // Milestone 11: columns follow the table's own width so Raw value keeps ≥ 16 characters (table-layout.ts).
  const layout = tableLayout(width);
  const typeCol = layout.typePx !== null;
  const qaCol = layout.qaPct !== null;
  if (rows.length === 0 && missing.length === 0) return <p className="text-muted">No parameters were logged.</p>;
  const headers = [typeCol ? "Parameter" : "Parameter · type", qaCol ? "Raw value" : "Raw value · QA finding", ...(typeCol ? ["Stored type"] : []), ...(qaCol ? ["QA finding"] : [])];
  return (
    <section aria-label="Parameters" data-table-tier={layout.tier}>
      <div ref={box} className="nx-scroll max-h-[466px] overflow-auto rounded-lg border border-line">
        <table className="w-full table-fixed border-collapse text-left font-mono text-[12px] leading-[1.5]">
          <colgroup>
            <col style={{ width: `${layout.paramPct}%` }} />
            <col />
            {typeCol && <col style={{ width: layout.typePx! }} />}
            {qaCol && <col style={{ width: `${layout.qaPct}%` }} />}
          </colgroup>
          <thead>
            <tr>
              {headers.map((h) => (
                <th key={h} className="sticky top-0 z-[1] bg-soft px-2.5 py-2 font-sans text-[11px] font-semibold text-sub">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const findings = resultsForParam(qa, p.index).filter((r) => r.status === "fail" || r.status === "warning");
              const sev = findings.some((r) => r.status === "fail") ? "fail" : findings.length ? "warning" : null;
              const hit = hits.has(p.index);
              return (
                <tr
                  key={p.index}
                  data-search-match={hit || undefined}
                  onMouseEnter={() => onFocus(p.index)}
                  onMouseLeave={() => onFocus(null)}
                  className={`group border-t border-line align-top ${sev === "fail" ? "bg-error-soft" : sev === "warning" ? "bg-warn-soft" : hit || focus === p.index ? "bg-accent-soft" : ""}`}
                >
                  <td className={`px-2.5 py-2 break-all text-ink ${hit ? "shadow-[inset_3px_0_0_var(--color-accent)]" : ""}`}>
                    {p.name}
                    {hit && (
                      <span className="ml-1.5 inline-block font-sans align-middle">
                        <Badge tone="neutral" title="This parameter matches the search">
                          match
                        </Badge>
                      </span>
                    )}
                    {p.shortName && <span className="block text-[10px] text-muted">{p.shortName}</span>}
                    {!typeCol && (
                      <span className="mt-0.5 block text-[11px] text-sub" title={`Stored type. ${typeNote(p)}`}>
                        {p.type}
                      </span>
                    )}
                    {p.duplicateName && (
                      <span className="mt-0.5 block">
                        <Badge tone="warn" title="This name appears more than once in the event">
                          duplicate name
                        </Badge>
                      </span>
                    )}
                  </td>
                  <td className="px-2.5 py-2">
                    <div className="flex items-start gap-1">
                      <span className="min-w-0 flex-1 break-all whitespace-pre-wrap text-ink">{p.rawValue === "" ? <span className="font-sans text-muted">(empty)</span> : p.rawValue}</span>
                      <CopyButton text={() => p.rawValue} title="Copy the exact logged value" className="opacity-0 group-hover:opacity-100 focus:opacity-100" />
                    </div>
                    {p.typedValueJson !== null && (p.differsFromRaw || p.nested) && (
                      <div className="mt-0.5 text-[11px] break-all text-sub" title="Typed value from a typed source (JSON)">
                        typed: {p.nested ? `${p.type} (see Tree)` : p.typedValueJson}
                      </div>
                    )}
                    {checks[p.index] !== "not_checked" && (
                      <span className="mt-0.5 inline-block font-sans">
                        <Badge tone={CHECK_BADGE[checks[p.index]].tone} title={CHECK_BADGE[checks[p.index]].title}>
                          {CHECK_BADGE[checks[p.index]].text}
                        </Badge>
                      </span>
                    )}
                    {!qaCol && findings.length > 0 && <Findings findings={findings} className="mt-1.5" />}
                  </td>
                  {typeCol && (
                    <td className="px-2.5 py-2 text-[11px] text-sub" title={typeNote(p)}>
                      {p.type}
                    </td>
                  )}
                  {qaCol && (
                    <td className="px-2.5 py-2 font-sans">
                      {findings.length === 0 ? <span className="text-muted">—</span> : <Findings findings={findings} />}
                    </td>
                  )}
                </tr>
              );
            })}
            {missing.map((m) => (
              <tr key={m.id} className="border-y border-dashed border-error bg-error-soft align-top">
                <td className="px-2.5 py-2 break-all text-error">{m.target.kind === "parameter" ? m.target.name : targetText(m)}</td>
                <td className="px-2.5 py-2 font-sans text-muted">
                  not in the event
                  {!qaCol && <Findings findings={[m]} className="mt-1.5" />}
                </td>
                {typeCol && <td className="px-2.5 py-2 text-muted">—</td>}
                {qaCol && (
                  <td className="px-2.5 py-2 font-sans">
                    <Findings findings={[m]} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-muted">
        Values are the exact logged text, never converted; a type the log does not state stays unknown.{" "}
        {event.platform === "android" ? "On Android parameters are listed in Bundle order, not the order the app set them." : ""}
      </p>
    </section>
  );
}

function Findings({ findings, className = "" }: { findings: readonly QaResult[]; className?: string }) {
  return (
    <ul className={`flex flex-col gap-1 font-sans ${className}`}>
      {findings.map((r) => (
        <li key={r.id} className="text-[11.5px] leading-[1.4] break-words text-ink">
          <QaStatusBadge status={r.status} /> {r.message}
        </li>
      ))}
    </ul>
  );
}

function Items({ items, failing }: { items: ItemsView; failing: ReadonlySet<number> }) {
  return (
    <section aria-label="Ecommerce items">
      <h3 className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">items ({items.rows.length})</h3>
      <div className="overflow-x-auto">
        <table className="text-[12px]">
          <thead>
            <tr className="border-b border-line text-left text-[10.5px] text-muted">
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
              <tr key={i} className={`border-b border-line align-top ${failing.has(i) ? "bg-error-soft" : ""}`}>
                <td className="py-1 pr-3 text-muted" title={failing.has(i) ? "A QA rule failed on this item (see QA checks)" : undefined}>
                  {failing.has(i) ? "✕ " : ""}
                  {i}
                </td>
                {r.map((c, j) => (
                  <td key={j} className="py-1 pr-3 font-mono break-all whitespace-pre-wrap">
                    {c === null ? <span className="text-muted">—</span> : <span title={c.kind}>{c.text}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[11px] text-muted">From the typed `items` value. Nested values are shown as JSON; open the Tree view for the full structure.</p>
    </section>
  );
}

function Evidence({ event: e, evidence }: { event: NormalizedEvent; evidence: EvidenceLine[] | null }) {
  return (
    <section aria-label="Raw source log lines">
      <h3 className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">
        Raw source log lines {evidence ? `(${evidence.length})` : ""}
      </h3>
      {!evidence ? (
        <p className="text-muted">Loading raw lines…</p>
      ) : evidence.length === 0 ? (
        <p className="text-warn">The agent has no raw lines linked to this event.</p>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {orderedEvidence(evidence).map((l) => (
            <li key={`${l.rawRecordId}-${l.role}`} className="group rounded-lg border border-line bg-soft p-1.5">
              <div className="mb-0.5 flex items-center gap-1.5 text-[10.5px] text-muted">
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
              <p className="font-mono text-[11.5px] break-all whitespace-pre-wrap text-ink">{l.rawText}</p>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-1 text-[11px] text-muted">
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
