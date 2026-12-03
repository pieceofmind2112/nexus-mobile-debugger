# GA4 Mobile Debugger

Local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices.

**Status:** Milestone 2 (browser UI: Device Manager and Live Event Stream) is complete and verified on a real Galaxy S21. Milestone 1 (Android capture agent) is complete. Milestone 0 findings, including the iOS answers: [docs/technical-spike.md](docs/technical-spike.md). The Event Inspector and session history are Milestone 3.

## Layout

```text
packages/event-engine   shared types + Zod schemas, Android (incremental) and iOS parsers, Vitest tests
                        src/protocol.ts: the agent <-> UI wire contract (REST shapes, versioned WebSocket messages)
packages/capture-agent  adb client, logcat collector, SQLite (node:sqlite) with migrations, Fastify API + WebSocket
apps/web                React + Vite + Tailwind UI: Device Manager, Live Event Stream
fixtures/               redacted real device captures (never commit raw captures)
scripts/redact-fixture.ts
```

## Setup

Requires Node ≥ 25 (it runs `.ts` directly and has `node:sqlite` built in), pnpm, and `adb` (`brew install --cask android-platform-tools`). For iOS: `idevicesyslog` (`brew install libimobiledevice`).

```bash
pnpm install
pnpm test        # Vitest (agent, event engine, UI logic)
pnpm typecheck   # tsc --noEmit for every package and the web app
pnpm lint        # oxlint (no warnings allowed)
```

## Run the web UI

### Development (two processes, one command)

```bash
pnpm dev
```

Open **http://127.0.0.1:5173**. This starts the agent on `127.0.0.1:4173` and Vite on `127.0.0.1:5173`:

* Vite proxies `/api` (REST and the `/api/ws` WebSocket) to the agent, so the page is same-origin with the API. The agent sends no CORS headers.
* `pnpm dev` adds `http://127.0.0.1:5173` and `http://localhost:5173` to `GA4MD_ALLOWED_ORIGINS`. The agent still checks `Origin` on every request and on the WebSocket handshake.
* The Vite dev plugin reads the token file on every page load and puts it in a `<meta>` tag of `index.html`. Vite runs with `cors: false`, so no other origin can read that page.
* Ctrl-C stops both. The agent stops any capture and restores the device log tags first.

### Single process (built UI served by the agent)

```bash
pnpm build:web   # writes apps/web/dist
pnpm agent
```

Open **http://127.0.0.1:4173**. The agent serves `apps/web/dist` (override with `GA4MD_WEB_DIST`) and adds the token to `index.html` on each request:

* `Cache-Control: no-store`
* a strict CSP (`script-src 'self'`, `frame-ancestors 'none'`)
* `X-Frame-Options: DENY`

Without a build, `/` explains how to start the UI and does not reveal the token.

### How the browser gets the token

The token reaches the page only through `index.html`. It never appears in a URL, `localStorage` or a cookie, and the page keeps it in memory.

* **REST:** the page sends `Authorization: Bearer <token>`.
* **WebSocket:** browsers cannot set headers on a WebSocket, so the page offers two subprotocols, `ga4md.v1` and `ga4md.token.<token>`. The agent answers with `ga4md.v1` only. A missing or wrong token gets `401`, and a foreign `Origin` gets `403`, both before the upgrade.
* **Agent restart:** the agent issues a new token each time it starts, so after a restart the page says *Token refused* and asks you to reload.

### Using it

1. **Devices.** Select the phone and enter the package name, for example `com.chickfila.play`.
   * Readiness shows six separate states: detected, authorized, app selected, debug mode, log stream active, events parsed.
   * Problems give the exact fix and commands.
2. **Start capture.** This sets verbose logging and relaunches the app. **Keep the phone unlocked.** It does **not** turn on Firebase debug mode.
3. **Live Events.**
   * The newest event is at the top.
   * Search with `/`. Filter by event name, or by capture status (parse warnings, typed from an upload dump, types unknown).
   * **Pause display** (`p`) freezes the list. Capture continues, and the button shows how many new events are waiting.
   * **Clear visible** hides the listed events and deletes nothing; **Show cleared** brings them back.
   * Click a row, or use ↑/↓, to see its parameters as the exact logged text.
4. **Stop capture.** The result shows whether the log tags were restored and whether debug mode is still on.

The page treats the agent's REST API as the source of truth:

* On every connection and reconnection it re-reads devices, capture status and the newest 1000 events of the session it shows.
* It then applies the WebSocket messages that arrived during that read, de-duplicated by event id.
* A dropped socket or a page reload loses nothing the agent stored.

Values captured from the device are rendered as text, never as HTML. The linter forbids `dangerouslySetInnerHTML` and `innerHTML`.

**Debug mode in the UI** is an explicit opt-in:

* The panel always shows the device's current `debug.firebase.analytics.app` value.
* To enable it, you read the agent's description in a dialog and tick an acknowledgement that `debug_mode` events go to the **production** GA4 property and the BigQuery export. Only then is `acknowledgeProductionImpact: true` sent.
* While it is on, the panel offers **Disable debug mode**.

## Run the Android capture agent

```bash
pnpm agent
```

It listens on `http://127.0.0.1:4173` only. On start it writes a per-launch API token to `~/.ga4-mobile-debugger/agent-token` (mode 0600). The database is `~/.ga4-mobile-debugger/agent.sqlite`. Env overrides: `GA4MD_DATA_DIR`, `GA4MD_PORT`, `GA4MD_ADB`, `GA4MD_ALLOWED_ORIGINS`.

```bash
T=$(cat ~/.ga4-mobile-debugger/agent-token)
curl -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/devices
curl -X POST -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"packageName":"com.example.app"}' http://127.0.0.1:4173/api/devices/<serial>/capture/start
curl -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/capture/status
curl -H "Authorization: Bearer $T" "http://127.0.0.1:4173/api/sessions/<session>/events"
curl -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/events/<event>          # event + raw evidence lines
curl -X POST -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/devices/<serial>/capture/stop
```

What a capture does:

1. Sets `log.tag.FA` and `log.tag.FA-SVC` to `VERBOSE` (and checks them).
2. Starts `adb -s <serial> logcat -v threadtime,year,zone,uid -T <device time> -s FA:V FA-SVC:V`.
3. Force-stops and relaunches the app as Android user 0, so its `App measurement enabled …` line is captured. Pass `"relaunch": false` to skip this. **Keep the phone unlocked**: a relaunch on a locked screen gets paused at once and the app's startup events are not logged.

On stop, or on agent shutdown (Ctrl-C), it restores both tags with `setprop log.tag.FA '""'` and checks them with `getprop`. If the device is unplugged at that moment, the restore is retried automatically when it reconnects; `/api/capture/status` lists any pending restores.

Events are logged by the Google Play services process (`FA-SVC`), which handles every app on the device. The agent attributes them per (pid, thread) as described in the spike doc §2.4, and keeps only the selected package's events from the personal profile. Every raw line is stored, linked to the events, rejected events (`Invalid public event name …`) and diagnostics it produced. Parameter values are the exact logged text, typed `unknown`.

### Endpoints

| Method | Endpoint | |
|---|---|---|
| GET | `/api/health` | no token needed; includes `protocolVersion` |
| GET | `/api/ws` | WebSocket: typed, versioned `AgentMessage`s (see below) |
| GET | `/api/devices` | `status`: `adb_missing` / `no_device` / `ok`; each device `connected` / `unauthorized` / `offline` / `unknown` |
| POST | `/api/devices/:id/capture/start` | `{ packageName, relaunch? }`; 409 if a capture already runs on the device |
| POST | `/api/devices/:id/capture/stop` | reports the tag restore and whether debug mode is still on |
| GET | `/api/capture/status` | `captures` (running), `ended` (last ended capture per device, so a failure stays visible), `pendingCleanups` |
| GET | `/api/devices/:id/debug-mode` | current `debug.firebase.analytics.app` value |
| POST | `/api/devices/:id/debug-mode/enable` | `{ packageName, acknowledgeProductionImpact: true }` |
| POST | `/api/devices/:id/debug-mode/disable` | `setprop debug.firebase.analytics.app .none.` |
| GET | `/api/sessions`, `/api/sessions/:id` | |
| GET | `/api/sessions/:id/events` | `?order=asc\|desc&limit=&offset=&name=`; returns `total` |
| GET | `/api/sessions/:id/rejected-events`, `/diagnostics`, `/raw-records` | |
| GET | `/api/events/:id` | normalized event + raw evidence |
| DELETE | `/api/sessions/:id` | 409 while the capture runs |

Security:

* The agent binds to loopback only, and `Host` must be the loopback address.
* A foreign `Origin` is refused, on REST and on the WebSocket handshake.
* Every `/api` route except health needs the token. Request bodies must be JSON.
* Outside `/api` the agent serves the built UI, GET only.
* Only fixed command templates reach adb, as argument arrays. Package names are validated before they reach `adb shell`.

#### WebSocket messages (`packages/event-engine/src/protocol.ts`)

Every message is `{ v: 1, seq, at, type, payload }`. The first message is always `hello`. The UI refuses a version it does not know.

| `type` | When |
|---|---|
| `hello` | On connect: protocol version, agent version, agent start time |
| `devices.updated` | When the adb device list or a device state changes. The agent polls `adb devices` every 2 s, only while a browser is connected |
| `capture.status` | On every capture state change, and at most once a second while counts change |
| `event.created` | After the event row is committed (it can already be read over REST) |
| `event.updated` | When upload-batch types are applied to a stored event |
| `parser.warning` | A parser or agent diagnostic with severity warning or error |
| `agent.error` | For example, the device poll failed |

A client that falls too far behind is disconnected (code 1013); it then reconnects and re-reads over REST.

### Firebase debug mode (Android): explicit opt-in only

Not needed for capture: verbose logging alone shows every event in real time. Debug mode makes uploads immediate and so produces typed upload dumps quickly. **On a production build it sends `debug_mode` events to the production GA4 property, and those events still land in the BigQuery export.** It persists until disabled.

```bash
adb shell setprop debug.firebase.analytics.app <package>
adb shell setprop debug.firebase.analytics.app .none.   # disable
```

### Troubleshooting

| Symptom | Fix |
|---|---|
| `adb_missing` | Install platform-tools or set `GA4MD_ADB`. |
| device `unauthorized` | Unlock the phone and accept "Allow USB debugging?". |
| `pm` SecurityException | The agent always passes `--user 0` (devices with a work profile need it). |
| capture state `device_disconnected` | Reconnect the cable. The collector resumes where it stopped, without duplicates. |
| `failed` with `collector_failed` | logcat exited repeatedly; see `stderrTail` in `/api/capture/status`. Tags are restored anyway. |
| tags left VERBOSE (agent killed with SIGKILL) | Restored automatically on the next agent start when the device is connected, or run `adb shell setprop log.tag.FA '""'` and the same for `log.tag.FA-SVC`. |
| UI: *Token refused* | The agent was restarted and has a new token. Reload the page. |
| UI: *Agent offline* | Start it (`pnpm dev` or `pnpm agent`). The page retries every 0.5–10 s. |
| UI: `bad_origin` (403) when running Vite on its own | Use `pnpm dev`, or start the agent with `GA4MD_ALLOWED_ORIGINS=http://127.0.0.1:5173`. |
| UI: blank page at :4173 saying *web UI is not built* | Run `pnpm build:web`, or use `pnpm dev` and open :5173. |
| UI: "N older events … not loaded" | The page loads the newest 1000 events of a session; full history browsing is Milestone 3. |
| No startup events after Start capture | The phone was locked, so the relaunch was paused. Unlock it, stop, and start again. |

## iOS: capture by hand (agent support is Milestone 5)

**Events only appear while the app is in Firebase debug mode** (spike doc §3.3). With Developer Mode on:

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer   # if xcode-select points at the CLT
xcrun devicectl device info apps --device <id> --include-all-apps
xcrun devicectl device process launch --terminate-existing --device <id> <bundle-id> -- -FIRDebugEnabled   # note the --
idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics      # do NOT use -p <process>: it printed nothing
```

`-- -FIRDebugDisabled` turns debug mode off for that launch only (Firebase iOS SDK 12.12.0). Look for `[FirebaseAnalytics][I-ACS023051] Logging event:` records. Different apps can share a process name; attribute records by pid.

## Fixtures

Captured device logs must be redacted before committing:

```bash
pnpm redact <raw.log> fixtures/<platform>/<name>.log
pnpm parse:android fixtures/android/<file>.log [package] [--json]
```
