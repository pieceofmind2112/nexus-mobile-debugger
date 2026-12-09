/**
 * Keeps the saved state (nav counts, the saved marks on Live and Timeline rows)
 * in step with the agent. It re-reads the saved event ids and the run count:
 *
 * - when the page connects or reconnects, and after an agent restart (Milestone 12);
 * - when sessions are deleted (Milestone 12);
 * - on every `saved.changed` (Milestone 15): a save, unsave, run change or
 *   delete in this tab or any other open page.
 *
 * It replaces Milestone 12's `SavedSync` component, so the tests can drive it
 * without rendering.
 */
import type { Store } from "../lib/store.ts";
import type { AppState } from "./state.ts";

/** What re-reads the saved state; null while not connected. */
export function savedSyncKey(s: AppState): string | null {
  if (s.connection.kind !== "live") return null;
  return JSON.stringify([s.agent?.startedAt ?? null, s.sessionsChangedAt, s.savedChangedAt]);
}

/** Calls `loadSaved` whenever savedSyncKey changes to a non-null value. Returns the unsubscribe. */
export function watchSaved(store: Store<AppState>, loadSaved: () => Promise<void>): () => void {
  let last: string | null = null;
  const check = () => {
    const key = savedSyncKey(store.get());
    if (key === last) return;
    last = key;
    if (key !== null) void loadSaved();
  };
  check();
  return store.subscribe(check);
}
