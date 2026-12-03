/**
 * Session Timeline (spec §6D): one stored capture session, oldest first by
 * device time, with rejected events and diagnostics in context, search, and
 * the Event Inspector beside it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NormalizedEvent, QaResult, RejectedEvent, SessionDetail, SessionDiagnostic } from "@ga4md/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { SplitView } from "../../components/SplitView.tsx";
import { Badge, Button, Kbd } from "../../components/ui.tsx";
import { ExportDialog } from "../export/ExportDialog.tsx";
import { Inspector } from "../inspector/Inspector.tsx";
import { deviceTime } from "../live-events/format.ts";
import { formatLocal, isSessionActive, statusTone } from "./history.ts";
import { checkLabel, findingsFor, QA_FILTER_LABELS, QA_FILTERS, sortForDisplay, targetText, totals, type QaFilter } from "../qa/model.ts";
import { QaRowBadges, QaStatusBadge, type EventQaState } from "../qa/QaViews.tsx";
import { useRules, type RulesLoad } from "../qa/useRules.ts";
import { buildTimeline, defaultTimelineFilter, durationText, eventsOf, filterTimeline, loadAllEvents, matchingParams, type TimelineFilter, type TimelineItem } from "./timeline.ts";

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
      <div className="p-6 text-neutral-500">
        Loading session…{load.total !== null ? ` ${load.loaded} of ${load.total} events` : ""}
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <div className="p-6">
        <p role="alert" className="text-red-300">
          {load.notFound ? "This session is not in the local history (it may have been deleted)." : `Could not read the session: ${load.message}`}
        </p>
        <a href={href.sessions()} className="mt-2 inline-block text-sky-400 hover:underline">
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
  return (
    <SplitView
      name="timeline"
      sideLabel="Event inspector"
      main={<TimelineMain data={data} selected={selected} onSelect={onSelect} onReload={onReload} qa={qa} rules={rules} />}
      side={<Inspector eventId={selected} liveEvent={selectedEvent} qa={selectedQa} onSelectEvent={onSelect} />}
    />
  );
}

function TimelineMain(props: {
  data: Data;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onReload: () => void;
  qa: ReadonlyMap<string, QaResult[]>;
  rules: RulesLoad;
}) {
  const { data, selected, onSelect, onReload, qa, rules } = props;
  const capture = useApp((s) => s.capture);
  const [filter, setFilter] = useState<TimelineFilter>(defaultTimelineFilter);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState<
    { kind: "session"; sessionId: string } | { kind: "csv"; sessionId: string; events: readonly NormalizedEvent[]; filtered: boolean } | null
  >(null);
  const closeExport = useCallback(() => setExporting(null), []);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const timeline = useMemo(() => buildTimeline(data.events, data.rejected, data.diagnostics), [data]);
  const items = useMemo(() => filterTimeline(timeline.items, filter, qa), [timeline, filter, qa]);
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

  return (
    <>
      <SessionHeader session={s} active={active} onReload={onReload} />
      {timeline.sessionDiagnostics.length > 0 && filter.showDiagnostics && (
        <section className="border-b border-neutral-800 px-4 py-2" aria-label="Session diagnostics">
          <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Session diagnostics (no raw line)</h3>
          <ul className="flex flex-col gap-1">
            {timeline.sessionDiagnostics.map((d) => (
              <li key={d.id}>
                <DiagnosticLine d={d} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 bg-neutral-900/50 px-3 py-2">
        <div className="relative">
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
            className="w-72 rounded border border-neutral-700 bg-neutral-950 py-1 pr-7 pl-2 font-mono text-[12px] placeholder:text-neutral-600"
          />
          <span className="pointer-events-none absolute top-1.5 right-1.5">
            <Kbd>/</Kbd>
          </span>
        </div>
        <label className="flex items-center gap-1 text-[12px] text-neutral-400">
          <input type="checkbox" checked={filter.showRejected} onChange={(e) => setFilter((f) => ({ ...f, showRejected: e.target.checked }))} />
          rejected ({data.rejected.length})
        </label>
        <label className="flex items-center gap-1 text-[12px] text-neutral-400">
          <input type="checkbox" checked={filter.showDiagnostics} onChange={(e) => setFilter((f) => ({ ...f, showDiagnostics: e.target.checked }))} />
          diagnostics ({data.diagnostics.length})
        </label>
        <select
          value={filter.qa}
          onChange={(e) => setFilter((f) => ({ ...f, qa: e.target.value as QaFilter }))}
          aria-label="Filter by QA result"
          className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-[12px]"
        >
          {QA_FILTERS.map((q) => (
            <option key={q} value={q}>
              {QA_FILTER_LABELS[q]}
            </option>
          ))}
        </select>
        <Button kind="ghost" onClick={() => setExpanded(new Set(items.map((i) => i.key)))}>
          Expand all
        </Button>
        <Button kind="ghost" onClick={() => setExpanded(new Set())}>
          Collapse all
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Button onClick={exportCsv} disabled={visibleEvents.length === 0} title="One row per event parameter; the events listed now">
            Export CSV ({visibleEvents.length})…
          </Button>
          <Button onClick={() => setExporting({ kind: "session", sessionId: s.id })} title="Everything stored for this session, re-importable">
            Export session JSON…
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-3 border-b border-neutral-800 px-3 py-1 text-[11px] text-neutral-500">
        <span>
          {visibleEvents.length} of {data.events.length} events{filter.query.trim() || filter.qa !== "any" ? " match" : ""} · oldest first, by device time
        </span>
        <span>
          QA:{" "}
          {rules.state === "ok" ? (
            <>
              {rules.data.stored ? `rules rev ${rules.data.revision}` : "default rules"} · <span className={qaTotals.fail ? "text-red-300" : ""}>{qaTotals.fail} failed</span> ·{" "}
              <span className={qaTotals.warning ? "text-amber-300" : ""}>{qaTotals.warning} possible duplicate (heuristic)</span> · {qaTotals.not_checkable} not checkable · {qaTotals.events} events with
              findings
            </>
          ) : rules.state === "error" ? (
            <span className="text-red-300">rules could not be read: {rules.message}</span>
          ) : (
            "reading rules…"
          )}{" "}
          <a href={href.rules(s.app_identifier)} className="text-sky-400 hover:underline">
            Edit rules →
          </a>
        </span>
      </div>
      {items.length === 0 ? (
        <p className="p-6 text-center text-neutral-500">{data.events.length === 0 ? "This session has no events." : "Nothing matches the search."}</p>
      ) : (
        <ol ref={listRef} className="min-h-0 flex-1 overflow-y-auto" aria-label="Session timeline">
          {items.map((it) => (
            <li key={it.key} className="border-b border-neutral-900 [contain-intrinsic-size:auto_30px] [content-visibility:auto]">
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
      {exporting && <ExportDialog source={exporting} onClose={closeExport} />}
    </>
  );
}

function SessionHeader({ session: s, active, onReload }: { session: SessionDetail; active: boolean; onReload: () => void }) {
  const duration = durationText(s.started_at, s.ended_at);
  return (
    <header className="border-b border-neutral-800 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <a href={href.sessions()} className="text-[12px] text-sky-400 hover:underline">
          ← Sessions
        </a>
        <h1 className="font-mono text-[14px] text-neutral-100">{s.app_identifier}</h1>
        <span className="text-neutral-500">{s.app_version ?? "version unknown"}</span>
        <Badge tone={statusTone(s.status)} title={s.end_reason ?? undefined}>
          {s.status}
        </Badge>
        {s.imported_at && (
          <Badge tone="info" title={`Imported ${s.imported_at}`}>
            imported
          </Badge>
        )}
        {active && (
          <>
            <Badge tone="live">capturing: this is a snapshot</Badge>
            <Button onClick={onReload}>Refresh</Button>
          </>
        )}
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr_auto_1fr] gap-x-4 gap-y-0.5 text-[12px]">
        <dt className="text-neutral-500">Device</dt>
        <dd>
          {s.device_model ?? "unknown model"} · {s.platform} {s.device_os_version ?? ""} · <span className="font-mono">{s.device_id}</span>
        </dd>
        <dt className="text-neutral-500">Capture start</dt>
        <dd title={s.started_at}>{formatLocal(s.started_at)}</dd>
        <dt className="text-neutral-500">Counts</dt>
        <dd>
          {s.event_count} events · {s.rejected_count} rejected · {s.diagnostic_count} diagnostics · {s.raw_count} raw lines
        </dd>
        <dt className="text-neutral-500">Capture end</dt>
        <dd title={s.ended_at ?? undefined}>
          {formatLocal(s.ended_at)}
          {duration ? ` (${duration})` : ""}
        </dd>
        <dt className="text-neutral-500">Parser</dt>
        <dd className="font-mono">{s.parser_version}</dd>
        <dt className="text-neutral-500">End reason</dt>
        <dd className="font-mono break-all">{s.end_reason ?? "—"}</dd>
        <dt className="text-neutral-500">Collector</dt>
        <dd className="col-span-3 font-mono text-[11px] break-all text-neutral-400">{s.collector_command.join(" ")}</dd>
      </dl>
      <p className="mt-2 text-[11px] text-neutral-600">
        A session here is one local capture, not a GA4 session. GA4&apos;s own session id appears only where the app logged it (e.g. a ga_session_id parameter).
      </p>
    </header>
  );
}

function Row(props: { item: TimelineItem; expanded: boolean; onToggle: () => void; selected: boolean; onSelect: (id: string) => void; query: string; qa?: readonly QaResult[] }) {
  const { item: it, expanded, onToggle, selected, onSelect, query, qa } = props;
  const chevron = (
    <button type="button" onClick={(e) => (e.stopPropagation(), onToggle())} aria-expanded={expanded} aria-label={expanded ? "Collapse" : "Expand"} className="w-4 text-neutral-500 hover:text-neutral-200">
      {expanded ? "▾" : "▸"}
    </button>
  );
  if (it.kind === "event") {
    const e = it.event;
    const hits = query.trim() ? new Set(matchingParams(e, query)) : null;
    const open = expanded || (hits !== null && hits.size > 0);
    return (
      <div data-event-id={e.id} className={selected ? "bg-sky-900/40" : "hover:bg-neutral-800/40"}>
        <div className="flex cursor-default items-center gap-2 px-3 py-1 text-[12.5px]" onClick={() => onSelect(e.id)}>
          {chevron}
          <span className="w-24 shrink-0 font-mono text-neutral-400 tabular-nums" title={e.timestamps.deviceText}>
            {deviceTime(e)}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-neutral-100">{e.eventName}</span>
          <span className="text-[11px] text-neutral-500 tabular-nums">{e.parameters.length} params</span>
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
                  <span className="text-neutral-400">{checkLabel(r)}</span>
                  <span className="font-mono text-neutral-300">{targetText(r)}</span>
                  <span className="text-neutral-400">— {r.message}</span>
                  <span className="font-mono text-[10.5px] text-neutral-600" title={r.rulePath}>
                    ({r.ruleLabel})
                  </span>
                </li>
              ))}
          </ul>
        )}
        {open && (
          <dl className="grid grid-cols-[minmax(0,14rem)_1fr_auto] gap-x-3 pr-3 pb-1.5 pl-[8.5rem] font-mono text-[11.5px]">
            {e.parameters.length === 0 && <dd className="col-span-3 text-neutral-500">no parameters</dd>}
            {e.parameters.map((p, i) => (
              <div key={i} className={`contents ${hits?.has(i) ? "[&>*]:bg-amber-900/30" : ""}`}>
                <dt className="truncate text-neutral-400" title={p.shortName ? `${p.name} (${p.shortName})` : p.name}>
                  {p.name}
                </dt>
                <dd className="break-all whitespace-pre-wrap text-neutral-200">{p.rawValue}</dd>
                <dd className="text-right text-[10.5px] text-neutral-500">{p.type}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    );
  }
  if (it.kind === "rejected") {
    const r = it.rejected;
    return (
      <div className="bg-red-950/20">
        <div className="flex items-center gap-2 px-3 py-1 text-[12.5px]">
          {chevron}
          <span className="w-24 shrink-0 font-mono text-neutral-400 tabular-nums" title={r.device_timestamp ?? "no device time"}>
            {r.device_timestamp ? r.device_timestamp.slice(11, 23) : "—"}
          </span>
          <Badge tone="error" title="The SDK refused this event; it was not logged">
            rejected by SDK
          </Badge>
          <span className="min-w-0 flex-1 truncate font-mono text-red-200">{r.event_name}</span>
        </div>
        {expanded ? (
          <div className="pr-3 pb-1.5 pl-[8.5rem] text-[12px]">
            <p className="text-red-200/90">{r.reason}</p>
            {r.evidence.map((l) => (
              <p key={l.rawRecordId} className="mt-1 font-mono text-[11px] break-all whitespace-pre-wrap text-neutral-400">
                #{l.rawRecordId} {l.rawText}
              </p>
            ))}
          </div>
        ) : (
          <p className="truncate pr-3 pb-1 pl-[8.5rem] text-[11.5px] text-red-200/70">{r.reason}</p>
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
        <button type="button" onClick={onToggle} aria-expanded={expanded} className="w-4 text-neutral-500 hover:text-neutral-200">
          {expanded ? "▾" : "▸"}
        </button>
      )}
      <Badge tone={tone}>
        {d.source} {d.severity}
      </Badge>
      <span className="font-mono text-neutral-400">{d.code}</span>
      <span className={`min-w-0 flex-1 text-neutral-300 ${expanded ? "break-words" : "truncate"}`}>{d.message}</span>
      {d.rawRecordIds.length > 0 && <span className="font-mono text-[10.5px] text-neutral-600">raw #{d.rawRecordIds.join(", #")}</span>}
    </div>
  );
}
