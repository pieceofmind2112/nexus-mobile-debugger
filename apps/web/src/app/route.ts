/**
 * Hash routes. Ids come from the URL, so they are only ever used as path segments (encoded) and shown as text.
 * Milestone 7: Devices is no longer a page. `#/devices` is the Live debugger with the Change device drawer
 * open, and the default (empty or unknown hash) is the Live debugger.
 */
export type Route =
  | { page: "devices" }
  | { page: "live" }
  | { page: "sessions" }
  | { page: "session"; sessionId: string; eventId: string | null }
  | { page: "event"; eventId: string }
  | { page: "rules"; app: string | null }
  | { page: "settings" }
  /** Milestone 12. */
  | { page: "saved"; eventId: string | null }
  | { page: "runs" }
  | { page: "compare"; runId: string; baselineId: string };

const ID = "([A-Za-z0-9_-]{1,100})";
/** An app package name (checked again by the agent). */
const APP = "([A-Za-z][A-Za-z0-9_.]{0,199})";

export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#/, "");
  if (h === "/live") return { page: "live" };
  if (h === "/devices") return { page: "devices" };
  if (h === "/sessions") return { page: "sessions" };
  if (h === "/rules") return { page: "rules", app: null };
  if (h === "/settings") return { page: "settings" };
  if (h === "/saved") return { page: "saved", eventId: null };
  if (h === "/runs") return { page: "runs" };
  const saved = new RegExp(`^/saved/events/${ID}$`).exec(h);
  if (saved) return { page: "saved", eventId: saved[1] };
  const cmp = new RegExp(`^/runs/${ID}/compare/${ID}$`).exec(h);
  if (cmp) return { page: "compare", runId: cmp[1], baselineId: cmp[2] };
  const r = new RegExp(`^/rules/${APP}$`).exec(h);
  if (r) return { page: "rules", app: r[1] };
  let m = new RegExp(`^/sessions/${ID}(?:/events/${ID})?$`).exec(h);
  if (m) return { page: "session", sessionId: m[1], eventId: m[2] ?? null };
  m = new RegExp(`^/events/${ID}$`).exec(h);
  if (m) return { page: "event", eventId: m[1] };
  return { page: "live" };
}

export const href = {
  devices: () => "#/devices",
  live: () => "#/live",
  sessions: () => "#/sessions",
  session: (id: string, eventId?: string | null) => `#/sessions/${encodeURIComponent(id)}${eventId ? `/events/${encodeURIComponent(eventId)}` : ""}`,
  event: (id: string) => `#/events/${encodeURIComponent(id)}`,
  rules: (app?: string | null) => (app ? `#/rules/${encodeURIComponent(app)}` : "#/rules"),
  settings: () => "#/settings",
  saved: (eventId?: string | null) => (eventId ? `#/saved/events/${encodeURIComponent(eventId)}` : "#/saved"),
  runs: () => "#/runs",
  compare: (runId: string, baselineId: string) => `#/runs/${encodeURIComponent(runId)}/compare/${encodeURIComponent(baselineId)}`,
};

/** The Live debugger page shows the device drawer open (the `devices` route). */
export const deviceDrawerOpen = (r: Route) => r.page === "devices";

/** Nav highlighting: a session's timeline and an event page belong to Sessions; the device drawer to Live. */
export function navSection(r: Route): "live" | "sessions" | "saved" | "runs" | "rules" | "settings" {
  if (r.page === "session" || r.page === "event" || r.page === "sessions") return "sessions";
  if (r.page === "compare") return "runs";
  return r.page === "devices" ? "live" : r.page;
}
