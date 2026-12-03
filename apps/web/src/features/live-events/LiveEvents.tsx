import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useActions, useApp } from "../../app/context.tsx";
import { activeCaptureFor } from "../../app/state.ts";
import { CaptureBadge } from "../../app/App.tsx";
import { Badge, Button, Kbd } from "../../components/ui.tsx";
import { createStore } from "../../lib/store.ts";
import { SplitView } from "../../components/SplitView.tsx";
import { href } from "../../app/route.ts";
import { Inspector } from "../inspector/Inspector.tsx";
import { findingsFor, QA_FILTER_LABELS, QA_FILTERS, totals, type QaFilter } from "../qa/model.ts";
import { QaRowBadges, type EventQaState } from "../qa/QaViews.tsx";
import { useRules } from "../qa/useRules.ts";
import { eventNameCounts, filterIds, isFiltering, isTyped, noFilters, STATUS_FILTERS, STATUS_LABELS, type StatusFilter, type StreamFilters } from "./filters.ts";
import { deviceTime } from "./format.ts";
import { displayedIds, pendingWhilePaused } from "./stream.ts";
import { VirtualList } from "./VirtualList.tsx";

/** Filters outlive the page component, so switching to Devices and back keeps them. */
const filterStore = createStore<StreamFilters>(noFilters);
const ROW_HEIGHT = 28;
/** List columns, by the list's own width (the inspector beside it is resizable); the Device column only shows when there is room. */
const COLS = "grid-cols-[88px_minmax(7rem,3fr)_60px_minmax(0,2fr)] @4xl:grid-cols-[96px_minmax(10rem,3fr)_64px_minmax(0,2fr)_130px]";

export function LiveEvents() {
  const actions = useActions();
  const stream = useApp((s) => s.stream);
  const selectedEventId = useApp((s) => s.selectedEventId);
  const capture = useApp((s) => s.capture);
  const deviceId = useApp((s) => s.selectedDeviceId);
  const connection = useApp((s) => s.connection);
  const filters = useSyncExternalStore(filterStore.subscribe, filterStore.get);
  const setFilters = (f: Partial<StreamFilters>) => filterStore.set((x) => ({ ...x, ...f }));
  const searchRef = useRef<HTMLInputElement>(null);
  const active = activeCaptureFor(capture, deviceId);

  // QA: the rules of the app this session captures, applied to every loaded event of the session.
  const app = useMemo(() => stream.byId.values().next().value?.app.packageName ?? (active?.packageName ?? null), [stream.byId, active?.packageName]);
  const rules = useRules(app);
  const ruleSet = rules.state === "ok" ? rules.data.ruleSet : null;
  const qa = useMemo(() => findingsFor(stream.byId.values(), ruleSet), [stream.byId, ruleSet]);
  const qaTotals = useMemo(() => totals(qa), [qa]);

  const shown = useMemo(() => displayedIds(stream), [stream]);
  const ids = useMemo(() => filterIds(shown, stream.byId, filters, qa), [shown, stream.byId, filters, qa]);
  const names = useMemo(() => eventNameCounts(stream.byId), [stream.byId]);
  const pending = useMemo(() => pendingWhilePaused(stream), [stream]);
  const selected = selectedEventId ? (stream.byId.get(selectedEventId) ?? null) : null;

  // Keyboard: "/" focuses search, "p" pauses/resumes (when not typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA");
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "p") {
        if (stream.paused) actions.resumeDisplay();
        else actions.pauseDisplay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions, stream.paused]);

  const renderRow = useCallback(
    (id: string, isSelected: boolean) => {
      const e = stream.byId.get(id);
      if (!e) return null;
      const typed = isTyped(e);
      return (
        <div
          className={`grid h-full cursor-default ${COLS} items-center gap-3 border-b border-neutral-900 px-3 text-[12.5px] ${
            isSelected ? "bg-sky-900/40" : "hover:bg-neutral-800/50"
          }`}
        >
          <span className="font-mono text-neutral-400 tabular-nums">{deviceTime(e)}</span>
          <span className="truncate font-mono text-neutral-100" title={e.eventName}>
            {e.eventName}
          </span>
          <span className="text-right whitespace-nowrap text-neutral-400 tabular-nums" title={`${e.parameters.length} parameters`}>
            {e.parameters.length} params
          </span>
          <span className="flex min-w-0 items-center gap-1 overflow-hidden">
            {e.warnings.length > 0 && (
              <Badge tone="warn" title={e.warnings.join("\n")}>
                ⚠ {e.warnings.length} warning{e.warnings.length === 1 ? "" : "s"}
              </Badge>
            )}
            {typed && <Badge tone="info" title="Parameter types applied from an upload batch dump">typed</Badge>}
            <QaRowBadges results={qa.get(id)} />
          </span>
          <span className="hidden truncate text-[11px] text-neutral-500 @4xl:block" title={`${e.device.model ?? e.device.id} · ${e.app.packageName}`}>
            {e.platform} · {e.device.model ?? e.device.id}
          </span>
        </div>
      );
    },
    [stream.byId, qa],
  );

  const main = (
      <>
        <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 bg-neutral-900/50 px-3 py-2">
          <div className="relative">
            <input
              ref={searchRef}
              value={filters.search}
              onChange={(e) => setFilters({ search: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setFilters({ search: "" });
                  e.currentTarget.blur();
                }
              }}
              placeholder="Search event name"
              aria-label="Search event name"
              spellCheck={false}
              className="w-56 rounded border border-neutral-700 bg-neutral-950 py-1 pr-7 pl-2 font-mono text-[12px] placeholder:text-neutral-600"
            />
            <span className="pointer-events-none absolute top-1.5 right-1.5">
              <Kbd>/</Kbd>
            </span>
          </div>
          <select
            value={filters.eventName ?? ""}
            onChange={(e) => setFilters({ eventName: e.target.value || null })}
            aria-label="Filter by event name"
            className="max-w-48 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-[12px]"
          >
            <option value="">All event names</option>
            {names.map((n) => (
              <option key={n.name} value={n.name}>
                {n.name} ({n.count})
              </option>
            ))}
          </select>
          <select
            value={filters.status}
            onChange={(e) => setFilters({ status: e.target.value as StatusFilter })}
            aria-label="Filter by capture status"
            className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-[12px]"
          >
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <select
            value={filters.qa}
            onChange={(e) => setFilters({ qa: e.target.value as QaFilter })}
            aria-label="Filter by QA result"
            className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-[12px]"
          >
            {QA_FILTERS.map((q) => (
              <option key={q} value={q}>
                {QA_FILTER_LABELS[q]}
              </option>
            ))}
          </select>
          {isFiltering(filters) && (
            <Button kind="ghost" onClick={() => filterStore.set(noFilters)}>
              Reset filters
            </Button>
          )}
          <div className="ml-auto flex items-center gap-2">
            {stream.paused ? (
              <Button kind="primary" onClick={actions.resumeDisplay} title="Resume the display (p)">
                ▶ Resume{pending > 0 ? ` (${pending} new)` : ""}
              </Button>
            ) : (
              <Button onClick={actions.pauseDisplay} title="Freeze the display; capture keeps running (p)">
                ❚❚ Pause display
              </Button>
            )}
            <Button onClick={actions.clearVisible} disabled={shown.length === 0} title="Hide the events listed now. Nothing is deleted.">
              Clear visible
            </Button>
            {stream.hidden.size > 0 && (
              <Button kind="ghost" onClick={actions.restoreCleared}>
                Show {stream.hidden.size} cleared
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 border-b border-neutral-800 px-3 py-1 text-[11px] text-neutral-500">
          <span>
            {active ? <CaptureBadge state={active.state} /> : <Badge>not capturing</Badge>}
          </span>
          {stream.paused && <Badge tone="warn">display paused: capture continues{pending > 0 ? `, ${pending} new events waiting` : ""}</Badge>}
          <span>
            Showing {ids.length}
            {ids.length !== shown.length ? ` of ${shown.length}` : ""} event{ids.length === 1 ? "" : "s"}
            {stream.hidden.size > 0 ? ` · ${stream.hidden.size} cleared from view` : ""}
          </span>
          {stream.sessionId && (
            <a href={href.session(stream.sessionId)} className="ml-auto font-mono hover:text-sky-400" title="Open this session in the timeline">
              {stream.sessionId}
            </a>
          )}
        </div>
        {app && (
          <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 px-3 py-1 text-[11px] text-neutral-500">
            <span>QA:</span>
            {rules.state === "ok" ? (
              <>
                <span>
                  {rules.data.stored ? `rules rev ${rules.data.revision}` : "default rules (duplicate heuristic only)"} for <span className="font-mono">{app}</span>
                </span>
                <span className={qaTotals.fail ? "text-red-300" : ""}>{qaTotals.fail} failed</span>
                <span className={qaTotals.warning ? "text-amber-300" : ""}>{qaTotals.warning} possible duplicate (heuristic)</span>
                <span>{qaTotals.not_checkable} not checkable</span>
              </>
            ) : rules.state === "error" ? (
              <span className="text-red-300">rules could not be read: {rules.message}</span>
            ) : (
              <span>reading rules…</span>
            )}
            <a href={href.rules(app)} className="text-sky-400 hover:underline">
              Edit rules →
            </a>
            {stream.notLoaded > 0 && <span title="Duplicates are looked for among the loaded events only">checked over the {stream.byId.size} loaded events; the timeline checks all of them</span>}
          </div>
        )}
        {stream.notLoaded > 0 && stream.sessionId && (
          <div className="border-b border-neutral-800 bg-neutral-900 px-3 py-1 text-[11px] text-neutral-400">
            {stream.notLoaded} older events of this session are stored but not loaded here.{" "}
            <a href={href.session(stream.sessionId)} className="text-sky-400 hover:underline">
              Open the full session in the timeline →
            </a>
          </div>
        )}

        <div className={`grid ${COLS} gap-3 border-b border-neutral-800 px-3 py-1 text-[11px] font-semibold tracking-wider text-neutral-500 uppercase`}>
          <span title="Device clock, as logged">Device time</span>
          <span>Event</span>
          <span className="text-right">Params</span>
          <span>Status · QA</span>
          <span className="hidden @4xl:block">Device</span>
        </div>

        {ids.length === 0 ? (
          <EmptyState hasSession={!!stream.sessionId} anyShown={shown.length > 0} cleared={stream.hidden.size > 0} live={connection.kind === "live"} capturing={!!active} />
        ) : (
          <VirtualList ids={ids} rowHeight={ROW_HEIGHT} selectedId={selectedEventId} onSelect={actions.selectEvent} renderRow={renderRow} label="Captured events, newest first" />
        )}
      </>
  );
  const selectedQa: EventQaState | undefined = !selected
    ? undefined
    : rules.state === "ok"
      ? {
          state: "ok",
          results: qa.get(selected.id) ?? [],
          rules: { appIdentifier: rules.data.ruleSet.appIdentifier, stored: rules.data.stored, revision: rules.data.revision },
          note: stream.notLoaded > 0 ? `Computed over the ${stream.byId.size} events loaded here; duplicates among older events are found in the timeline.` : undefined,
        }
      : rules.state === "error"
        ? { state: "error", message: rules.message }
        : { state: "loading" };
  return (
    <SplitView
      name="live"
      sideLabel="Event inspector"
      main={main}
      side={<Inspector eventId={selected ? selected.id : null} liveEvent={selected} qa={selectedQa} onSelectEvent={actions.selectEvent} />}
    />
  );
}

function EmptyState(props: { hasSession: boolean; anyShown: boolean; cleared: boolean; live: boolean; capturing: boolean }) {
  const { hasSession, anyShown, cleared, live, capturing } = props;
  let text: string;
  if (anyShown) text = "No events match the search or filters.";
  else if (cleared) text = "View cleared. New events appear here; cleared ones are still stored (Show cleared brings them back).";
  else if (!live && !hasSession) text = "Waiting for the agent…";
  else if (!hasSession) text = "No capture yet. Start one in Devices.";
  else if (capturing) text = "Capture is running. Use the app on the phone; its events appear here as they are logged.";
  else text = "No events to show for this session.";
  return (
    <div className="flex flex-1 items-center justify-center p-6 text-center text-neutral-500">
      <div>
        <p>{text}</p>
        {!hasSession && (
          <a href="#/devices" className="mt-2 inline-block text-sky-400 hover:underline">
            Go to Devices →
          </a>
        )}
      </div>
    </div>
  );
}
