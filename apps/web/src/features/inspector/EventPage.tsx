/** `#/events/:id`: the Event Inspector on a page of its own. */
import { PageIntro } from "../../app/App.tsx";
import { href } from "../../app/route.ts";
import { Inspector } from "./Inspector.tsx";

export function EventPage({ eventId }: { eventId: string }) {
  return (
    <>
      <PageIntro
        page="Sessions"
        title="Event"
        description={
          <>
            One stored event, with its raw log line. <span className="font-mono text-[12px] text-muted">{eventId}</span>
          </>
        }
        actions={
          <a href={href.sessions()} className="inline-flex h-9 items-center rounded-lg border border-line-strong bg-control px-3.5 text-[13px] font-medium text-ink hover:bg-hover">
            All sessions
          </a>
        }
      />
      <div className="max-w-6xl overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        <Inspector eventId={eventId} showOpenLink={false} />
      </div>
    </>
  );
}
