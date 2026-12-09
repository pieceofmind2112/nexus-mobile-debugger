import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createActions } from "./app/actions.ts";
import { App } from "./app/App.tsx";
import { RuntimeProvider } from "./app/context.tsx";
import { watchSaved } from "./app/saved-sync.ts";
import { initialState } from "./app/state.ts";
import { AgentClient, wsUrlFor } from "./app/sync.ts";
import { createApi } from "./lib/api.ts";
import { loadPrefs, savePrefs } from "./lib/prefs.ts";
import { createStore } from "./lib/store.ts";
import { applyTheme, createThemeStore, DEFAULT_THEME, DEFAULT_WIN98_SCHEME } from "./lib/theme.ts";
import { fetchAgentToken, readAgentToken } from "./lib/token.ts";
import "./styles/index.css";

const prefs = loadPrefs();
// Before the first render. The inline script in index.html has already set a
// stored dark or Windows 98 theme before the first paint (Milestone 10); this
// applies the same stored values again, so the two always agree.
const theme = createThemeStore({ theme: prefs.theme ?? DEFAULT_THEME, win98Scheme: prefs.win98Scheme ?? DEFAULT_WIN98_SCHEME });
applyTheme(document.documentElement, theme.get());
// Replaced (in memory only) when the agent restarts with a new token.
let token = readAgentToken();
const store = createStore(initialState({ packageName: prefs.packageName ?? "", deviceId: prefs.deviceId ?? null, packageByDevice: prefs.packageByDevice }));
const api = createApi(() => token);
const client = new AgentClient({
  store, api, token, wsUrl: wsUrlFor(window.location),
  refreshToken: () => fetchAgentToken(),
  onTokenChanged: (t) => {
    token = t;
  },
});
const actions = createActions({ store, api, refresh: () => client.refresh() });

let saved = JSON.stringify({ p: prefs.packageName, d: prefs.deviceId, t: theme.get() });
let recent = prefs.recentPackages ?? [];
const persist = () => {
  const s = store.get();
  const active = s.capture?.captures.map((c) => c.packageName) ?? [];
  const nextRecent = [...new Set([...active, ...recent])].slice(0, 10);
  const key = JSON.stringify({ p: s.packageName, d: s.selectedDeviceId, r: nextRecent, t: theme.get(), m: s.packageByDevice });
  if (key === saved) return;
  saved = key;
  recent = nextRecent;
  const { theme: t, win98Scheme } = theme.get();
  savePrefs({ packageName: s.packageName, deviceId: s.selectedDeviceId, recentPackages: recent, packageByDevice: s.packageByDevice, theme: t, win98Scheme });
};
store.subscribe(persist);
theme.subscribe(() => {
  applyTheme(document.documentElement, theme.get());
  persist();
});

// Milestone 12 / 15: the saved ids and run count follow the agent (nav counts, row marks).
watchSaved(store, actions.loadSaved);
client.start();
window.addEventListener("beforeunload", () => client.stop());
// Dev server only (stripped from builds): lets a developer drop the socket to exercise reconnect recovery.
if (import.meta.env.DEV) Object.assign(window, { __nexusMobile: { client, store } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RuntimeProvider value={{ store, actions, client, api, theme }}>
      <App recentPackages={() => recent} />
    </RuntimeProvider>
  </StrictMode>,
);
