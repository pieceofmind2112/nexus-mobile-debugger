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
  | { page: "settings" };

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
};

/** The Live debugger page shows the device drawer open (the `devices` route). */
export const deviceDrawerOpen = (r: Route) => r.page === "devices";

/** Nav highlighting: a session's timeline and an event page belong to Sessions; the device drawer to Live. */
export function navSection(r: Route): "live" | "sessions" | "rules" | "settings" {
  if (r.page === "session" || r.page === "event" || r.page === "sessions") return "sessions";
  return r.page === "devices" ? "live" : r.page;
}
