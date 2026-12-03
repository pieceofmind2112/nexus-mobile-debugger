/** Session history helpers. Pure. */
import { ACTIVE_SESSION_STATUSES, checkSessionExport, type CaptureStatus, type SessionSummary } from "@ga4md/event-engine/protocol";

/** The agent's body limit for imports. */
export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

/** True while the agent may still write to the session: it cannot be deleted then. */
export function isSessionActive(s: Pick<SessionSummary, "id" | "status">, capture: CaptureStatus | null): boolean {
  if (ACTIVE_SESSION_STATUSES.includes(s.status)) return true;
  return !!capture?.captures.some((c) => c.sessionId === s.id && ACTIVE_SESSION_STATUSES.includes(c.state));
}

export function statusTone(status: SessionSummary["status"]): "ok" | "warn" | "error" | "info" | "neutral" | "live" {
  switch (status) {
    case "running":
      return "live";
    case "starting":
    case "stopping":
      return "info";
    case "restarting":
    case "device_disconnected":
    case "aborted":
      return "warn";
    case "failed":
      return "error";
    default:
      return "neutral";
  }
}

/** Changes whenever a capture starts or ends (not on every count update), to know when to re-read the list. */
export function captureListKey(capture: CaptureStatus | null): string {
  if (!capture) return "";
  return [...capture.captures, ...capture.ended].map((c) => `${c.sessionId}:${c.state}`).sort().join("|");
}

export type ImportCheck = { ok: true; text: string; sessionId: string; events: number } | { ok: false; message: string; issues: string[] };

/**
 * Checks a picked file before sending it, so obvious mistakes get a quick
 * answer. The agent validates again: this is a convenience, not the guard.
 */
export function precheckImport(text: string, size: number): ImportCheck {
  if (size > MAX_IMPORT_BYTES) return { ok: false, message: `The file is ${(size / 1024 / 1024).toFixed(1)} MiB; the limit is 64 MiB.`, issues: [] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, message: "The file is not JSON. Pick a session export (.json) saved by this tool.", issues: [] };
  }
  const r = checkSessionExport(data);
  if (!r.ok) return { ok: false, message: `Not an importable session export (${r.code}).`, issues: r.issues };
  return { ok: true, text, sessionId: r.value.session.id, events: r.value.events.length };
}

export function formatLocal(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
