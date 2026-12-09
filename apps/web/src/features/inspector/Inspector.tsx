/**
 * Event Inspector (spec §6C). Reads the stored event and its raw evidence
 * lines from the agent. Every captured value renders as text; `rawValue` is
 * always on screen; types stay as stated (or "unknown").
 */
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { EvidenceLine, JsonValue, NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { Icon, type IconName } from "../../components/icons.tsx";
import { Badge, Button, Kbd, Segmented, SectionLabel, SourceBadge } from "../../components/ui.tsx";
import { loadInspectorPrefs, saveInspectorPrefs, type InspectorPrefs } from "../../lib/prefs.ts";
import { createStore } from "../../lib/store.ts";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { deviceTime } from "../live-events/format.ts";
import { JsonTree } from "./JsonTree.tsx";
import { checkLabel, failingItemRows, resultsForParam, targetText } from "../qa/model.ts";
import { QaSection, QaStatusBadge, type EventQaState } from "../qa/QaViews.tsx";
import { EventIcon } from "../live/EventIcon.tsx";
import { worstFinding } from "../live/model.ts";
import { annotateCompactJson, annotateEventJson, compactEventJson, compactParamParts, foldAll, foldKey, foldRanges, lineIndent, missingParameters, paramFoldKey, protectedLines, tokenizeJsonLine, visibleRows, type TokenKind } from "./codeview.ts";
import { defaultPayloadLayout, effectivePayloadLayout, prefAfterChoice, type PayloadLayout } from "./payload-layout.ts";
import { tableLayout } from "./table-layout.ts";
import {
  ATTRIBUTION_NOTES,
  iosFacts,
  confidenceTone,
  eventJson,
  itemsView,
  orderedEvidence,
  paramRows,
  rawChecks,
  rawLineParts,
  rawLinesText,
  ROLE_NOTES,
  searchMarks,
  roleLabel,
  typeNote,
  type ItemsView,
  type ParamRow,
  type RawCheck,
} from "./model.ts";
import { BookmarkButton } from "../saved/SavedViews.tsx";
import { plural } from "../../lib/plural.ts";

/** Normalized side of the Payload tab. */
type View = "json" | "table" | "tree";
const VIEWS: Array<{ value: View; label: string; title: string; icon: IconName }> = [
  { value: "json", label: "JSON", title: "The normalized event exactly as stored (what Copy JSON copies)", icon: "braces" },
  { value: "table", label: "Table", title: "Parameter, exact logged value, stored type, QA finding", icon: "table" },
  { value: "tree", label: "Tree", title: "The normalized event as an expandable tree", icon: "list" },
];
const LAYOUTS: Array<{ value: PayloadLayout; label: string; title: string; icon: IconName }> = [
  { value: "side", label: "Side by side", title: "Raw log lines beside the normalized event", icon: "columns" },
  { value: "stacked", label: "Stacked", title: "Raw log lines above the normalized event", icon: "rows" },
];
type Tab = "payload" | "metadata";
/** The tab sticks while moving between events. */
const tabStore = createStore<Tab>("payload");
/**
 * Milestone 14: the Payload layout, normalized view, JSON wrap and raw prefix
 * choices are kept across reloads in the UI preferences (lib/prefs.ts).
 */
const prefsStore = createStore<InspectorPrefs>(loadInspectorPrefs());
prefsStore.subscribe(() => saveInspectorPrefs(prefsStore.get()));
const setPrefs = (patch: Partial<InspectorPrefs>) => prefsStore.set((p) => ({ ...p, ...patch }));

/** Click-to-scroll between the raw block and the normalized side (Milestone 14), for one event and view (`key`). */
type Reveal = { side: "raw" | "normalized"; index: number; seq: number; key: string };
const NO_FOLDS: ReadonlySet<string> = new Set();
type FoldSetter = (f: (keys: ReadonlySet<string>) => ReadonlySet<string>) => void;
/** The payload boxes are never shorter than this. */
const MIN_PAYLOAD_PX = 240;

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
            note: `Computed by the agent over all ${plural(f.eventCount, "stored event")} of this session.`,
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
  const prefs = useSyncExternalStore(prefsStore.subscribe, prefsStore.get);
  const view = prefs.view;
  const tab = useSyncExternalStore(tabStore.subscribe, tabStore.get);
  const [payloadEl, setPayloadEl] = useState<HTMLDivElement | null>(null);
  const payloadWidth = useElementWidth(payloadEl);
  const defaultLayout = defaultPayloadLayout(view, payloadWidth);
  const layout = effectivePayloadLayout(prefs.payloadLayout, view, payloadWidth);
  const boxHeight = useFreeHeight(payloadEl, layout === "stacked");
  // JSON folds belong to one event: another event starts with everything open.
  const [fold, setFold] = useState<{ id: string; keys: ReadonlySet<string> }>({ id: e.id, keys: NO_FOLDS });
  const folded = fold.id === e.id ? fold.keys : NO_FOLDS;
  const setFolded: FoldSetter = useCallback((f) => setFold((x) => ({ id: e.id, keys: f(x.id === e.id ? x.keys : NO_FOLDS) })), [e.id]);
  const revealKey = `${e.id}|${view}`;
  const [revealState, setReveal] = useState<Reveal | null>(null);
  // A click-to-scroll request belongs to the event and view it was made in.
  const reveal = revealState && revealState.key === revealKey ? revealState : null;
  const jump = useCallback(
    (side: Reveal["side"], index: number) => {
      // The target parameter is never left folded.
      if (side === "normalized")
        setFolded((keys) => {
          if (!keys.has(paramFoldKey(index))) return keys;
          const n = new Set(keys);
          n.delete(paramFoldKey(index));
          return n;
        });
      setReveal((r) => ({ side, index, seq: (r?.seq ?? 0) + 1, key: revealKey }));
    },
    [revealKey, setFolded],
  );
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
            <div className="flex flex-wrap items-center gap-2">
              <SectionLabel>Raw ⇄ normalized</SectionLabel>
              <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <Segmented
                  label="Payload layout"
                  value={layout}
                  options={LAYOUTS.map((o) => ({ ...o, title: o.value === defaultLayout ? `${o.title} (the default at this width)` : o.title }))}
                  onChange={(v) => setPrefs({ payloadLayout: prefAfterChoice(v, defaultLayout) })}
                />
                <Segmented label="Normalized view" value={view} options={VIEWS} onChange={(v) => setPrefs({ view: v })} />
              </span>
            </div>
            {/* Milestone 14: side by side or stacked (raw above), chosen by the toggle or by the width (payload-layout.ts). */}
            <div ref={setPayloadEl} data-payload-layout={layout} className={`grid items-start gap-3 ${layout === "side" ? "grid-cols-2" : "grid-cols-1"}`}>
              <RawBlock
                event={e}
                evidence={evidence}
                focus={focusParam}
                onFocus={setFocusParam}
                onJump={jump}
                reveal={reveal?.side === "raw" ? reveal : null}
                maxHeight={layout === "side" ? boxHeight : null}
                showPrefix={prefs.showPrefix}
              />
              <div className="min-w-0">
                <SectionLabel className="mb-1.5">Normalized (stored event)</SectionLabel>
                {view === "json" && (
                  <CodeView
                    event={e}
                    qa={qaResults}
                    focus={focusParam}
                    onFocus={setFocusParam}
                    hits={hits}
                    wrap={prefs.wrap}
                    compact={prefs.params === "compact"}
                    maxHeight={boxHeight}
                    onJump={jump}
                    reveal={reveal?.side === "normalized" ? reveal : null}
                    folded={folded}
                    setFolded={setFolded}
                  />
                )}
                {view === "table" && (
                  <ParamTable rows={rows} checks={checks} event={e} qa={qaResults} focus={focusParam} onFocus={setFocusParam} hits={hits} maxHeight={boxHeight} onJump={jump} reveal={reveal?.side === "normalized" ? reveal : null} />
                )}
                {view === "tree" && (
                  <ResetScroll eventId={e.id} className="nx-scroll overflow-auto rounded-lg border border-line p-2" style={{ maxHeight: boxHeight }}>
                    <JsonTree value={e as unknown as JsonValue} rootLabel="event" initialDepth={2} />
                  </ResetScroll>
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

/** Gutter markers of the evidence roles (with the role's note as the title), and the legend under the block. */
const ROLE_MARKS: Record<string, string> = { event: "●", context: "○", typed_source: "◆", sdk_debug: "▲", sdk_logged: "■" };
const roleMark = (role: string) => ROLE_MARKS[role] ?? "·";

/**
 * Milestone 14: the raw log lines as one monospace block, one row per raw
 * record (record number and role marker in the gutter), wrapped at word
 * boundaries. On the event line the log prefix is muted (or collapsed) and the
 * event name is semibold; the text itself is never changed.
 */
function RawBlock(props: {
  event: NormalizedEvent;
  evidence: EvidenceLine[] | null;
  focus: number | null;
  onFocus: (i: number | null) => void;
  onJump: (side: Reveal["side"], index: number) => void;
  reveal: Reveal | null;
  /** Side by side: the shared max height (the block scrolls on its own). Stacked: null (not capped). */
  maxHeight: number | null;
  showPrefix: boolean;
}) {
  const { event: e, evidence, focus, onFocus, onJump, reveal, maxHeight, showPrefix } = props;
  const scroller = useRef<HTMLOListElement>(null);
  useScrollReset(scroller, e.id);
  const lines = useMemo(() => (evidence ? orderedEvidence(evidence) : []), [evidence]);
  const rendered = useMemo(() => lines.map((l) => ({ l, ...rawLineParts(l.rawText, e, l.role === "event") })), [lines, e]);
  const hasPrefix = rendered.some((r) => r.prefixEnd !== null);
  const gutterCh = Math.max(4, ...lines.map((l) => String(l.rawRecordId).length + 1)) + 2;
  const roles = [...new Set(lines.map((l) => l.role))];

  useRevealed(scroller, reveal, (i) => `[data-param-raw="${i}"]`);

  return (
    <div className="min-w-0">
      <SectionLabel className="mb-1.5">Raw log lines</SectionLabel>
      {!evidence ? (
        <p className="text-muted">Loading raw lines…</p>
      ) : lines.length === 0 ? (
        <p className="text-warn">The agent has no raw lines linked to this event.</p>
      ) : (
        <>
          <div data-raw-block className="flex flex-col overflow-hidden rounded-lg border border-line bg-soft" style={maxHeight !== null ? { maxHeight } : undefined}>
            <div className="flex min-h-[34px] flex-none items-center justify-between gap-2 border-b border-line px-2.5 py-1">
              <span className="font-mono text-[11.5px] text-muted">
                {lines.length} raw line{lines.length === 1 ? "" : "s"}
              </span>
              <span className="flex items-center gap-1">
                {hasPrefix && (
                  <button
                    type="button"
                    aria-pressed={!showPrefix}
                    onClick={() => setPrefs({ showPrefix: !showPrefix })}
                    title={showPrefix ? "Collapse the log prefix (date, process, SDK version, tag) to an ellipsis" : "Show the whole log prefix"}
                    className="rounded px-1 text-[11px] text-muted hover:bg-hover hover:text-ink"
                  >
                    {showPrefix ? "Hide prefix" : "Show full prefix"}
                  </button>
                )}
                <CopyButton text={() => rawLinesText(evidence)} label="Copy raw lines" title="The lines exactly as logged, one per line, in log order" />
              </span>
            </div>
            <ol ref={scroller} aria-label="Raw log lines" className="nx-scroll min-h-0 flex-1 overflow-auto py-1.5 font-mono text-[11.5px] leading-[1.55]">
              {rendered.map(({ l, parts }) => {
                const own = l.role === "event";
                return (
                  <li key={`${l.rawRecordId}-${l.role}`} className="flex gap-2 px-2.5 py-[3px]">
                    <span className="flex flex-none justify-between gap-1 text-right text-muted select-none" style={{ width: `${gutterCh}ch` }}>
                      <span className={own ? "text-accent-ink" : ""} title={`${roleLabel(l.role)}: ${ROLE_NOTES[l.role] ?? "Role recorded by the agent"}`}>
                        {roleMark(l.role)}
                        <span className="sr-only"> {roleLabel(l.role)}</span>
                      </span>
                      <span className="opacity-80">#{l.rawRecordId}</span>
                    </span>
                    <span data-raw-text className={`nx-wrap min-w-0 flex-1 ${own ? "text-ink" : "text-muted"}`}>
                      {parts.map((part, i) =>
                        part.kind === "prefix" ? (
                          showPrefix ? (
                            <span key={i} className="text-muted">
                              {part.text}
                            </span>
                          ) : (
                            <Fragment key={i}>
                              <span className="cursor-help text-muted select-none" title={part.text} aria-hidden>
                                …
                              </span>
                              {/* Kept in the text (copying a selection still gives the whole line), but takes no room. */}
                              <span className="inline-block w-0 overflow-hidden align-bottom whitespace-nowrap">{part.text}</span>
                            </Fragment>
                          )
                        ) : part.kind === "name" ? (
                          <span key={i} className="font-semibold">
                            {part.text}
                          </span>
                        ) : part.paramIndex === null ? (
                          <span key={i}>{part.text}</span>
                        ) : (
                          <mark
                            key={i}
                            data-param-raw={part.paramIndex}
                            tabIndex={-1}
                            title="Show this parameter in the normalized view"
                            onMouseEnter={() => onFocus(part.paramIndex)}
                            onMouseLeave={() => onFocus(null)}
                            onClick={() => onJump("normalized", part.paramIndex!)}
                            className={`cursor-pointer rounded-sm focus:outline-2 focus:outline-focus ${focus === part.paramIndex ? "bg-accent text-on-accent" : "bg-accent-soft text-ink"}`}
                          >
                            {part.text}
                          </mark>
                        ),
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
          <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted">
            {roles.map((r) => (
              <span key={r} title={ROLE_NOTES[r] ?? "Role recorded by the agent"}>
                <span className={`font-mono ${r === "event" ? "text-accent-ink" : ""}`} aria-hidden>
                  {roleMark(r)}
                </span>{" "}
                {roleLabel(r)}
              </span>
            ))}
          </p>
        </>
      )}
    </div>
  );
}

/** Content width of an element, kept current with a ResizeObserver (0 before the first layout). Works when the element changes. */
function useElementWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    // Fires once on observe (before the first paint), then on every size change.
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return width;
}

/** The nearest scrolling ancestor (the Live inspector panel, a side panel), or null for the page. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === "auto" || oy === "scroll") return p;
  }
  return null;
}

/** Room for the section label above each box and the panel's bottom padding. */
const PAYLOAD_BOX_RESERVE_PX = 22 + 18;

/**
 * Milestone 14: the payload boxes' max height, at least MIN_PAYLOAD_PX.
 * Side by side: the free height of the panel the Inspector is in (its visible
 * height, up to its max-height) below the payload's top, so both boxes fit
 * without scrolling the panel. Stacked: the normalized box sits under the
 * uncapped raw block, so the panel scrolls to it anyway; it gets the panel's
 * visible height (less room for a label and the panel's padding).
 */
function useFreeHeight(el: HTMLElement | null, stacked: boolean): number {
  const [h, setH] = useState(MIN_PAYLOAD_PX);
  useLayoutEffect(() => {
    if (!el) return;
    const scroller = scrollParent(el);
    const measure = () => {
      let visible: number;
      let offset: number;
      if (scroller) {
        const max = parseFloat(getComputedStyle(scroller).maxHeight);
        visible = Number.isFinite(max) ? max : scroller.clientHeight;
        offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      } else {
        visible = window.innerHeight;
        offset = el.getBoundingClientRect().top + window.scrollY;
      }
      setH(Math.max(MIN_PAYLOAD_PX, Math.floor(visible - (stacked ? PAYLOAD_BOX_RESERVE_PX : offset) - PAYLOAD_BOX_RESERVE_PX)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller ?? document.documentElement);
    // Anything above the payload (header, warnings, search note) changes its offset.
    if (el.parentElement) ro.observe(el.parentElement);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [el, stacked]);
  return h;
}

/** Milestone 14: a box starts at the top when another event is selected, and keeps its position when the same event is updated. */
function useScrollReset(ref: RefObject<HTMLElement | null>, eventId: string) {
  useLayoutEffect(() => {
    if (ref.current) {
      ref.current.scrollTop = 0;
      ref.current.scrollLeft = 0;
    }
  }, [ref, eventId]);
}

function ResetScroll({ eventId, className, style, children }: { eventId: string; className: string; style: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useScrollReset(ref, eventId);
  return (
    <div ref={ref} className={className} style={style}>
      {children}
    </div>
  );
}

/** Scrolls a click-to-scroll target into view inside `box` and focuses it, once per request. */
function useRevealed(box: RefObject<HTMLElement | null>, reveal: Reveal | null, selector: (index: number) => string, ready = true) {
  const done = useRef(0);
  useEffect(() => {
    if (!reveal || !ready || done.current === reveal.seq) return;
    const el = box.current?.querySelector<HTMLElement>(selector(reveal.index));
    if (!el) return;
    done.current = reveal.seq;
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    el.focus({ preventScroll: true });
  });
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
            setPrefs({ view: "table" });
          }}
        >
          Show in Table
        </button>
      )}
    </p>
  );
}

const TOKEN_CLASS: Record<TokenKind, string> = { key: "text-code-key", str: "text-code-str", num: "text-code-num", lit: "text-code-lit", punct: "" };

const FOLD_BORDER = { fail: "border-[#ef7c8b] bg-[#f96b7d19]", warning: "border-[#e2ae58] bg-[#ffba4917]", hit: "border-[#3de6c3] bg-[#3de6c31f]" } as const;

/**
 * The stored event JSON with line numbers, in a dark code box (both themes).
 * Markers come only from QA findings that name a parameter; required failures
 * for a parameter the event lacks show as dashed rows that are not part of the JSON.
 *
 * Milestone 14: long lines wrap (hanging indent, no line number on continuation
 * rows) unless Wrap is off; parameter objects and the device, app, timestamps
 * and capture objects fold from the gutter. Both only change what is shown.
 */
function CodeView(props: {
  event: NormalizedEvent;
  qa: readonly QaResult[];
  focus: number | null;
  onFocus: (i: number | null) => void;
  hits: ReadonlySet<number>;
  wrap: boolean;
  compact: boolean;
  maxHeight: number;
  onJump: (side: Reveal["side"], index: number) => void;
  reveal: Reveal | null;
  folded: ReadonlySet<string>;
  setFolded: FoldSetter;
}) {
  const { event: e, qa, focus, onFocus, hits, wrap, compact, maxHeight, onJump, reveal, folded, setFolded } = props;
  const json = useMemo(() => (compact ? compactEventJson(e) : eventJson(e)), [e, compact]);
  const a = useMemo(() => (compact ? annotateCompactJson(json, qa) : annotateEventJson(json, qa)), [json, qa, compact]);
  const ranges = useMemo(() => foldRanges(a.lines), [a.lines]);
  const toggle = (key: string) =>
    setFolded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  const rows = useMemo(() => visibleRows(a.lines, ranges, folded), [a.lines, ranges, folded]);
  const box = useRef<HTMLDivElement>(null);
  useScrollReset(box, e.id);
  useRevealed(box, reveal, (i) => `[data-param-norm="${i}"]`);

  const missingRows = a.missing.map((m) => (
    <div key={m.id} className={`flex border-y border-dashed border-[#bb6979] bg-[#f96b7d14] ${wrap ? "" : "min-w-max"}`}>
      <span className="w-12 flex-none pr-3 text-right text-code-dim select-none" aria-hidden>
        ·
      </span>
      <span className={`pr-3 text-code-error ${wrap ? "nx-wrap min-w-0 flex-1" : "whitespace-pre"}`}>
        {"      "}missing: {m.target.kind === "parameter" ? m.target.name : targetText(m)}
        <span className="pl-4 font-sans text-[11px]">{m.message}</span>
      </span>
    </div>
  ));
  const anyFolded = folded.size > 0;
  const textClass = wrap ? "nx-wrap min-w-0 flex-1 pr-3" : "whitespace-pre pr-3";
  const indent = (t: string): CSSProperties | undefined => {
    if (!wrap) return undefined;
    const n = lineIndent(t);
    return n ? { paddingLeft: `${n}ch`, textIndent: `-${n}ch` } : undefined;
  };
  const tokens = (t: string) =>
    tokenizeJsonLine(t).map((tok, i) => (
      <span key={i} className={TOKEN_CLASS[tok.kind]}>
        {tok.text}
      </span>
    ));
  // Compact parameters: a confirmed type is coloured as JSON and named; logged text is plain, unquoted, and tagged "type unknown".
  const lastParam = e.parameters.length - 1;
  const lineContent = (l: { text: string; paramIndex: number | null }) => {
    const p = compact && l.paramIndex !== null ? e.parameters[l.paramIndex] : undefined;
    if (!p) return tokens(l.text);
    const x = compactParamParts(p, l.paramIndex === lastParam);
    if (l.text !== x.key + x.value + x.comma) return tokens(l.text);
    return (
      <>
        {tokens(x.key)}
        {x.confirmed ? tokens(x.value) : <span className="text-code-ink">{x.value}</span>}
        {x.comma}
        <span
          className="ml-2 rounded border border-code-line px-1 font-sans text-[10.5px] text-code-dim select-none"
          title={
            x.confirmed
              ? `Type ${p.type}, confirmed by a typed source (upload batch). A quoted value is a string.`
              : "The logged text, as printed in the Logging event line. The log does not say whether the app sent a number, a string or a boolean, so the type is unknown. On Android, a matching upload batch (sent within seconds in Firebase debug mode) confirms it."
          }
        >
          {x.confirmed ? p.type : p.rawValue === "" ? "empty · type unknown" : "type unknown"}
        </span>
      </>
    );
  };

  return (
    <div data-theme="dark" className="flex flex-col overflow-hidden rounded-lg border border-[#19243b] bg-code-bg text-code-ink" style={{ maxHeight }}>
      <div className="flex min-h-[34px] flex-none items-center justify-between gap-2 border-b border-code-line bg-code-top px-3 py-1">
        <span className="flex items-center gap-1.5 font-mono text-[12px] text-code-ink">
          <Icon name="file" size={13} className="text-code-dim" /> event.json
        </span>
        <span className="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={compact}
            onClick={() => setPrefs({ params: compact ? "full" : "compact" })}
            title={
              compact
                ? "Parameters show as one name: value line each. A confirmed type (from a typed source) is shown as JSON, so quotes mean a string; otherwise the logged text is shown unquoted and tagged type unknown. Switch to Full for the stored parameter objects."
                : "Parameters show as stored (name, rawValue, type, typeSource). Switch to Compact for one name: value line each."
            }
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-code-ink hover:bg-[#34415a] hover:text-white"
          >
            <Icon name="list" size={12} /> Params: {compact ? "compact" : "full"}
          </button>
          <button
            type="button"
            aria-pressed={wrap}
            onClick={() => setPrefs({ wrap: !wrap })}
            title={wrap ? "Long lines wrap. Turn off to scroll sideways instead." : "Long lines scroll sideways. Turn on to wrap them."}
            className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-[#34415a] hover:text-white ${wrap ? "text-code-ink" : "text-code-dim"}`}
          >
            <Icon name="wrap" size={12} /> Wrap {wrap ? "on" : "off"}
          </button>
          <button
            type="button"
            onClick={() => setFolded(() => (anyFolded ? new Set() : foldAll(ranges, protectedLines(a.lines, hits))))}
            title={anyFolded ? "Open every folded object" : "Fold every parameter and the device, app, timestamps and capture objects, except those with a QA finding or a search match"}
            className="rounded px-1.5 py-0.5 text-[11px] text-code-ink hover:bg-[#34415a] hover:text-white"
          >
            {anyFolded ? "Unfold all" : "Fold all"}
          </button>
          <CopyButton
            text={() => json}
            label="Copy"
            title={compact ? "Copy what is shown, parameters as name: value (Copy JSON above copies the stored event)" : "Copy the event JSON (same as Copy JSON)"}
            className="text-code-ink hover:bg-[#34415a] hover:text-white"
          />
        </span>
      </div>
      <div ref={box} className="nx-code-scroll min-h-0 flex-1 overflow-auto py-2.5 font-mono text-[12px] leading-[1.8]" role="region" aria-label="Event JSON" tabIndex={0}>
        {rows.map(({ line: l, range, folded: isFolded, hidden }) => {
          const shown = isFolded ? [l, ...hidden] : [l];
          const f = l.findings;
          const hiddenFindings = isFolded ? hidden.flatMap((h) => h.findings) : [];
          const allFindings = [...f, ...hiddenFindings];
          const sev = allFindings.length === 0 ? null : allFindings.some((r) => r.status === "fail") ? "fail" : "warning";
          const hit = shown.some((x) => x.paramIndex !== null && hits.has(x.paramIndex));
          const p = l.paramIndex;
          const closing = isFolded ? hidden[hidden.length - 1].text.trim() : "";
          const missingHere = a.missingAfter !== null && shown.some((x) => x.no === a.missingAfter);
          return (
            <div key={l.no} data-search-match={hit || undefined}>
              <div
                data-param-norm={p ?? undefined}
                tabIndex={p !== null ? -1 : undefined}
                title={p !== null ? "Show this parameter in the raw log lines" : undefined}
                onMouseEnter={p !== null ? () => onFocus(p) : undefined}
                onMouseLeave={p !== null ? () => onFocus(null) : undefined}
                onClick={p !== null ? () => onJump("raw", p) : undefined}
                className={`flex border-l-2 focus:outline-1 focus:-outline-offset-1 focus:outline-[#3de6c3] ${wrap ? "" : "min-w-max"} ${p !== null ? "cursor-pointer" : ""} ${sev ? FOLD_BORDER[sev] : hit ? FOLD_BORDER.hit : p !== null && focus === p ? "border-transparent bg-[#3de6c314]" : "border-transparent"}`}
              >
                <span className="flex w-12 flex-none items-start justify-end gap-0.5 pr-3 text-code-dim select-none">
                  {range && (
                    <button
                      type="button"
                      aria-expanded={!isFolded}
                      aria-label={`${isFolded ? "Unfold" : "Fold"} ${range.paramIndex !== null ? `parameter ${range.label}` : range.label} (${plural(range.end - range.start + 1, "line")})`}
                      title={isFolded ? "Unfold" : "Fold"}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        toggle(foldKey(range));
                      }}
                      className="w-3 leading-[inherit] text-code-dim hover:text-white"
                    >
                      {isFolded ? "▸" : "▾"}
                    </button>
                  )}
                  <span aria-hidden>{l.no}</span>
                </span>
                <span data-code-text className={textClass} style={indent(l.text)}>
                  {lineContent(l)}
                  {isFolded && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        toggle(foldKey(range!));
                      }}
                      className="text-code-dim hover:text-white"
                      title="Unfold"
                    >
                      {" … "}
                      {tokens(closing)}
                      <span className="pl-2 font-sans text-[11px] italic">
                        {range!.paramIndex !== null ? `${range!.label} · ` : ""}
                        {plural(hidden.length, "line")} folded
                      </span>
                    </button>
                  )}
                </span>
              </div>
              {!isFolded &&
                f.map((r) => (
                  <div key={r.id} className={`flex items-start gap-1.5 py-0.5 pr-3 pl-[66px] font-sans text-[11.5px] leading-[1.4] ${r.status === "fail" ? "text-code-error" : "text-code-warn"}`}>
                    <Icon name={r.status === "fail" ? "error" : "warning"} size={12} className="mt-0.5" />
                    <span>
                      <span className="sr-only">{r.status === "fail" ? "Rule failure: " : "Possible duplicate: "}</span>
                      {checkLabel(r)} · {r.message}
                    </span>
                  </div>
                ))}
              {missingHere && missingRows}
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

function ParamTable(props: {
  rows: ParamRow[];
  checks: RawCheck[];
  event: NormalizedEvent;
  qa: readonly QaResult[];
  focus: number | null;
  onFocus: (i: number | null) => void;
  hits: ReadonlySet<number>;
  maxHeight: number;
  onJump: (side: Reveal["side"], index: number) => void;
  reveal: Reveal | null;
}) {
  const { rows, checks, event, qa, focus, onFocus, hits, maxHeight, onJump, reveal } = props;
  const missing = useMemo(() => missingParameters(qa), [qa]);
  const [box, width] = useWidth<HTMLDivElement>();
  useScrollReset(box, event.id);
  useRevealed(box, reveal, (i) => `[data-param-norm="${i}"]`);
  // Milestone 11: columns follow the table's own width so Raw value keeps ≥ 16 characters (table-layout.ts).
  const layout = tableLayout(width);
  const typeCol = layout.typePx !== null;
  const qaCol = layout.qaPct !== null;
  if (rows.length === 0 && missing.length === 0) return <p className="text-muted">No parameters were logged.</p>;
  const headers = [typeCol ? "Parameter" : "Parameter · type", qaCol ? "Raw value" : "Raw value · QA finding", ...(typeCol ? ["Stored type"] : []), ...(qaCol ? ["QA finding"] : [])];
  return (
    <section aria-label="Parameters" data-table-tier={layout.tier}>
      <div ref={box} className="nx-scroll overflow-auto rounded-lg border border-line" style={{ maxHeight }}>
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
                  data-param-norm={p.index}
                  tabIndex={-1}
                  title="Show this parameter in the raw log lines"
                  onMouseEnter={() => onFocus(p.index)}
                  onMouseLeave={() => onFocus(null)}
                  onClick={(ev) => {
                    // Selecting text in a cell is not a click on the row.
                    if (!window.getSelection()?.isCollapsed) return;
                    if ((ev.target as HTMLElement).closest("button, a")) return;
                    onJump("raw", p.index);
                  }}
                  className={`group cursor-pointer border-t border-line align-top focus:outline-2 focus:-outline-offset-2 focus:outline-focus ${sev === "fail" ? "bg-error-soft" : sev === "warning" ? "bg-warn-soft" : hit || focus === p.index ? "bg-accent-soft" : ""}`}
                >
                  <td className={`nx-wrap px-2.5 py-2 text-ink ${hit ? "shadow-[inset_3px_0_0_var(--color-accent)]" : ""}`}>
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
                      <span className="nx-wrap min-w-0 flex-1 text-ink">{p.rawValue === "" ? <span className="font-sans text-muted">(empty)</span> : p.rawValue}</span>
                      <CopyButton text={() => p.rawValue} title="Copy the exact logged value" className="opacity-0 group-hover:opacity-100 focus:opacity-100" />
                    </div>
                    {p.typedValueJson !== null && (p.differsFromRaw || p.nested) && (
                      <div className="nx-wrap mt-0.5 text-[11px] text-sub" title="Typed value from a typed source (JSON)">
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
                <td className="nx-wrap px-2.5 py-2 text-error">{m.target.kind === "parameter" ? m.target.name : targetText(m)}</td>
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
