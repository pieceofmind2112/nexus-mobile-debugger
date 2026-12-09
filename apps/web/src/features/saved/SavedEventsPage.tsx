/**
 * `#/saved` (Milestone 12): events the user bookmarked, newest saved first,
 * with the Event Inspector beside the list. The URL keeps the selected event.
 */
import { useEffect, useState } from "react";
import type { SavedEventList } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useActions, useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Banner, Button } from "../../components/ui.tsx";
import { SplitView } from "../../components/SplitView.tsx";
import { Inspector } from "../inspector/Inspector.tsx";
import { EventIcon } from "../live/EventIcon.tsx";
import { deviceTime } from "../live-events/format.ts";
import { formatLocal } from "../sessions/history.ts";

const PAGE = 50;

export function SavedEventsPage({ eventId }: { eventId: string | null }) {
  const api = useApi();
  const actions = useActions();
  const ids = useApp((s) => s.saved?.eventIds ?? null);
  const sessionsChangedAt = useApp((s) => s.sessionsChangedAt);
  // Milestone 15: a saved change in any tab (the agent's saved.changed).
  const savedChangedAt = useApp((s) => s.savedChangedAt);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<SavedEventList | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Re-read when the page changes, when something is saved or unsaved (the id set changes, or another tab's saved.changed), and when sessions are deleted.
  useEffect(() => {
    let live = true;
    api.savedEvents(PAGE, offset).then(
      (l) => {
        if (!live) return;
        setList(l);
        setError(null);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [api, offset, ids, sessionsChangedAt, savedChangedAt]);

  const entries = list?.savedEvents ?? [];
  const selected = entries.find((x) => x.event.id === eventId) ?? null;

  const main = (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-[48px] items-center gap-2.5 border-b border-line px-4">
        <span className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-accent-soft text-accent-ink" aria-hidden>
          <Icon name="bookmark" size={16} />
        </span>
        <h2 className="text-[16px] font-semibold tracking-[-0.4px] text-ink">Saved events</h2>
        {list && <span className="rounded-[5px] bg-soft px-1.5 py-1 font-mono text-[12px] leading-none font-semibold text-sub">{list.total}</span>}
      </header>
      <div className="nx-scroll min-h-0 flex-1 overflow-y-auto">
      {list && entries.length === 0 ? (
        <div className="grid place-content-center justify-items-center gap-2 p-10 text-center">
          <Icon name="bookmark" size={24} className="text-accent-ink" />
          <b className="text-ink">No saved events yet</b>
          <p className="text-[12.5px] text-muted">Use the bookmark in the event inspector to keep an event.</p>
        </div>
      ) : (
        <ul aria-label="Saved events">
          {entries.map(({ event: e, savedAt, session: s }) => {
            const isSel = e.id === eventId;
            return (
              <li key={e.id} className={`flex items-center gap-3 border-b border-line px-4 py-2.5 ${isSel ? "bg-selected" : "hover:bg-hover"}`}>
                <a href={href.saved(e.id)} aria-current={isSel ? "true" : undefined} className="flex min-w-0 flex-1 items-center gap-3">
                  <EventIcon name={e.eventName} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[13px] font-semibold text-ink">{e.eventName}</span>
                    <span className="block truncate text-[11.5px] text-muted">
                      <span className="font-mono">{s.app_identifier}</span> · {s.device_model ?? s.device_id} · {s.platform} · device time {deviceTime(e)}
                    </span>
                  </span>
                  <span className="flex-none text-right text-[11px] text-muted" title={`Saved ${savedAt}`}>
                    saved {formatLocal(savedAt)}
                  </span>
                </a>
                <a href={href.session(s.id, e.id)} className="flex-none text-[11.5px] font-medium text-accent-ink hover:underline" title={`Session started ${s.started_at}`}>
                  Session →
                </a>
                <Button kind="ghost" onClick={() => void actions.toggleSavedEvent(e.id, false)} title="Remove from saved events (the event stays in its session)">
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      </div>
      {list && list.total > PAGE && (
        <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2 text-[12px] text-muted">
          <span>
            {offset + 1}–{offset + entries.length} of {list.total}
          </span>
          <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            ← Newer
          </Button>
          <Button disabled={offset + PAGE >= list.total} onClick={() => setOffset(offset + PAGE)}>
            Older →
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <>
      <PageIntro page="Saved events" description="Events you bookmarked, with their original payloads. They stay with their session: deleting the session removes them." />
      {error && (
        <div className="mb-4">
          <Banner tone="error">Could not read saved events: {error}</Banner>
        </div>
      )}
      <div className="h-[clamp(400px,calc(100vh-240px),1100px)] overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        <SplitView name="saved" sideLabel="Event inspector" main={main} side={<Inspector eventId={eventId} liveEvent={selected?.event ?? null} />} />
      </div>
    </>
  );
}
