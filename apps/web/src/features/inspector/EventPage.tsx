/** `#/events/:id`: the Event Inspector on a page of its own. */
import { href } from "../../app/route.ts";
import { Inspector } from "./Inspector.tsx";

export function EventPage({ eventId }: { eventId: string }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl">
        <div className="px-4 pt-3">
          <a href={href.sessions()} className="text-[12px] text-sky-400 hover:underline">
            ← Sessions
          </a>
        </div>
        <Inspector eventId={eventId} showOpenLink={false} />
      </div>
    </div>
  );
}
