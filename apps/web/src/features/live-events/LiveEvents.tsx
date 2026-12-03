import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useActions, useApp } from "../../app/context.tsx";
import { activeCaptureFor } from "../../app/state.ts";
import { CaptureBadge } from "../../app/App.tsx";
import { Badge, Button, Kbd } from "../../components/ui.tsx";
import { createStore } from "../../lib/store.ts";
import { SplitView } from "../../components/SplitView.tsx";
import { href } from "../../app/route.ts";
import { Inspector } from "../inspector/Inspector.tsx";
import { eventNameCounts, filterIds, isFiltering, isTyped, noFilters, STATUS_FILTERS, STATUS_LABELS, type StatusFilter, type StreamFilters } from "./filters.ts";
import { deviceTime } from "./format.ts";
import { displayedIds, pendingWhilePaused } from "./stream.ts";
import { VirtualList } from "./VirtualList.tsx";

/** Filters outlive the page component, so switching to Devices and back keeps them. */
const filterStore = createStore<StreamFilters>(noFilters);
const ROW_HEIGHT = 28;
/** List columns, by the list's own width (the inspector beside it is resizable); the Device column only shows when there is room. */
const COLS = "grid-cols-[88px_minmax(0,1fr)_60px_136px] @4xl:grid-cols-[96px_minmax(0,1fr)_64px_150px_130px]";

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

  const shown = useMemo(() => displayedIds(stream), [stream]);
  const ids = useMemo(() => filterIds(shown, stream.byId, filters), [shown, stream.byId, filters]);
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
          <span className="text-right text-neutral-400 tabular-nums" title={`${e.parameters.length} parameters`}>
            {e.parameters.length} params
          </span>
          <span className="flex items-center gap-1">
            {e.warnings.length > 0 && (
              <Badge tone="warn" title={e.warnings.join("\n")}>
                ⚠ {e.warnings.length} warning{e.warnings.length === 1 ? "" : "s"}
              </Badge>
            )}
            {typed && <Badge tone="info" title="Parameter types applied from an upload batch dump">typed</Badge>}
          </span>
          <span className="hidden truncate text-[11px] text-neutral-500 @4xl:block" title={`${e.device.model ?? e.device.id} · ${e.app.packageName}`}>
            {e.platform} · {e.device.model ?? e.device.id}
          </span>
        </div>
      );
    },
    [stream.byId],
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
          <span>Parse status</span>
          <span className="hidden @4xl:block">Device</span>
        </div>

        {ids.length === 0 ? (
          <EmptyState hasSession={!!stream.sessionId} anyShown={shown.length > 0} cleared={stream.hidden.size > 0} live={connection.kind === "live"} capturing={!!active} />
        ) : (
          <VirtualList ids={ids} rowHeight={ROW_HEIGHT} selectedId={selectedEventId} onSelect={actions.selectEvent} renderRow={renderRow} label="Captured events, newest first" />
        )}
      </>
  );
  return <SplitView name="live" sideLabel="Event inspector" main={main} side={<Inspector eventId={selected ? selected.id : null} liveEvent={selected} />} />;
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
