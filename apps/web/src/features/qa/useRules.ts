/** Reads an app's QA rules from the agent, again whenever the agent announces a change (`rules.updated`). */
import { useEffect, useState } from "react";
import type { EventRule, StoredRuleSet } from "@nexus-mobile/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { createStore } from "../../lib/store.ts";

export type RulesLoad = { state: "none" } | { state: "loading" } | { state: "ok"; data: StoredRuleSet } | { state: "error"; message: string };

export function useRules(app: string | null): RulesLoad {
  const api = useApi();
  const changed = useApp((s) => (app ? (s.rulesChangedAt[app] ?? null) : null));
  const [load, setLoad] = useState<{ key: string; value: RulesLoad } | null>(null);
  const key = `${app ?? ""}#${changed ?? ""}`;
  useEffect(() => {
    if (!app) return;
    let live = true;
    api.rules(app).then(
      (data) => live && setLoad({ key, value: { state: "ok", data } }),
      (e: unknown) => live && setLoad({ key, value: { state: "error", message: e instanceof Error ? e.message : String(e) } }),
    );
    return () => {
      live = false;
    };
  }, [api, app, key]);
  if (!app) return { state: "none" };
  if (!load) return { state: "loading" };
  // Keep showing the previous rules of the same app while a re-read runs.
  if (load.key !== key && !load.key.startsWith(`${app}#`)) return { state: "loading" };
  return load.value;
}

/**
 * A change waiting for the QA Rules page to put it in the editor (not saved):
 * a rule started from an event in the Inspector, or a parameter to treat as
 * volatile from a run comparison (Milestone 13).
 */
export type RulesDraft = { app: string; kind: "event_rule"; rule: EventRule; fromEventId: string } | { app: string; kind: "volatile"; parameter: string };
export const draftRuleStore = createStore<RulesDraft | null>(null);
