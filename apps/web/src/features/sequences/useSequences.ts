/**
 * Milestone 17: reading sequences and a capture's events.
 * - `useSequences(app)`: the stored sequences (one app, or all), read again
 *   whenever the agent announces a change (`sequences.changed`).
 * - `useSessionEvents(sessionId)`: every stored event of a session, oldest
 *   first, read in pages; `reload()` reads them again.
 */
import { useCallback, useEffect, useState } from "react";
import type { NormalizedEvent, StoredSequence } from "@nexus-mobile/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";

export type Load<T> = { state: "loading" } | { state: "ok"; data: T } | { state: "error"; message: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useSequences(app: string | null): Load<StoredSequence[]> & { reload: () => void } {
  const api = useApi();
  const changed = useApp((s) => (app ? (s.sequencesChangedAt[app] ?? "") : Object.values(s.sequencesChangedAt).join("|")));
  const [nonce, setNonce] = useState(0);
  const [load, setLoad] = useState<Load<StoredSequence[]>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    api.sequences(app).then(
      (r) => live && setLoad({ state: "ok", data: r.sequences }),
      (e: unknown) => live && setLoad({ state: "error", message: message(e) }),
    );
    return () => {
      live = false;
    };
  }, [api, app, changed, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...load, reload };
}

/** Events read for a test page are capped here (the agent's own test reads them all). */
export const MAX_PAGE_EVENTS = 50_000;
const PAGE = 1000;

export function useSessionEvents(sessionId: string | null): { load: Load<NormalizedEvent[]> | null; truncated: boolean; reload: () => void } {
  const api = useApi();
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ key: string; load: Load<NormalizedEvent[]>; truncated: boolean } | null>(null);
  const key = `${sessionId ?? ""}#${nonce}`;
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    (async () => {
      const all: NormalizedEvent[] = [];
      let total = Infinity;
      for (let offset = 0; offset < total && offset < MAX_PAGE_EVENTS; offset += PAGE) {
        const p = await api.eventPage(sessionId, offset, PAGE);
        total = p.total;
        all.push(...p.events);
        if (p.events.length === 0) break;
      }
      return { events: all, truncated: total > all.length };
    })().then(
      (r) => live && setState({ key, load: { state: "ok", data: r.events }, truncated: r.truncated }),
      (e: unknown) => live && setState({ key, load: { state: "error", message: message(e) }, truncated: false }),
    );
    return () => {
      live = false;
    };
  }, [api, sessionId, key]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  if (!sessionId) return { load: null, truncated: false, reload };
  // Keep showing the previous read of the same session while it reloads.
  if (!state || !(state.key === key || state.key.startsWith(`${sessionId}#`))) return { load: { state: "loading" }, truncated: false, reload };
  return { load: state.load, truncated: state.truncated, reload };
}
