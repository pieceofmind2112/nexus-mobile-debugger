import { createContext, useContext, type ReactNode } from "react";
import type { Api } from "../lib/api.ts";
import { useStore, type Store } from "../lib/store.ts";
import type { Theme, ThemeStore } from "../lib/theme.ts";
import type { Actions } from "./actions.ts";
import type { AgentClient } from "./sync.ts";
import type { AppState } from "./state.ts";

interface Runtime {
  store: Store<AppState>;
  actions: Actions;
  client: AgentClient;
  api: Api;
  theme: ThemeStore;
}

const Ctx = createContext<Runtime | null>(null);

export function RuntimeProvider({ value, children }: { value: Runtime; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRuntime(): Runtime {
  const r = useContext(Ctx);
  if (!r) throw new Error("RuntimeProvider missing");
  return r;
}

export function useApp<T>(selector: (s: AppState) => T): T {
  return useStore(useRuntime().store, selector);
}

export function useActions(): Actions {
  return useRuntime().actions;
}

export function useApi(): Api {
  return useRuntime().api;
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const { theme } = useRuntime();
  return [useStore(theme, (t) => t), theme.set];
}
