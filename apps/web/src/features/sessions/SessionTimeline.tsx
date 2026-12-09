/**
 * Session Timeline (spec §6D): one stored capture session, oldest first by
 * device time, with rejected events and diagnostics in context, search, and
 * the Event Inspector beside it.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { NormalizedEvent, QaResult, RejectedEvent, SessionDetail, SessionDiagnostic } from "@nexus-mobile/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { SplitView } from "../../components/SplitView.tsx";
import { PageIntro } from "../../app/App.tsx";
import { TestSequenceMenu } from "../sequences/TestSequenceMenu.tsx";
import { ReportLink } from "../report/ReportLink.tsx";
import { Icon } from "../../components/icons.tsx";
import { Badge, Button, Card, Kbd, inputClass } from "../../components/ui.tsx";
import { captureDuration, formatDuration } from "../live/model.ts";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { Inspector } from "../inspector/Inspector.tsx";
import { deviceTime } from "../live-events/format.ts";
import { formatLocal, isSessionActive, statusTone } from "./history.ts";
import { checkLabel, findingsFor, QA_FILTER_LABELS, QA_FILTERS, sortForDisplay, targetText, totals, type QaFilter } from "../qa/model.ts";
import { QaRowBadges, QaStatusBadge, type EventQaState } from "../qa/QaViews.tsx";
import { useRules, type RulesLoad } from "../qa/useRules.ts";
import { loadLayoutFlag, saveLayoutFlag } from "../../lib/layout-prefs.ts";
import { diagnosticsCount, summaryParts } from "./summary.ts";
import { buildTimeline, defaultTimelineFilter, durationText, eventsOf, filterTimeline, loadAllEvents, matchingParams, withPauses, type TimelineFilter, type TimelineItem } from "./timeline.ts";
import { RunBadge, SavedMark, SaveRunButton } from "../saved/SavedViews.tsx";
import { plural } from "../../lib/plural.ts";

interface Data {
  session: SessionDetail;
  events: NormalizedEvent[];
  rejected: RejectedEvent[];
  diagnostics: SessionDiagnostic[];
}

type Load = { key: string } & ({ state: "loading"; loaded: number; total: number | null } | { state: "error"; message: string; notFound: boolean } | { state: "ok"; data: Data });

function useSessionData(sessionId: string) {
  const api = useApi();
  const [nonce, setNonce] = useState(0);
  const key = `${sessionId}#${nonce}`;
  const [load, setLoad] = useState<Load | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const { session } = await api.session(sessionId);
      const events = await loadAllEvents(
        (offset) => api.eventPage(sessionId, offset),
        (loaded, total) => live && setLoad((l) => (l?.state === "ok" && l.data.session.id === sessionId ? l : { key, state: "loading", loaded, total })),
      );
      const [{ rejectedEvents }, { diagnostics }] = await Promise.all([api.rejectedEvents(sessionId), api.diagnostics(sessionId)]);
      if (live) setLoad({ key, state: "ok", data: { session, events, rejected: rejectedEvents, diagnostics } });
    })().catch((e: unknown) => {
      if (!live) return;
      const notFound = typeof e === "object" && e !== null && (e as { status?: number }).status === 404;
      setLoad({ key, state: "error", message: e instanceof Error ? e.message : String(e), notFound });
    });
    return () => {
      live = false;
    };
  }, [api, sessionId, key]);
  // A refresh keeps showing the previous data until the new read completes.
  const current: Load =
    load && (load.key === key || (load.state === "ok" && load.data.session.id === sessionId)) ? load : { key, state: "loading", loaded: 0, total: null };
  return { load: current, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

export function SessionTimeline({ sessionId, eventId }: { sessionId: string; eventId: string | null }) {
  const { load, reload } = useSessionData(sessionId);
  const [selected, setSelected] = useState<string | null>(eventId);
  // The route's event changed (link or back button): follow it.
  const [routeEventId, setRouteEventId] = useState(eventId);
  if (routeEventId !== eventId) {
    setRouteEventId(eventId);
    setSelected(eventId);
  }

  const select = useCallback(
    (id: string | null) => {
      setSelected(id);
      // Deep link without adding a history entry per click.
      history.replaceState(null, "", href.session(sessionId, id));
    },
    [sessionId],
  );

  if (load.state === "loading") {
    return (
      <>
        <PageIntro page="Sessions" title="Session timeline" description={`Loading session…${load.total !== null ? ` ${load.loaded} of ${plural(load.total, "event")}` : ""}`} />
      </>
    );
  }
  if (load.state === "error") {
    return (
      <div>
        <PageIntro page="Sessions" title="Session timeline" description="One stored capture, oldest first by device time." />
        <p role="alert" className="text-error">
          {load.notFound ? "This session is not in the local history (it may have been deleted)." : `Could not read the session: ${load.message}`}
        </p>
        <a href={href.sessions()} className="mt-2 inline-block text-accent-ink hover:underline">
          ← All sessions
        </a>
      </div>
    );
  }
  return <Loaded data={load.data} selected={selected} onSelect={select} onReload={reload} />;
}

function Loaded({ data, selected, onSelect, onReload }: { data: Data; selected: string | null; onSelect: (id: string | null) => void; onReload: () => void }) {
  const rules = useRules(data.session.app_identifier);
  const ruleSet = rules.state === "ok" ? rules.data.ruleSet : null;
  // Every stored event of the session, with the app's current rules: the same results the agent exports.
  const qa = useMemo(() => findingsFor(data.events, ruleSet), [data.events, ruleSet]);
  const selectedEvent = selected ? (data.events.find((e) => e.id === selected) ?? null) : null;
  const selectedQa: EventQaState | undefined = !selected
    ? undefined
    : rules.state === "ok"
      ? { state: "ok", results: qa.get(selected) ?? [], rules: { appIdentifier: rules.data.ruleSet.appIdentifier, stored: rules.data.stored, revision: rules.data.revision } }
      : rules.state === "error"
        ? { state: "error", message: rules.message }
        : { state: "loading" };
  return <TimelineMain data={data} selected={selected} onSelect={onSelect} onReload={onReload} qa={qa} rules={rules} side={(query) => <Inspector eventId={selected} liveEvent={selectedEvent} qa={selectedQa} onSelectEvent={onSelect} searchQuery={query} />} />;
}

function TimelineMain(props: {
  data: Data;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onReload: () => void;
  qa: ReadonlyMap<string, QaResult[]>;
  rules: RulesLoad;
  /** The Inspector, given the search so it can mark matching parameters (Milestone 10). */
  side: (query: string) => ReactNode;
}) {
  const { data, selected, onSelect, onReload, qa, rules, side } = props;
  const capture = useApp((s) => s.capture);
  const [filter, setFilter] = useState<TimelineFilter>(defaultTimelineFilter);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState<
    { kind: "session"; sessionId: string } | { kind: "csv"; sessionId: string; events: readonly NormalizedEvent[]; filtered: boolean } | null
  >(null);
  const closeExport = useCallback(() => setExporting(null), []);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const [details, setDetails] = useState(() => loadLayoutFlag(DETAILS_KEY, false));
  const toggleDetails = () =>
    setDetails((v) => {
      saveLayoutFlag(DETAILS_KEY, !v);
      return !v;
    });
  const boxHeight = useFillHeight(boxRef, details);

  const timeline = useMemo(() => buildTimeline(data.events, data.rejected, data.diagnostics), [data]);
  const allItems = useMemo(() => withPauses(timeline.items, data.session.pauses), [timeline, data.session.pauses]);
  const items = useMemo(() => filterTimeline(allItems, filter, qa), [allItems, filter, qa]);
  const qaTotals = useMemo(() => totals(qa), [qa]);
  const visibleEvents = useMemo(() => eventsOf(items), [items]);
  const active = isSessionActive(data.session, capture);
  const s = data.session;

  // "/" focuses search; ↑/↓ move between events in the filtered list.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (visibleEvents.length === 0 || document.querySelector("[role=dialog],[role=alertdialog]")) return;
      e.preventDefault();
      const i = selected ? visibleEvents.findIndex((x) => x.id === selected) : -1;
      const next = e.key === "ArrowDown" ? Math.min(visibleEvents.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1);
      onSelect(visibleEvents[next].id);
      listRef.current?.querySelector(`[data-event-id="${CSS.escape(visibleEvents[next].id)}"]`)?.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visibleEvents, selected, onSelect]);

  // Bring a deep-linked event into view once.
  const initialSelected = useRef(selected);
  useEffect(() => {
    const id = initialSelected.current;
    if (id) listRef.current?.querySelector(`[data-event-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
  }, []);

  const toggle = (key: string) =>
    setExpanded((x) => {
      const n = new Set(x);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  // CSV goes through the export dialog too, for the same redaction choice and preview.
  const exportCsv = () => setExporting({ kind: "csv", sessionId: s.id, events: visibleEvents, filtered: filter.query.trim() !== "" });

  const main = (
    <>
      {timeline.sessionDiagnostics.length > 0 && filter.showDiagnostics && (
        <section className="border-b border-line px-4 py-2" aria-labelledby={`${uid}-diag`}>
          {/* Milestone 11: the count stays visible; the list shows about three lines and scrolls on its own. */}
          <h3 id={`${uid}-diag`} className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">
            Session diagnostics ({diagnosticsCount(timeline.sessionDiagnostics)}) <span className="font-normal tracking-normal normal-case">· no raw line</span>
          </h3>
          <ul tabIndex={0} aria-label="Session diagnostics" className="nx-scroll flex max-h-[76px] flex-col gap-1 overflow-y-auto overscroll-contain focus-visible:outline-offset-[-2px]">
            {timeline.sessionDiagnostics.map((d) => (
              <li key={d.id}>
                <DiagnosticLine d={d} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <label className="flex max-w-80 min-w-40 flex-1 items-center gap-2 rounded-md border border-line-strong bg-control px-2.5 text-muted focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-focus">
          <Icon name="search" size={15} />
          <input
            ref={searchRef}
            value={filter.query}
            onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setFilter((f) => ({ ...f, query: "" }));
                e.currentTarget.blur();
              }
            }}
            placeholder="Search events, parameters, values"
            aria-label="Search within this session"
            spellCheck={false}
            className="w-full min-w-0 border-0 bg-transparent text-[13px] leading-8 text-ink outline-none placeholder:text-muted focus-visible:outline-none"
          />
          <Kbd>/</Kbd>
        </label>
        <label className="flex items-center gap-1.5 text-[12px] text-sub">
          <input type="checkbox" className="accent-accent" checked={filter.showRejected} onChange={(e) => setFilter((f) => ({ ...f, showRejected: e.target.checked }))} />
          rejected ({data.rejected.length})
        </label>
        <label className="flex items-center gap-1.5 text-[12px] text-sub">
          <input type="checkbox" className="accent-accent" checked={filter.showDiagnostics} onChange={(e) => setFilter((f) => ({ ...f, showDiagnostics: e.target.checked }))} />
          diagnostics ({data.diagnostics.length})
        </label>
        <select
          value={filter.qa}
          onChange={(e) => setFilter((f) => ({ ...f, qa: e.target.value as QaFilter }))}
          aria-label="Filter by QA result"
          className={`${inputClass} max-w-40 py-1 text-[12px]`}
        >
          {QA_FILTERS.map((q) => (
            <option key={q} value={q}>
              {QA_FILTER_LABELS[q]}
            </option>
          ))}
        </select>
        <span className="ml-auto flex items-center">
          <Button kind="ghost" onClick={() => setExpanded(new Set(items.map((i) => i.key)))} aria-label="Expand all" title="Expand every row">
            Expand
          </Button>
          <Button kind="ghost" onClick={() => setExpanded(new Set())} aria-label="Collapse all" title="Collapse every row">
            Collapse
          </Button>
        </span>
      </div>
      <div className="flex flex-wrap gap-x-3 border-b border-line bg-soft px-4 py-1.5 text-[11.5px] text-muted">
        <span>
          {visibleEvents.length} of {plural(data.events.length, "event")}{filter.query.trim() || filter.qa !== "any" ? " match" : ""} · oldest first
        </span>
        <span>
          QA:{" "}
          {rules.state === "ok" ? (
            <>
              {rules.data.stored ? `rules rev ${rules.data.revision}` : "default rules"} · <span className={qaTotals.fail ? "font-medium text-error" : ""}>{qaTotals.fail} failed</span> ·{" "}
              <span className={qaTotals.warning ? "font-medium text-warn" : ""}>{plural(qaTotals.warning, "possible duplicate")} (heuristic)</span> · {qaTotals.not_checkable} not checkable · {plural(qaTotals.events, "event")} with
              findings
            </>
          ) : rules.state === "error" ? (
            <span className="text-error">rules could not be read: {rules.message}</span>
          ) : (
            "reading rules…"
          )}{" "}
          <a href={href.rules(s.app_identifier)} className="text-accent-ink hover:underline">
            Edit rules →
          </a>
        </span>
      </div>
      {items.length === 0 ? (
        <p className="p-6 text-center text-muted">{data.events.length === 0 ? "This session has no events." : "Nothing matches the search."}</p>
      ) : (
        <ol ref={listRef} className="nx-scroll min-h-0 flex-1 overflow-y-auto" aria-label="Session timeline">
          {items.map((it) => (
            <li key={it.key} className="border-b border-line [contain-intrinsic-size:auto_30px] [content-visibility:auto]">
              <Row
                item={it}
                expanded={expanded.has(it.key)}
                onToggle={() => toggle(it.key)}
                selected={it.kind === "event" && it.event.id === selected}
                onSelect={onSelect}
                query={filter.query}
                qa={it.kind === "event" ? qa.get(it.event.id) : undefined}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
  return (
    <>
      <PageIntro
        page="Sessions"
        title={<span className="font-mono tracking-[-1.2px] break-all">{s.app_identifier}</span>}
        description={`Session timeline · ${s.device_model ?? s.device_id} · oldest first, by device time`}
        actions={
          <>
            <a href={href.sessions()} className="text-[13px] font-medium text-accent-ink hover:underline">
              ← All sessions
            </a>
            <SaveRunButton session={s} active={active} size="md" />
            <TestSequenceMenu app={s.app_identifier} sessionId={s.id} size="md" />
            <ReportLink sessionId={s.id} capturing={active} size="md" />
            <Button size="md" icon="download" onClick={exportCsv} disabled={visibleEvents.length === 0} title="One row per event parameter; the events listed now">
              Export CSV ({visibleEvents.length})…
            </Button>
            <Button size="md" icon="download" onClick={() => setExporting({ kind: "session", sessionId: s.id })} title="Everything stored for this session, re-importable">
              Export session JSON…
            </Button>
          </>
        }
      />
      <SessionHeader session={s} active={active} onReload={onReload} details={details} onToggleDetails={toggleDetails} />
      <div
        ref={boxRef}
        style={boxHeight ? { height: boxHeight } : undefined}
        className="h-[clamp(400px,calc(100vh-280px),1100px)] overflow-hidden rounded-xl border border-line bg-surface shadow-card"
      >
        <SplitView name="timeline" sideLabel="Event inspector" main={main} side={side(filter.query)} />
      </div>
      {exporting && <ExportDialog source={exporting} onClose={closeExport} />}
    </>
  );
}

/** Layout preference: whether the session's full details grid is open (Milestone 11). */
const DETAILS_KEY = "sessionDetails";
/** The timeline box: at least this tall, at most 1100 px, else it fills the window below its top. */
const BOX_MIN = 400;
const BOX_MAX = 1100;
/** The page's bottom padding (pb-8): the box ends there, so the page itself does not scroll. */
const BOX_BOTTOM_GAP = 32;

/**
 * Milestone 11: height that makes the box end at the bottom of the window,
 * measured from where the box starts in the scrolling page, so the list gets
 * every pixel left under the header without scrolling the page. Re-measured on
 * resize, and when anything above the box changes height (Details, banners).
 */
function useFillHeight(ref: RefObject<HTMLDivElement | null>, dep: unknown): number | null {
  const [h, setH] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const scroller = el?.closest("main");
    if (!el || !scroller) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setH(Math.round(Math.min(BOX_MAX, Math.max(BOX_MIN, scroller.clientHeight - top - BOX_BOTTOM_GAP))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [ref, dep]);
  return h;
}

function SessionHeader(props: { session: SessionDetail; active: boolean; onReload: () => void; details: boolean; onToggleDetails: () => void }) {
  const { session: s, active, onReload, details, onToggleDetails } = props;
  const gridId = useId();
  const badges = (
    <>
      <Badge tone={statusTone(s.status)} title={s.end_reason ?? undefined}>
        {s.status}
      </Badge>
      {s.imported_at && (
        <Badge tone="info" title={`Imported ${s.imported_at}`}>
          imported
        </Badge>
      )}
      <RunBadge run={s.saved_run} />
      {(s.saved_event_count ?? 0) > 0 && (
        <Badge tone="neutral" title="Events in this session that are saved">
          <Icon name="bookmark" size={11} /> {s.saved_event_count} saved
        </Badge>
      )}
      {active && (
        <>
          <Badge tone="live">capturing: this is a snapshot</Badge>
          <Button icon="refresh" onClick={onReload}>
            Refresh
          </Button>
        </>
      )}
      <Button kind="ghost" onClick={onToggleDetails} aria-expanded={details} aria-controls={details ? gridId : undefined} title={details ? "Hide the session's details" : "Show every detail of this session"}>
        {details ? "Hide details ▴" : "Details ▾"}
      </Button>
    </>
  );
  if (!details) {
    // Milestone 11: one line, so the timeline keeps the room (the full grid is one click away, and remembered).
    return (
      <section aria-label="Session summary" className="mb-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-line bg-surface px-4 py-2 shadow-card">
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[7px] bg-accent-soft text-accent-ink" aria-hidden>
          <Icon name="layers" size={15} />
        </span>
        <span className="max-w-[19ch] min-w-0 truncate font-mono text-[13px] text-ink" title={s.id}>
          {s.id}
        </span>
        <dl className="m-0 flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-sub">
          {summaryParts(s).map((p) => (
            <div key={p.label} className="flex min-w-0 items-center gap-2.5 before:text-muted before:content-['·'] first:before:content-none">
              <dt className="sr-only">{p.label}</dt>
              <dd className="m-0 whitespace-nowrap" title={p.title}>
                {p.text}
              </dd>
            </div>
          ))}
        </dl>
        <span className="flex flex-wrap items-center gap-2">
          {badges}
        </span>
      </section>
    );
  }
  return <SessionDetails session={s} badges={badges} gridId={gridId} />;
}

function SessionDetails({ session: s, badges, gridId }: { session: SessionDetail; badges: ReactNode; gridId: string }) {
  const duration = durationText(s.started_at, s.ended_at);
  const pauses = s.pauses ?? [];
  const d = s.ended_at ? captureDuration(s.started_at, s.ended_at, pauses, Date.parse(s.ended_at)) : null;
  const facts: Array<[string, ReactNode, string?]> = [
    ["Device", <span key="device">{s.device_model ?? "unknown model"} · {s.platform} {s.device_os_version ?? ""} · <span className="font-mono">{s.device_id}</span></span>],
    ["App version", s.app_version ? `${s.app_version}${s.app_version_code ? ` (${s.app_version_code})` : ""}` : "unknown"],
    ["Capture start", formatLocal(s.started_at), s.started_at],
    ["Capture end", <span key="end">{formatLocal(s.ended_at)}{duration ? ` (${duration})` : ""}</span>, s.ended_at ?? undefined],
    ["Captured time", d ? `${formatDuration(d.activeMs)}${d.pausedMs > 0 ? ` (${formatDuration(d.pausedMs)} paused)` : ""}` : "—", "Duration excluding pauses"],
    ["Pauses", pauses.length === 0 ? "none" : `${pauses.length}`],
    ["Counts", `${plural(s.event_count, "event")} · ${s.rejected_count} rejected · ${plural(s.diagnostic_count, "diagnostic")} · ${plural(s.raw_count, "raw line")}`],
    ["Parser", <span key="parser" className="font-mono">{s.parser_version}</span>],
    ["End reason", <span key="reason" className="font-mono break-all">{s.end_reason ?? "—"}</span>],
  ];
  return (
    <Card className="mb-4" title={<span className="font-mono text-[14px] font-medium tracking-normal">{s.id}</span>} icon="layers" actions={badges}>
      <div id={gridId}>
        <dl className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-x-6 gap-y-2 text-[12.5px]">
          {facts.map(([k, v, t]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[11px] font-semibold text-muted">{k}</dt>
              <dd className="m-0 break-words text-ink" title={t}>
                {v}
              </dd>
            </div>
          ))}
          <div className="col-span-full min-w-0">
            <dt className="text-[11px] font-semibold text-muted">Collector</dt>
            <dd className="m-0 font-mono text-[11px] break-all text-sub">{s.collector_command.join(" ")}</dd>
          </div>
        </dl>
        <p className="mt-3 text-[11.5px] text-muted">
          A session here is one local capture, not a GA4 session. GA4&apos;s own session id appears only where the app logged it (e.g. a ga_session_id parameter).
        </p>
      </div>
    </Card>
  );
}

function Row(props: { item: TimelineItem; expanded: boolean; onToggle: () => void; selected: boolean; onSelect: (id: string) => void; query: string; qa?: readonly QaResult[] }) {
  const { item: it, expanded, onToggle, selected, onSelect, query, qa } = props;
  const chevron = (
    <button type="button" onClick={(e) => (e.stopPropagation(), onToggle())} aria-expanded={expanded} aria-label={expanded ? "Collapse" : "Expand"} className="w-4 text-muted hover:text-ink">
      {expanded ? "▾" : "▸"}
    </button>
  );
  if (it.kind === "event") {
    const e = it.event;
    const hits = query.trim() ? new Set(matchingParams(e, query)) : null;
    const open = expanded || (hits !== null && hits.size > 0);
    return (
      <div data-event-id={e.id} className={selected ? "bg-selected" : "hover:bg-hover"}>
        <div className="flex cursor-default items-center gap-2 px-3 py-1 text-[12.5px]" onClick={() => onSelect(e.id)}>
          {chevron}
          <span className="w-24 shrink-0 font-mono text-sub tabular-nums" title={e.timestamps.deviceText}>
            {deviceTime(e)}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-ink">{e.eventName}</span>
          <SavedMark eventId={e.id} />
          <span className="text-[11px] text-muted tabular-nums">{e.parameters.length} params</span>
          {e.warnings.length > 0 && (
            <Badge tone="warn" title={e.warnings.join("\n")}>
              ⚠ {e.warnings.length}
            </Badge>
          )}
          {e.capture.confidence !== "high" && <Badge tone="warn">{e.capture.confidence}</Badge>}
          {e.capture.typedFromRawRecordIds && <Badge tone="info">typed</Badge>}
          <QaRowBadges results={qa} />
        </div>
        {open && qa && qa.some((r) => r.status === "fail" || r.status === "warning") && (
          <ul className="flex flex-col gap-0.5 pr-3 pb-1 pl-[8.5rem] text-[11.5px]" aria-label="QA findings">
            {sortForDisplay(qa)
              .filter((r) => r.status === "fail" || r.status === "warning")
              .map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-1.5">
                  <QaStatusBadge status={r.status} />
                  <span className="text-sub">{checkLabel(r)}</span>
                  <span className="font-mono text-ink">{targetText(r)}</span>
                  <span className="text-sub">— {r.message}</span>
                  <span className="font-mono text-[10.5px] text-muted" title={r.rulePath}>
                    ({r.ruleLabel})
                  </span>
                </li>
              ))}
          </ul>
        )}
        {open && (
          <dl className="grid grid-cols-[minmax(0,14rem)_1fr_auto] gap-x-3 pr-3 pb-1.5 pl-[8.5rem] font-mono text-[11.5px]">
            {e.parameters.length === 0 && <dd className="col-span-3 text-muted">no parameters</dd>}
            {e.parameters.map((p, i) => (
              <div key={i} className={`contents ${hits?.has(i) ? "[&>*]:bg-warn-soft" : ""}`}>
                <dt className="truncate text-sub" title={p.shortName ? `${p.name} (${p.shortName})` : p.name}>
                  {p.name}
                </dt>
                <dd className="break-all whitespace-pre-wrap text-ink">{p.rawValue}</dd>
                <dd className="text-right text-[10.5px] text-muted">{p.type}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    );
  }
  if (it.kind === "pause") return <PauseBand pause={it.pause} />;
  if (it.kind === "rejected") {
    const r = it.rejected;
    return (
      <div className="bg-error-soft">
        <div className="flex items-center gap-2 px-3 py-1 text-[12.5px]">
          {chevron}
          <span className="w-24 shrink-0 font-mono text-sub tabular-nums" title={r.device_timestamp ?? "no device time"}>
            {r.device_timestamp ? r.device_timestamp.slice(11, 23) : "—"}
          </span>
          <Badge tone="error" title="The SDK refused this event; it was not logged">
            rejected by SDK
          </Badge>
          <span className="min-w-0 flex-1 truncate font-mono text-error">{r.event_name}</span>
        </div>
        {expanded ? (
          <div className="pr-3 pb-1.5 pl-[8.5rem] text-[12px]">
            <p className="text-error">{r.reason}</p>
            {r.evidence.map((l) => (
              <p key={l.rawRecordId} className="mt-1 font-mono text-[11px] break-all whitespace-pre-wrap text-sub">
                #{l.rawRecordId} {l.rawText}
              </p>
            ))}
          </div>
        ) : (
          <p className="truncate pr-3 pb-1 pl-[8.5rem] text-[11.5px] text-error">{r.reason}</p>
        )}
      </div>
    );
  }
  return (
    <div className="px-3 py-1 pl-[2.25rem]" title={it.afterEventId ? "Placed after the event whose raw lines precede the diagnostic's raw lines" : "Raw lines before the first event"}>
      <DiagnosticLine d={it.diagnostic} expanded={expanded} onToggle={onToggle} />
    </div>
  );
}

function DiagnosticLine({ d, expanded = true, onToggle }: { d: SessionDiagnostic; expanded?: boolean; onToggle?: () => void }) {
  const tone = d.severity === "error" ? "error" : d.severity === "warning" ? "warn" : "neutral";
  return (
    <div className="flex items-start gap-2 text-[12px]">
      {onToggle && (
        <button type="button" onClick={onToggle} aria-expanded={expanded} className="w-4 text-muted hover:text-ink">
          {expanded ? "▾" : "▸"}
        </button>
      )}
      <Badge tone={tone}>
        {d.source} {d.severity}
      </Badge>
      <span className="font-mono text-sub">{d.code}</span>
      <span className={`min-w-0 flex-1 text-ink ${expanded ? "break-words" : "truncate"}`}>{d.message}</span>
      {d.rawRecordIds.length > 0 && <span className="font-mono text-[10.5px] text-muted">raw #{d.rawRecordIds.join(", #")}</span>}
    </div>
  );
}

/** A pause of the capture: a labelled gap. Nothing logged inside it was captured. */
function PauseBand({ pause: p }: { pause: NonNullable<SessionDetail["pauses"]>[number] }) {
  const end = p.endedAt;
  const d = end ? captureDuration(p.startedAt, end, [], Date.parse(end)).totalMs : null;
  const t = (iso: string) => {
    const x = new Date(iso);
    return Number.isNaN(x.getTime()) ? iso : x.toLocaleTimeString();
  };
  const how = p.endReason === "resumed" ? "resumed" : p.endReason === "stopped" ? "stopped while paused" : p.endReason === "agent_exited_without_stopping" ? "agent exited while paused" : "still paused";
  return (
    <div
      role="note"
      aria-label={`Capture paused${d !== null ? ` for ${formatDuration(d)}` : ""}`}
      className="flex items-center gap-2 border-y border-dashed border-info-line bg-[repeating-linear-gradient(135deg,var(--nx-info-soft)_0_8px,transparent_8px_16px)] px-4 py-2 text-[12px] text-info"
    >
      <Icon name="pause" size={13} />
      <strong className="font-semibold">Paused{d !== null ? ` ${formatDuration(d)}` : ""}</strong>
      <span className="text-ink">
        {t(p.startedAt)} – {end ? t(end) : "…"} (host clock) · {how}
      </span>
      <span className="ml-auto text-[11px] text-sub">Nothing logged while paused was captured.</span>
    </div>
  );
}
