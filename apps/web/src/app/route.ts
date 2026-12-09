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
  | { page: "compare"; runId: string; baselineId: string }
  /** Milestone 17: the list, a new sequence for an app, one sequence (optionally tested on a session). */
  | { page: "sequences" }
  | { page: "sequence-new"; app: string }
  | { page: "sequence"; sequenceId: string; sessionId: string | null }
  /** Milestone 18: the QA report of a session, optionally with a sequence or a comparison preselected. */
  | { page: "report"; sessionId: string; sequenceId: string | null; against: string | null };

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
  if (h === "/sequences") return { page: "sequences" };
  const seqNew = new RegExp(`^/sequences/new/${APP}$`).exec(h);
  if (seqNew) return { page: "sequence-new", app: seqNew[1] };
  const seq = new RegExp(`^/sequences/${ID}(?:/test/${ID})?$`).exec(h);
  if (seq && seq[1] !== "new") return { page: "sequence", sequenceId: seq[1], sessionId: seq[2] ?? null };
  const saved = new RegExp(`^/saved/events/${ID}$`).exec(h);
  if (saved) return { page: "saved", eventId: saved[1] };
  const cmp = new RegExp(`^/runs/${ID}/compare/${ID}$`).exec(h);
  if (cmp) return { page: "compare", runId: cmp[1], baselineId: cmp[2] };
  const r = new RegExp(`^/rules/${APP}$`).exec(h);
  if (r) return { page: "rules", app: r[1] };
  const rep = new RegExp(`^/sessions/${ID}/report(?:\\?([^#]*))?$`).exec(h);
  if (rep) {
    const q = new URLSearchParams(rep[2] ?? "");
    const id = (v: string | null) => (v !== null && new RegExp(`^${ID}$`).test(v) ? v : null);
    return { page: "report", sessionId: rep[1], sequenceId: id(q.get("sequence")), against: id(q.get("against")) };
  }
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
  sequences: () => "#/sequences",
  newSequence: (app: string) => `#/sequences/new/${encodeURIComponent(app)}`,
  report: (sessionId: string, opts: { sequence?: string | null; against?: string | null } = {}) => {
    const q = new URLSearchParams();
    if (opts.sequence) q.set("sequence", opts.sequence);
    if (opts.against) q.set("against", opts.against);
    const qs = q.toString();
    return `#/sessions/${encodeURIComponent(sessionId)}/report${qs ? `?${qs}` : ""}`;
  },
  sequence: (id: string, sessionId?: string | null) => `#/sequences/${encodeURIComponent(id)}${sessionId ? `/test/${encodeURIComponent(sessionId)}` : ""}`,
};

/** The Live debugger page shows the device drawer open (the `devices` route). */
export const deviceDrawerOpen = (r: Route) => r.page === "devices";

/** Nav highlighting: a session's timeline and an event page belong to Sessions; the device drawer to Live. */
export function navSection(r: Route): "live" | "sessions" | "saved" | "runs" | "sequences" | "rules" | "settings" {
  if (r.page === "session" || r.page === "event" || r.page === "sessions" || r.page === "report") return "sessions";
  if (r.page === "compare") return "runs";
  if (r.page === "sequence" || r.page === "sequence-new") return "sequences";
  return r.page === "devices" ? "live" : r.page;
}
