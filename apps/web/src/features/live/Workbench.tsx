/**
 * The Live debugger workbench (Milestone 7, two columns from Milestone 14):
 * from 1024 px the event stream and the inspector, with Needs attention as a
 * second tab of the stream card; below 1024 px one column with Stream /
 * Inspector / Needs attention tabs.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { CaptureStatusInfo, NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { useActions, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Button, Card, Kbd, SourceBadge } from "../../components/ui.tsx";
import { createStore } from "../../lib/store.ts";
import { Inspector } from "../inspector/Inspector.tsx";
import { QA_FILTER_LABELS, QA_FILTERS, totals, type QaFilter } from "../qa/model.ts";
import type { EventQaState } from "../qa/QaViews.tsx";
import { eventNameCounts, filterIds, isFiltering, noFilters, STATUS_FILTERS, STATUS_LABELS, type StatusFilter, type StreamFilters } from "../live-events/filters.ts";
import { deviceTime } from "../live-events/format.ts";
import { displayedIds, MAX_LIVE_EVENTS, pendingWhilePaused } from "../live-events/stream.ts";
import { VirtualList } from "../live-events/VirtualList.tsx";
import { EventIcon } from "./EventIcon.tsx";
import { needsAttention, worstFinding, type AttentionItem } from "./model.ts";
import { ATTENTION_TAB_ID, attentionBadge, narrowTabStore, SEQUENCE_TAB_ID, sequenceTabNote, stepSelection, streamTabStore, streamTabText, WORKBENCH_PANEL_ID, type NarrowTab, type StreamTab } from "./tabs.ts";
import { LiveSequencePanel, useLiveSequence, type LiveSequenceState } from "./LiveSequence.tsx";
import { SavedMark } from "../saved/SavedViews.tsx";
import { plural } from "../../lib/plural.ts";

/** Filters outlive the page component, so leaving Live and coming back keeps them. */
const filterStore = createStore<StreamFilters>(noFilters);

const ROW_HEIGHT = 44;
const COLS = "grid-cols-[minmax(82px,.6fr)_minmax(0,2.2fr)_minmax(58px,.6fr)_18px]";

type Layout = "wide" | "narrow";
const WIDE = "(min-width: 1024px)";
function useLayout(): Layout {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(WIDE);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => (typeof window !== "undefined" && window.matchMedia(WIDE).matches ? "wide" : "narrow"),
  );
}

export interface WorkbenchProps {
  active: CaptureStatusInfo | null;
  app: string | null;
  qa: ReadonlyMap<string, QaResult[]>;
  rules: { state: "loading" } | { state: "error"; message: string } | { state: "ok"; stored: boolean; revision: number | null; appIdentifier: string };
}

export function Workbench({ active, app, qa, rules }: WorkbenchProps) {
  const actions = useActions();
  const stream = useApp((s) => s.stream);
  const selectedEventId = useApp((s) => s.selectedEventId);
  const layout = useLayout();
  const narrowTab = useSyncExternalStore(narrowTabStore.subscribe, narrowTabStore.get);

  const shown = useMemo(() => displayedIds(stream), [stream]);
  const attention = useMemo(() => needsAttention(shown, stream.byId, qa), [shown, stream.byId, qa]);
  const selected = selectedEventId ? (stream.byId.get(selectedEventId) ?? null) : null;
  const search = useSyncExternalStore(filterStore.subscribe, filterStore.get).search;
  // Milestone 17: the Sequence tab follows the shown session's app; it is open while that session captures.
  const liveSeq = useLiveSequence(app, !!active && active.sessionId === stream.sessionId);

  const select = useCallback(
    (id: string) => {
      actions.selectEvent(id);
      if (layout === "narrow") narrowTabStore.set("inspector");
    },
    [actions, layout],
  );

  const selectedQa: EventQaState | undefined = !selected
    ? undefined
    : rules.state === "ok"
      ? {
          state: "ok",
          results: qa.get(selected.id) ?? [],
          rules: { appIdentifier: rules.appIdentifier, stored: rules.stored, revision: rules.revision },
          note: stream.notLoaded > 0 ? `Computed over the ${plural(stream.byId.size, "event")} loaded here; duplicates among older events are found in the timeline.` : undefined,
        }
      : rules.state === "error"
        ? { state: "error", message: rules.message }
        : { state: "loading" };

  const inspectorCard = (
    <section aria-label="Event inspector" className="min-w-0 rounded-xl border border-line bg-surface shadow-card min-[1024px]:sticky min-[1024px]:top-4 min-[1024px]:max-h-[calc(100vh-88px)] min-[1024px]:overflow-y-auto nx-scroll">
      <Inspector eventId={selected ? selected.id : null} liveEvent={selected} qa={selectedQa} onSelectEvent={select} searchQuery={search} />
    </section>
  );

  if (layout === "narrow") {
    const badge = attentionBadge(attention);
    const tabs: Array<{ id: NarrowTab; label: string; badge?: number | string }> = [
      { id: "stream", label: "Stream" },
      { id: "inspector", label: "Inspector" },
      { id: "attention", label: "Needs attention", badge: badge.count },
      { id: "sequence", label: "Sequence", badge: liveSeq.label.text || undefined },
    ];
    return (
      <div>
        <div role="tablist" aria-label="Workbench" className="mb-3 flex gap-1 rounded-lg border border-line bg-soft p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              id={t.id === "attention" ? ATTENTION_TAB_ID : t.id === "sequence" ? SEQUENCE_TAB_ID : undefined}
              type="button"
              role="tab"
              aria-selected={narrowTab === t.id}
              aria-controls={WORKBENCH_PANEL_ID}
              onClick={() => narrowTabStore.set(t.id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-semibold ${narrowTab === t.id ? "bg-surface text-accent-ink shadow-card" : "text-sub hover:text-ink"}`}
            >
              {t.label}
              {t.badge !== undefined && (
                <span className={`rounded px-1.5 font-mono text-[11px] ${t.id === "sequence" && liveSeq.label.tone === "error" ? "bg-error-soft text-error" : "bg-bg text-sub"}`}>{t.badge}</span>
              )}
            </button>
          ))}
        </div>
        <div id={WORKBENCH_PANEL_ID} role="tabpanel">
          {narrowTab === "stream" ? (
            <StreamCard active={active} app={app} qa={qa} rules={rules} onSelect={select} attention={attention} liveSeq={liveSeq} tabs={false} />
          ) : narrowTab === "inspector" ? (
            inspectorCard
          ) : narrowTab === "sequence" ? (
            <Card title="Sequence" icon="order" bodyClassName="">
              <LiveSequencePanel s={liveSeq} onSelect={select} notLoaded={stream.notLoaded} />
            </Card>
          ) : (
            <Card title="Needs attention" icon="warning" count={attention.length} bodyClassName="">
              <AttentionList items={attention} selectedId={selectedEventId} onSelect={select} className="max-h-[600px]" />
            </Card>
          )}
        </div>
      </div>
    );
  }
  // Milestone 14: two columns from 1024 px; the inspector gets about 63% at 1440 px.
  return (
    <div className="grid grid-cols-[minmax(340px,1fr)_minmax(560px,1.8fr)] items-start gap-4">
      <StreamCard active={active} app={app} qa={qa} rules={rules} onSelect={select} attention={attention} liveSeq={liveSeq} tabs />
      {inspectorCard}
    </div>
  );
}

function StreamCard({
  active,
  app,
  qa,
  rules,
  onSelect,
  attention,
  liveSeq,
  tabs,
}: WorkbenchProps & { onSelect: (id: string) => void; attention: AttentionItem[]; liveSeq: LiveSequenceState; tabs: boolean }) {
  const actions = useActions();
  const stream = useApp((s) => s.stream);
  const selectedEventId = useApp((s) => s.selectedEventId);
  const connection = useApp((s) => s.connection);
  const filters = useSyncExternalStore(filterStore.subscribe, filterStore.get);
  const setFilters = (f: Partial<StreamFilters>) => filterStore.set((x) => ({ ...x, ...f }));
  const searchRef = useRef<HTMLInputElement>(null);
  const qaTotals = useMemo(() => totals(qa), [qa]);
  const shown = useMemo(() => displayedIds(stream), [stream]);
  const ids = useMemo(() => filterIds(shown, stream.byId, filters, qa), [shown, stream.byId, filters, qa]);
  const pending = useMemo(() => pendingWhilePaused(stream), [stream]);
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const storedTab = useSyncExternalStore(streamTabStore.subscribe, streamTabStore.get);
  const tab: StreamTab = tabs ? storedTab : "stream";

  // ⌘K / Ctrl-K and "/" focus search; "p" freezes or unfreezes the view (when not typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The search belongs to the Stream tab: from Needs attention these open the Stream tab first.
      const focusSearch = (selectAll: boolean) => {
        const go = () => {
          searchRef.current?.focus();
          if (selectAll) searchRef.current?.select();
        };
        if (streamTabStore.get() !== "stream" && tabs) {
          streamTabStore.set("stream");
          requestAnimationFrame(go);
        } else go();
      };
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        focusSearch(true);
        return;
      }
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA");
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        focusSearch(false);
      } else if (e.key === "p") {
        if (stream.paused) actions.resumeDisplay();
        else actions.pauseDisplay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions, stream.paused, tabs]);

  const renderRow = useCallback(
    (id: string, isSelected: boolean) => {
      const e = stream.byId.get(id);
      if (!e) return null;
      return <StreamRow e={e} selected={isSelected} worst={worstFinding(qa.get(id))} />;
    },
    [stream.byId, qa],
  );

  const status = footerStatus(active, connection.kind === "live");

  // Milestone 20: in a narrow stream card the Freeze view label folds away (the icon, the tooltip and the
  // accessible name stay), so the tabs keep their room; the Unfreeze label always shows.
  const freeze = stream.paused ? (
    <Button kind="primary" icon="play" onClick={actions.resumeDisplay} title="Unfreeze the view (p)">
      Unfreeze{pending > 0 ? ` (${pending} new)` : ""}
    </Button>
  ) : (
    <Button kind="ghost" icon="pause" onClick={actions.pauseDisplay} title="Freeze the view; capture keeps running (p)" aria-label="Freeze view">
      <span className="hidden @[520px]:inline">Freeze view</span>
    </Button>
  );

  return (
    <section aria-label="Event stream" className="@container min-w-0 rounded-xl border border-line bg-surface shadow-card">
      <header className="flex min-h-[52px] items-center justify-between gap-2 border-b border-line px-4">
        <div className="flex min-w-0 items-center gap-2.5 self-stretch">
          <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[7px] bg-accent-soft text-accent-ink" aria-hidden>
            <Icon name={tab === "attention" ? "warning" : tab === "sequence" ? "order" : "stream"} size={16} />
          </span>
          {tabs ? (
            <StreamTabs tab={tab} streamCount={ids.length} attention={attention} sequenceLabel={liveSeq.label} />
          ) : (
            <>
              <h2 className="truncate text-[16px] font-semibold tracking-[-0.4px] text-ink">Event stream</h2>
              <span className="rounded-[5px] bg-soft px-1.5 py-1 font-mono text-[12px] leading-none font-semibold text-sub">{ids.length}</span>
            </>
          )}
        </div>
        {tab === "stream" && <div className="flex flex-none items-center gap-2 py-2">{freeze}</div>}
      </header>
      <div id={tabs ? WORKBENCH_PANEL_ID : undefined} role={tabs ? "tabpanel" : undefined} aria-labelledby={tabs ? `${STREAM_TAB_IDS[tab]}` : undefined}>
        {tab === "sequence" ? (
          <LiveSequencePanel s={liveSeq} onSelect={onSelect} notLoaded={stream.notLoaded} />
        ) : tab === "attention" ? (
          <>
            <p className="border-b border-line px-4 py-2.5 text-[12px] text-muted">Events with QA findings, newest first. Choose one to inspect it; ↑ ↓ move through the list.</p>
            <div className="flex h-[clamp(325px,50vh,620px)] flex-col">
              <AttentionList items={attention} selectedId={selectedEventId} onSelect={onSelect} className="min-h-0 flex-1" />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-2 px-4 pt-3 pb-2">
              <label className="flex min-w-[180px] flex-1 items-center gap-2 rounded-md border border-line-strong bg-control px-2.5 text-muted focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-focus">
                <Icon name="search" size={16} />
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
                  placeholder="Search events, parameters, values, findings"
                  aria-label="Search events, parameters, values, findings"
                  spellCheck={false}
                  className="w-full min-w-0 border-0 bg-transparent py-0 text-[13px] leading-9 text-ink outline-none placeholder:text-muted focus-visible:outline-none"
                />
                <Kbd>{mac ? "⌘K" : "Ctrl K"}</Kbd>
              </label>
              <FiltersMenu filters={filters} setFilters={setFilters} />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2 text-[11.5px] text-muted">
              <span className="inline-flex items-center gap-1" title="The stream is always sorted by device time, newest first">
                <Icon name="order" size={13} /> Newest first
              </span>
              {app &&
                (rules.state === "ok" ? (
                  <a href={href.rules(app)} className="hover:text-accent-ink hover:underline" title="QA rules applied to this stream">
                    {rules.stored ? `QA rules rev ${rules.revision}` : "Default QA rules (duplicate heuristic only)"}
                    {" · "}
                    <span className={qaTotals.fail ? "font-medium text-error" : ""}>{qaTotals.fail} failed</span>
                    {" · "}
                    <span className={qaTotals.warning ? "font-medium text-warn" : ""}>{plural(qaTotals.warning, "possible duplicate")}</span>
                  </a>
                ) : rules.state === "error" ? (
                  <span className="text-error">QA rules could not be read: {rules.message}</span>
                ) : (
                  <span>reading QA rules…</span>
                ))}
              <span className="ml-auto flex items-center gap-2">
                <Button kind="ghost" onClick={actions.clearVisible} disabled={shown.length === 0} title="Hide the events listed now. Nothing is deleted.">
                  Clear visible
                </Button>
                {stream.hidden.size > 0 && (
                  <Button kind="ghost" onClick={actions.restoreCleared}>
                    Show {stream.hidden.size} cleared
                  </Button>
                )}
              </span>
            </div>
            {stream.notLoaded > 0 && stream.sessionId && (
              <p className="border-t border-line bg-soft px-4 py-1.5 text-[11.5px] text-sub">
                {stream.notLoaded.toLocaleString("en-US")} older events of this session are stored but not loaded here
                {stream.byId.size >= MAX_LIVE_EVENTS ? ` (this page keeps the newest ${MAX_LIVE_EVENTS.toLocaleString("en-US")})` : ""}; QA findings here cover the loaded ones.{" "}
                <a href={href.session(stream.sessionId)} className="text-accent-ink hover:underline">
                  Open the full session in the timeline →
                </a>
              </p>
            )}
            <div className={`grid ${COLS} min-h-8 items-center gap-2.5 border-y border-line bg-soft px-4 text-[10px] font-bold tracking-[1.2px] text-muted uppercase`}>
              <span title="Device clock, as logged">Time</span>
              <span>Event name</span>
              <span>Source</span>
              <span className="sr-only">QA status</span>
            </div>
            <div className="flex h-[clamp(325px,50vh,620px)] flex-col">
              {ids.length === 0 ? (
                <EmptyState hasSession={!!stream.sessionId} anyShown={shown.length > 0} cleared={stream.hidden.size > 0} live={connection.kind === "live"} capturing={!!active} />
              ) : (
                <VirtualList ids={ids} rowHeight={ROW_HEIGHT} selectedId={selectedEventId} onSelect={onSelect} renderRow={renderRow} label="Captured events, newest first" />
              )}
            </div>
          </>
        )}
      </div>
      <div className="flex min-h-[34px] items-center justify-between gap-2 border-t border-line px-4 py-1.5 text-[12px] text-muted">
        {tab === "sequence" ? (
          <span>{liveSeq.chosen ? `${liveSeq.chosen.sequence.steps.length} steps · ${liveSeq.chosen.sequence.strict ? "strict" : "order only"}` : "No sequence"}</span>
        ) : tab === "attention" ? (
          <span>
            {attention.length} event{attention.length === 1 ? "" : "s"} with QA findings
          </span>
        ) : (
          <span>
            {ids.length !== shown.length ? `${ids.length} of ${shown.length}` : ids.length} event{ids.length === 1 ? "" : "s"}
            {stream.hidden.size > 0 ? ` · ${stream.hidden.size} cleared from view` : ""}
            {stream.paused ? ` · view frozen${pending > 0 ? `, ${pending} new waiting` : ""}` : ""}
          </span>
        )}
        <span className={`flex items-center gap-1.5 ${status.cls}`} role="status">
          <span className={`h-1.5 w-1.5 rounded-full bg-current ${status.pulse ? "animate-pulse" : ""}`} aria-hidden />
          {status.label}
        </span>
      </div>
    </section>
  );
}

const STREAM_TAB_IDS: Record<StreamTab, string> = { stream: "nx-live-stream-tab", attention: ATTENTION_TAB_ID, sequence: SEQUENCE_TAB_ID };

/** Milestone 14: Stream | Needs attention (n), in the stream card's header. The count is highlighted by the worst finding. */
function StreamTabs({
  tab,
  streamCount,
  attention,
  sequenceLabel,
}: {
  tab: StreamTab;
  streamCount: number;
  attention: readonly AttentionItem[];
  sequenceLabel: { text: string; tone: "error" | "ok" | null };
}) {
  const badge = attentionBadge(attention);
  const order: StreamTab[] = ["stream", "attention", "sequence"];
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.key === "ArrowRight" ? 1 : order.length - 1;
    const next = order[(order.indexOf(tab) + step) % order.length];
    streamTabStore.set(next);
    document.getElementById(STREAM_TAB_IDS[next])?.focus();
  };
  const tone = badge.tone === "error" ? "bg-error-soft text-error" : badge.tone === "warn" ? "bg-warn-soft text-warn" : "bg-soft text-sub";
  // Milestone 20: each tab can shrink. Its label truncates with an ellipsis (the count stays whole), so the
  // tabs never run under the Freeze view button; the explanation is in the title and a visually hidden span.
  // Stream is short and never shrinks; Needs attention, the longest, gives way first.
  const SHRINK: Record<StreamTab, string> = { stream: "shrink-0", attention: "shrink-[3]", sequence: "shrink" };
  const item = (id: StreamTab, label: string, count: number | string, countClass: string, note?: string) => {
    const t = streamTabText(label, count, note);
    return (
      <button
        key={id}
        id={STREAM_TAB_IDS[id]}
        type="button"
        role="tab"
        aria-selected={tab === id}
        aria-controls={WORKBENCH_PANEL_ID}
        tabIndex={tab === id ? 0 : -1}
        title={t.title}
        onClick={() => streamTabStore.set(id)}
        className={`relative flex min-w-0 ${SHRINK[id]} items-center gap-2 text-[15px] font-semibold tracking-[-0.3px] whitespace-nowrap ${tab === id ? "text-ink" : "text-muted hover:text-ink"}`}
      >
        <span className="min-w-[3ch] truncate">{label}</span>
        <span className={`flex-none rounded-[5px] px-1.5 py-1 font-mono text-[12px] leading-none font-semibold ${countClass}`}>{count}</span>
        {note && <span className="sr-only">({note})</span>}
        {tab === id && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" aria-hidden />}
      </button>
    );
  };
  return (
    <div role="tablist" aria-label="Event stream" onKeyDown={onKeyDown} className="flex min-w-0 items-stretch gap-3.5 self-stretch">
      {item("stream", "Stream", streamCount, "bg-soft text-sub")}
      {item(
        "attention",
        "Needs attention",
        badge.count,
        tone,
        badge.tone === "error" ? "includes rule failures" : badge.tone === "warn" ? "possible duplicates" : undefined,
      )}
      {item(
        "sequence",
        "Sequence",
        sequenceLabel.text || "–",
        sequenceLabel.tone === "error" ? "bg-error-soft text-error" : sequenceLabel.tone === "ok" ? "bg-ok-soft text-ok" : "bg-soft text-sub",
        sequenceTabNote(sequenceLabel),
      )}
    </div>
  );
}

export function footerStatus(active: CaptureStatusInfo | null, agentLive: boolean): { label: string; cls: string; pulse?: boolean } {
  if (!agentLive) return { label: "Disconnected", cls: "text-slate" };
  if (!active) return { label: "Not capturing", cls: "text-muted" };
  if (active.state === "paused") return { label: "Paused", cls: "text-info" };
  if (active.state === "device_disconnected") return { label: "Disconnected", cls: "text-slate" };
  if (active.state === "running") return { label: "Listening", cls: "text-ok", pulse: true };
  return { label: active.state === "restarting" ? "Restarting" : active.state === "starting" ? "Starting" : "Stopping", cls: "text-info" };
}

function StreamRow({ e, selected, worst }: { e: NormalizedEvent; selected: boolean; worst: "fail" | "warning" | null }) {
  return (
    <div className={`relative grid h-full cursor-default ${COLS} items-center gap-2.5 border-b border-line px-4 ${selected ? "bg-selected" : "hover:bg-hover"}`}>
      {selected && <span className="absolute inset-y-0 left-0 w-[3px] bg-accent" aria-hidden />}
      <span className="font-mono text-[12px] whitespace-nowrap text-sub tabular-nums">{deviceTime(e)}</span>
      <span className="flex min-w-0 items-center gap-2.5 font-mono text-[13px] font-semibold tracking-[-0.2px] text-ink">
        <EventIcon name={e.eventName} />
        <span className="truncate" title={e.eventName}>
          {e.eventName}
        </span>
        <SavedMark eventId={e.id} />
        {e.warnings.length > 0 && (
          <span className="flex-none text-warn" title={`Parse warnings:\n${e.warnings.join("\n")}`}>
            <Icon name="warning" size={13} />
            <span className="sr-only">{plural(e.warnings.length, "parse warning")}</span>
          </span>
        )}
      </span>
      <SourceBadge />
      <span className="grid place-items-center">
        {worst === "fail" ? (
          <span className="text-error" title="QA rule failure">
            <Icon name="error" size={15} />
            <span className="sr-only">QA rule failure</span>
          </span>
        ) : worst === "warning" ? (
          <span className="text-warn" title="Possible duplicate (heuristic)">
            <Icon name="warning" size={15} />
            <span className="sr-only">Possible duplicate</span>
          </span>
        ) : null}
      </span>
    </div>
  );
}

function FiltersMenu({ filters, setFilters }: { filters: StreamFilters; setFilters: (f: Partial<StreamFilters>) => void }) {
  const stream = useApp((s) => s.stream);
  const names = useMemo(() => eventNameCounts(stream.byId), [stream.byId]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = [filters.eventName !== null, filters.status !== "all", filters.qa !== "any"].filter(Boolean).length;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button
        size="md"
        icon="filter"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((x) => !x)}
        className={`h-[38px] min-h-[38px] ${active ? "border-accent bg-accent-soft text-accent-ink" : ""}`}
      >
        Filters{active > 0 && <span className="rounded bg-accent px-1.5 font-mono text-[11px] text-on-accent">{active}</span>}
      </Button>
      {open && (
        <div role="dialog" aria-label="Stream filters" className="absolute top-[45px] right-0 z-20 w-[260px] rounded-[10px] border border-line bg-surface p-4 shadow-pop">
          <div className="flex items-center justify-between">
            <b className="text-[14px] text-ink">Filters</b>
            <button
              type="button"
              className="rounded px-1 text-[13px] font-semibold text-accent-ink hover:underline disabled:opacity-45"
              disabled={!isFiltering(filters)}
              onClick={() => filterStore.set({ ...noFilters, search: filters.search })}
            >
              Reset
            </button>
          </div>
          <label className="mt-3 block text-[12px] font-semibold text-muted">
            Event name
            <select
              value={filters.eventName ?? ""}
              onChange={(e) => setFilters({ eventName: e.target.value || null })}
              className="mt-1 w-full rounded-md border border-line-strong bg-control px-2 py-1.5 text-[13px] font-normal text-ink"
            >
              <option value="">All event names</option>
              {names.map((n) => (
                <option key={n.name} value={n.name}>
                  {n.name} ({n.count})
                </option>
              ))}
            </select>
          </label>
          <RadioGroup legend="QA status" value={filters.qa} options={QA_FILTERS.map((q) => ({ value: q, label: QA_FILTER_LABELS[q] }))} onChange={(v) => setFilters({ qa: v as QaFilter })} />
          <RadioGroup legend="Capture status" value={filters.status} options={STATUS_FILTERS.map((s) => ({ value: s, label: STATUS_LABELS[s] }))} onChange={(v) => setFilters({ status: v as StatusFilter })} />
        </div>
      )}
    </div>
  );
}

function RadioGroup({ legend, value, options, onChange }: { legend: string; value: string; options: Array<{ value: string; label: string }>; onChange: (v: string) => void }) {
  return (
    <fieldset className="mt-3 border-0 p-0">
      <legend className="mb-1 p-0 text-[12px] font-semibold text-muted">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex cursor-pointer items-center gap-2 py-0.5 text-[13px] text-ink">
          <input type="radio" name={legend} className="h-[15px] w-[15px] accent-accent" checked={value === o.value} onChange={() => onChange(o.value)} />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

/** The Needs attention list (Milestone 7's content): newest first; choose one to inspect it. ↑ ↓ Home End move the selection. */
function AttentionList({ items, selectedId, onSelect, className = "" }: { items: AttentionItem[]; selectedId: string | null; onSelect: (id: string) => void; className?: string }) {
  const ref = useRef<HTMLUListElement>(null);
  if (items.length === 0) {
    return (
      <div className={`grid min-h-[160px] place-content-center justify-items-center gap-2 p-5 text-center text-[13px] text-muted ${className}`}>
        <Icon name="check" size={24} className="text-ok" />
        <b className="text-[14px] text-ink">No QA findings</b>
        <span>No loaded event has a rule failure or a possible duplicate.</span>
      </div>
    );
  }
  const onKeyDown = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    const id = stepSelection(
      items.map((x) => x.event.id),
      selectedId,
      e.key,
    );
    if (id === null) return;
    e.preventDefault();
    onSelect(id);
    ref.current?.querySelector<HTMLButtonElement>(`[data-attention-id="${CSS.escape(id)}"]`)?.focus();
  };
  return (
    <ul ref={ref} aria-label="Events with QA findings, newest first" onKeyDown={onKeyDown} className={`nx-scroll overflow-auto overscroll-contain ${className}`}>
      {items.map((it) => (
        <li key={it.event.id}>
          <button
            type="button"
            data-attention-id={it.event.id}
            aria-current={selectedId === it.event.id ? "true" : undefined}
            onClick={() => onSelect(it.event.id)}
            className={`relative block w-full border-b border-line px-4 py-3 text-left ${selectedId === it.event.id ? "bg-selected" : "hover:bg-hover"}`}
          >
            {selectedId === it.event.id && <span className="absolute inset-y-0 left-0 w-[3px] bg-accent" aria-hidden />}
            <span className="flex items-baseline justify-between gap-2">
              <b className="font-mono text-[13px] font-semibold break-all text-ink">{it.event.eventName}</b>
              <time className="font-mono text-[11px] text-muted">{deviceTime(it.event)}</time>
            </span>
            <span className="mt-1 mb-1.5 flex items-center gap-1.5 text-[11px] text-muted">
              <SourceBadge />
              {it.worst === "fail" ? <Badge tone="error">rule failure</Badge> : <Badge tone="warn">possible duplicate</Badge>}
            </span>
            {it.issues.map((x) => (
              <span key={x.id} className={`mt-1.5 flex items-start gap-1.5 font-mono text-[11px] ${x.status === "fail" ? "text-error" : "text-warn"}`}>
                <Icon name={x.status === "fail" ? "error" : "warning"} size={13} className="mt-px" />
                <span className="min-w-0">
                  <span className="sr-only">{x.status === "fail" ? "Rule failure: " : "Possible duplicate: "}</span>
                  <span className="break-all">{x.path}</span>
                  <small className="mt-0.5 block font-sans text-[12px] leading-[1.4] break-words text-ink">{x.message}</small>
                </span>
              </span>
            ))}
          </button>
        </li>
      ))}
    </ul>
  );
}

function EmptyState(props: { hasSession: boolean; anyShown: boolean; cleared: boolean; live: boolean; capturing: boolean }) {
  const { hasSession, anyShown, cleared, live, capturing } = props;
  let title: string;
  let text: string;
  if (anyShown) [title, text] = ["No matching events", "No events match the search or filters."];
  else if (cleared) [title, text] = ["View cleared", "New events appear here; cleared ones are still stored (Show cleared brings them back)."];
  else if (!live && !hasSession) [title, text] = ["Waiting for the agent", "The page connects to the local agent automatically."];
  else if (!hasSession) [title, text] = ["No capture yet", "Choose a device and an app in Change device, then start a capture."];
  else if (capturing) [title, text] = ["Listening", "Use the app on the phone; its events appear here as they are logged."];
  else [title, text] = ["No events", "No events to show for this session."];
  return (
    <div className="grid flex-1 place-content-center justify-items-center gap-2 p-6 text-center text-[13px] text-muted">
      <Icon name="stream" size={25} className="text-accent-ink" />
      <b className="text-[15px] text-ink">{title}</b>
      <p className="max-w-[320px]">{text}</p>
      {!hasSession && (
        <a href={href.devices()} className="mt-1 text-accent-ink hover:underline">
          Change device →
        </a>
      )}
    </div>
  );
}
