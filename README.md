# GA4 Mobile Debugger

Local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices.

**Status:** Milestone 3 (Event Inspector, session history, Session Timeline, export and import) is complete and verified on a real Galaxy S21. Milestone 2 (browser UI: Device Manager and Live Event Stream) and Milestone 1 (Android capture agent) are complete. Milestone 0 findings, including the iOS answers: [docs/technical-spike.md](docs/technical-spike.md). QA rules are Milestone 4; iOS capture is Milestone 5.

## Layout

```text
packages/event-engine   shared types + Zod schemas, Android (incremental) and iOS parsers, Vitest tests
                        src/protocol.ts: the agent <-> UI wire contract (REST shapes, versioned WebSocket messages)
                        src/export-format.ts: session/event export files and import validation
                        src/redact.ts: redaction rules shared by `pnpm redact` and the export dialog
packages/capture-agent  adb client, logcat collector, SQLite (node:sqlite) with migrations, Fastify API + WebSocket
apps/web                React + Vite + Tailwind UI: Device Manager, Live Event Stream, Event Inspector,
                        Sessions (history), Session Timeline, export/import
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
   * Click a row, or use ↑/↓, to open it in the **Event Inspector** on the right. Drag the divider (or focus it and use ←/→) to resize it; the width is remembered.
   * If the session has more than 1000 events, a banner says how many older ones are not loaded and links to the session's timeline, which reads them all.
4. **Stop capture.** The result shows whether the log tags were restored and whether debug mode is still on.
5. **Sessions.** Every capture is kept locally until you delete it. Open one to see its **Session Timeline**, export it, or import a file someone sent you.

The page treats the agent's REST API as the source of truth:

* On every connection and reconnection it re-reads devices, capture status and the newest 1000 events of the session it shows.
* It then applies the WebSocket messages that arrived during that read, de-duplicated by event id.
* A dropped socket or a page reload loses nothing the agent stored.

Values captured from the device are rendered as text, never as HTML. The linter forbids `dangerouslySetInnerHTML` and `innerHTML`.

### Event Inspector

Shown beside the Live list and the Session Timeline, and on its own page (`#/events/<id>`).

* **Header:** event name (and the short name the SDK logged), device time as logged plus its ISO reading, received time, platform, device, app package and version, session.
* **Confidence, attribution, warnings:** how sure the parser is, how the event was attributed to the app (spike doc §2.4), and every parser warning, in full.
* **Parameters:** one row per parameter, in logged order: name, the **exact raw text** from the log, and the type. A type is only shown as known when the device said so (an upload dump); otherwise it is `unknown` and the value is never converted. Copy any raw value with one click.
* **Raw ⇄ normalized:** the raw log line next to the normalized parameters, with each value highlighted where it occurs in the line. *in log ✓* means the exact `name=value` text was found in the event's log line.
* **Tree:** the normalized event as an expandable JSON tree (expand/collapse all).
* **JSON:** the normalized event exactly as the agent stored it. **Copy event JSON** copies it.
* **Items:** an `items` table is shown only when the parser stored `items` as a typed array of objects. Android verbose logging has not been seen to log nested `items` (spike doc §2.5), so with today's captures `items` shows as its raw text. See *Limitations*.
* **Evidence:** every raw log line behind the event, with its role: *context* (a nearby line used to attribute the event to the app), *event* (the `Logging event` line), *typed source* (the upload dump that gave types).
* **Export event JSON** saves the event with its evidence (see *Export and import*).

### Sessions and the Session Timeline

* **Sessions** (`#/sessions`) lists every stored capture, newest first, 50 per page: start time, device, app and version, status, duration and counts (events, rejected, diagnostics, raw lines). Imported sessions are marked.
* **Delete** asks for confirmation and removes the session with its raw lines, events, rejected events and diagnostics. It is refused (409 `session_active`) while that session is still capturing.
* **Session Timeline** (`#/sessions/<id>`):
  * the session's metadata: device, OS, app, versions, parser version, the collector command, status and end reason;
  * events in device-time order, oldest first, every stored event (not only the newest 1000);
  * rejected events in place by device time, and agent diagnostics after the event whose raw lines come just before theirs; diagnostics with no raw lines are listed at the top for the whole session;
  * expand a row to see its parameters, or expand/collapse all; click a row to open it in the inspector; ↑/↓ move between events; the URL keeps the selected event, so a link reopens it;
  * search (`/`) over event names, parameter names, raw values, typed values, warnings, rejected reasons and diagnostics; matching parameters are marked; toggles hide rejected events or diagnostics;
  * **Export CSV** exports the events currently shown; **Export session** saves the whole session as JSON.
* A *session* here is one local capture. The tool does not work out or show a GA4 `session_id`; `ga_session_id` appears only as the parameter the SDK logged.

### Export and import

All files are written and read on this computer only. **Exported files contain raw device log lines exactly as captured, including lines other apps logged through the shared Google Play services process. Never commit one unless it is redacted.**

**Session JSON** (`ga4md-session-<id>.json`): lossless, and reopens in this tool.

```text
{ format: "ga4md.session", formatVersion: 1, eventModelVersion: 1,
  exportedAt, agentVersion, parserVersions: { android, ios },
  redaction: null | { rules, replacements },
  session, device, rawRecords[], events[{ event, typesUpgraded, evidence[{ rawRecordId, role }] }],
  rejectedEvents[], diagnostics[] }
```

**Event JSON** (`ga4md-event-<name>-<id>.json`): one event and its evidence lines with roles, plus the same version fields (`format: "ga4md.event"`). For reading and sharing; it cannot be imported as a session.

**CSV** (UTF-8 with BOM, CRLF, every field quoted): one row per event parameter; an event with no parameters gets one row with empty parameter columns. Columns:

```text
session_id, event_id, event_name, device_time_text, device_time_iso, received_at, platform, device_id,
app_package, app_version, param_index, param_name, param_short_name, raw_value, type, type_source,
value_json, confidence, attribution, record_kind, parser_version, warnings_json
```

`raw_value` is the exact logged text. **Values are not escaped against spreadsheet formulas**: a value logged as `=…`, `+…`, `-…` or `@…` may be evaluated if you open the file in Excel, Numbers or Sheets. Import it as text, or open it in a text editor, if the capture may contain such values.

**Redact identifiers** (export dialog): applies the same rules as `pnpm redact`, consistently across raw lines and parameters, and shows a preview with counts per rule and before/after samples before you save:

| Rule | Replaces |
|---|---|
| `gmp_app_id` | Firebase app ids (`1:…:android:…`, `1:…:ios:…`) |
| `uuid` | UUIDs (advertising id, app-generated ids) |
| `ga_session_id` | `ga_session_id` / `_sid` values |
| `instance_ids` | upload-batch identity fields (`app_instance_id`, `firebase_instance_id`, `resettable_device_id`, `dev_cert_hash`, `consent_*`) |
| `device_serial` | the device serial (becomes `REDACTED-DEVICE-1`) |

Event names and every other value are kept as logged. Redaction is not anonymisation: read the preview.

**Import** (Sessions → Import, or `POST /api/sessions/import`):

* Files up to 64 MiB. The whole file is checked before anything is written, and written in one transaction: a failed import stores nothing.
* Checks: format and versions, the shape of every record (unknown fields are refused), size limits (1M raw lines, 250k events, nesting depth 64), and that every reference in the file resolves (events and diagnostics to raw lines, events to the session and device).
* Events are stored exactly as in the file; re-exporting an imported session gives the same content (only `exportedAt` and the session's `imported_at` differ).
* **Already in history** (409 `session_exists`): the UI offers to open the stored one, or to **Import as a copy** (`?as=copy`), which gives the session, events, rejected events and diagnostics new ids, and raw lines new ids where needed.
* **Ids taken by another session** (409 `id_conflict`): import as a copy.
* A file exported while the capture was still running is stored as `aborted` with end reason `imported_snapshot_of_active_capture`. An import never touches a device.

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
| GET | `/api/sessions` | `?limit=1–1000 (default 200)&offset=`; newest first, with device, app version and counts; returns `total` |
| GET | `/api/sessions/:id` | one session with counts |
| GET | `/api/sessions/:id/events` | `?order=asc\|desc&limit=&offset=&name=`; returns `total` |
| GET | `/api/sessions/:id/rejected-events`, `/diagnostics`, `/raw-records` | |
| GET | `/api/events/:id` | normalized event + raw evidence |
| GET | `/api/sessions/:id/export` | session JSON (`ga4md.session`), as an attachment |
| POST | `/api/sessions/import` | body: a session export file (≤ 64 MiB); `?as=copy` for new ids; 201 with the new session and counts; 400 with `issues` if invalid; 409 `session_exists` / `id_conflict`; 413 `too_large` |
| DELETE | `/api/sessions/:id` | 204; 409 `session_active` while the capture runs |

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
| UI: "N older events … not loaded" | The Live page keeps the newest 1000 events. Follow the link to the Session Timeline, which reads every stored event. |
| UI: *Token refused* right after you started the agent again | The page still has the old token. Reload it. |
| Import: *already in the local history* | That session is stored already. Open it, or choose **Import as a copy**. |
| Import: ids already stored in another session (`id_conflict`) | Choose **Import as a copy**. |
| Import: *not a session export* | The file is an event export or another JSON file. Only `ga4md.session` files import. |
| Import: `unsupported_version` | The file was made by a newer version of this tool. |
| Import: `invalid_export` / `inconsistent_export` | The file was edited or truncated. The message lists the first problems found. Nothing was stored. |
| Import: `too_large` (413) | The file is over 64 MiB. |
| Delete refused: `session_active` | Stop the capture first. |
| CSV opens with values turned into formulas or numbers | Import the CSV as text in the spreadsheet; the file holds the exact logged text. |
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

## Limitations

* **Nested `items` is not verifiable yet.** No real capture so far has logged nested `items` through Android verbose logging (spike doc §2.5), so the parser has no real format to read and none has been invented. The inspector's items table is tested only with model-level data labelled *SYNTHETIC — NOT DEVICE OUTPUT*; with real captures `items` shows as its raw logged text.
* Local logging shows what the SDK logged on the device. **It does not prove that GA4 received or accepted an event.**
* Parameter types are `unknown` unless an upload dump on the device gave them. Values are never converted.
* iOS capture is Milestone 5; QA rules are Milestone 4.

## Fixtures

Captured device logs must be redacted before committing:

```bash
pnpm redact <raw.log> fixtures/<platform>/<name>.log   # rules: packages/event-engine/src/redact.ts
pnpm parse:android fixtures/android/<file>.log [package] [--json]
```
