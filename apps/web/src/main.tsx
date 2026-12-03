import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createActions } from "./app/actions.ts";
import { App } from "./app/App.tsx";
import { RuntimeProvider } from "./app/context.tsx";
import { initialState } from "./app/state.ts";
import { AgentClient, wsUrlFor } from "./app/sync.ts";
import { createApi } from "./lib/api.ts";
import { loadPrefs, savePrefs } from "./lib/prefs.ts";
import { createStore } from "./lib/store.ts";
import { fetchAgentToken, readAgentToken } from "./lib/token.ts";
import "./styles/index.css";

const prefs = loadPrefs();
// Replaced (in memory only) when the agent restarts with a new token.
let token = readAgentToken();
const store = createStore(initialState({ packageName: prefs.packageName ?? "", deviceId: prefs.deviceId ?? null }));
const api = createApi(() => token);
const client = new AgentClient({
  store, api, token, wsUrl: wsUrlFor(window.location),
  refreshToken: () => fetchAgentToken(),
  onTokenChanged: (t) => {
    token = t;
  },
});
const actions = createActions({ store, api, refresh: () => client.refresh() });

let saved = JSON.stringify({ p: prefs.packageName, d: prefs.deviceId });
let recent = prefs.recentPackages ?? [];
store.subscribe(() => {
  const s = store.get();
  const active = s.capture?.captures.map((c) => c.packageName) ?? [];
  const nextRecent = [...new Set([...active, ...recent])].slice(0, 10);
  const key = JSON.stringify({ p: s.packageName, d: s.selectedDeviceId, r: nextRecent });
  if (key === saved) return;
  saved = key;
  recent = nextRecent;
  savePrefs({ packageName: s.packageName, deviceId: s.selectedDeviceId, recentPackages: recent });
});

client.start();
window.addEventListener("beforeunload", () => client.stop());
// Dev server only (stripped from builds): lets a developer drop the socket to exercise reconnect recovery.
if (import.meta.env.DEV) Object.assign(window, { __ga4md: { client, store } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RuntimeProvider value={{ store, actions, client, api }}>
      <App recentPackages={() => recent} />
    </RuntimeProvider>
  </StrictMode>,
);
