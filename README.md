# GA4 Mobile Debugger

Local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices.

**Status:** Milestone 5 (iOS capture over USB: device discovery, stream-only capture and opt-in relaunch in Firebase debug mode, attribution by pid, the same storage, UI, export and QA rules as Android) is complete and verified on a real iPhone 16 Pro. Milestone 4 (QA rules: per-app rule sets, findings in the Live stream, Inspector and Session Timeline, findings in session exports) is complete and verified on a real Galaxy S21. Milestone 3 (Event Inspector, session history, Session Timeline, export and import), Milestone 2 (browser UI: Device Manager and Live Event Stream) and Milestone 1 (Android capture agent) are complete. Milestone 0 findings, including the iOS answers: [docs/technical-spike.md](docs/technical-spike.md).

## Layout

```text
packages/event-engine   shared types + Zod schemas, Android (incremental) and iOS parsers, Vitest tests
                        src/protocol.ts: the agent <-> UI wire contract (REST shapes, versioned WebSocket messages)
                        src/export-format.ts: session/event export files and import validation
                        src/redact.ts: redaction rules shared by `pnpm redact` and the export dialog
                        src/qa/: QA rule format (rules.ts) and the deterministic rule engine (evaluate.ts),
                        run by both the agent and the browser
packages/capture-agent  capture adapters (src/adapters/: shared child-process collector; ios/: libimobiledevice +
                        devicectl tools, discovery, pid attribution, iOS capture), adb client and logcat collector,
                        SQLite (node:sqlite) with migrations, Fastify API + WebSocket
apps/web                React + Vite + Tailwind UI: Device Manager, Live Event Stream, Event Inspector,
                        Sessions (history), Session Timeline, export/import, QA Rules
fixtures/               redacted real device captures (never commit raw captures)
scripts/redact-fixture.ts
```

## Setup

Requires Node ≥ 25 (it runs `.ts` directly and has `node:sqlite` built in), pnpm, and `adb` (`brew install --cask android-platform-tools`).

For iPhones (see *iOS capture*):

* `brew install libimobiledevice` (`idevice_id`, `idevicepair`, `ideviceinfo`, `idevicesyslog`; verified with 1.4.0). Enough for stream-only capture.
* Xcode 15 or later, for `devicectl` (verified: Xcode 16.2, devicectl 397.28). Needed to tie events to the app by pid, to check that the app is installed, and to relaunch it in debug mode. If `xcode-select` points at the Command Line Tools, the agent runs devicectl with `DEVELOPER_DIR` set to an Xcode install for its own commands only. It never runs `xcode-select -s`.
* Developer Mode on the iPhone, only for the relaunch (Settings › Privacy & Security › Developer Mode).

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

1. **Devices.** Select the phone and enter the package name (Android, e.g. `com.chickfila.play`) or bundle ID (iPhone, e.g. `com.tactic.cfaplaypilot`). Each device shows its platform; iPhones also show trust and Developer Mode.
   * Readiness shows six separate states: detected, authorized, app selected, debug mode, log stream active, events parsed.
   * Problems give the exact fix and commands.
2. **Start capture.** Android: this sets verbose logging and relaunches the app; it does **not** turn on Firebase debug mode. iPhone: choose *Stream only* (default) or *Relaunch with debug mode* (asks for confirmation first; see *iOS capture*). **Keep the phone unlocked** (and the iPhone trusted).
3. **Live Events.**
   * The newest event is at the top.
   * Search with `/`. Filter by event name, or by capture status (parse warnings, typed from an upload dump, types unknown).
   * **Pause display** (`p`) freezes the list. Capture continues, and the button shows how many new events are waiting.
   * **Clear visible** hides the listed events and deletes nothing; **Show cleared** brings them back.
   * Click a row, or use ↑/↓, to open it in the **Event Inspector** on the right. Drag the divider (or focus it and use ←/→) to resize it; the width is remembered.
   * If the session has more than 1000 events, a banner says how many older ones are not loaded and links to the session's timeline, which reads them all.
   * A QA bar shows the rule revision and the counts of failures, possible duplicates and not-checkable results; rows with findings get badges; a QA filter shows only those rows. The Live page checks the events it has loaded, so the duplicate heuristic cannot see a match among older, unloaded events; the Session Timeline and the export check every stored event.
4. **Stop capture.** The result shows whether the log tags were restored and whether debug mode is still on.
5. **Sessions.** Every capture is kept locally until you delete it. Open one to see its **Session Timeline**, export it, or import a file someone sent you.
6. **QA Rules.** Write the checks for an app (see *QA rules*). Findings appear at once in the Live stream, the Inspector and the Session Timeline, including for sessions captured before the rules were written.

The page treats the agent's REST API as the source of truth:

* On every connection and reconnection it re-reads devices, capture status and the newest 1000 events of the session it shows.
* It then applies the WebSocket messages that arrived during that read, de-duplicated by event id.
* A dropped socket or a page reload loses nothing the agent stored.

Values captured from the device are rendered as text, never as HTML. The linter forbids `dangerouslySetInnerHTML` and `innerHTML`.

### Event Inspector

Shown beside the Live list and the Session Timeline, and on its own page (`#/events/<id>`).

* **Header:** event name (and the short name the SDK logged), device time as logged plus its ISO reading, received time, platform, device, app package or bundle ID and version, session.
* **iOS record** (iOS events only): the process as the syslog header printed it (`CFAPlay(UnityFramework)[1005]`), the bundle ID and executable the pid was resolved to, the Firebase SDK version and log level, whether the SDK marked the event debug + real-time, that the **year and time zone were inferred** (the syslog header has neither) and from which clock, and the SDK's own *Event logged* parameters (I-ACS023072).
* **Confidence, attribution, warnings:** how sure the parser is, how the event was attributed to the app (spike doc §2.4), and every parser warning, in full.
* **Parameters:** one row per parameter, in logged order: name, the **exact raw text** from the log, and the type. A type is only shown as known when the device said so (an upload dump); otherwise it is `unknown` and the value is never converted. Copy any raw value with one click.
* **Raw ⇄ normalized:** the raw log line next to the normalized parameters, with each value highlighted where it occurs in the line. *in log ✓* means the exact parameter text was found in the event's log record (Android `name=value`; iOS the whole line `    name (_short) = value;`).
* **Tree:** the normalized event as an expandable JSON tree (expand/collapse all).
* **JSON:** the normalized event exactly as the agent stored it. **Copy event JSON** copies it.
* **Items:** an `items` table is shown only when the parser stored `items` as a typed array of objects. Android verbose logging has not been seen to log nested `items` (spike doc §2.5), so with today's captures `items` shows as its raw text. See *Limitations*.
* **Evidence:** every raw log line behind the event, with its role: *context* (a nearby line used to attribute the event to the app), *event* (the `Logging event` line or, on iOS, record), *typed source* (the upload dump that gave types), and on iOS *SDK debug mark* (I-ACS023073) and *SDK event logged* (I-ACS023072).
* **QA checks:** every rule result for the event: status, check, target (parameter and its index, or an item path), message, the rule (`rulePath`) and what it expected. Passes are hidden until **show passes**. Failing parameters are also marked in the parameter table. For a possible duplicate, the matched events are links. **Start a rule from this event…** opens *QA Rules* with a draft rule for this event name (see *QA rules*).
* **Export event JSON** saves the event with its evidence and its QA results (see *Export and import*).

### Sessions and the Session Timeline

* **Sessions** (`#/sessions`) lists every stored capture, newest first, 50 per page: start time, device, app and version, status, duration and counts (events, rejected, diagnostics, raw lines). Imported sessions are marked.
* **Delete** asks for confirmation and removes the session with its raw lines, events, rejected events and diagnostics. It is refused (409 `session_active`) while that session is still capturing.
* **Session Timeline** (`#/sessions/<id>`):
  * the session's metadata: device, OS, app, versions, parser version, the collector command, status and end reason;
  * events in device-time order, oldest first, every stored event (not only the newest 1000);
  * rejected events in place by device time, and agent diagnostics after the event whose raw lines come just before theirs; diagnostics with no raw lines are listed at the top for the whole session;
  * expand a row to see its parameters, or expand/collapse all; click a row to open it in the inspector; ↑/↓ move between events; the URL keeps the selected event, so a link reopens it;
  * search (`/`) over event names, parameter names, raw values, typed values, warnings, rejected reasons and diagnostics; matching parameters are marked; toggles hide rejected events or diagnostics;
  * **Export CSV** exports the events currently shown; **Export session** saves the whole session as JSON;
  * a QA line (rule revision, counts, **Edit rules →**), a QA filter (with findings, rule failures, possible duplicates, not checkable), badges on rows with findings, and the findings listed under an expanded row. Search also matches finding messages and rule names.
* A *session* here is one local capture. The tool does not work out or show a GA4 `session_id`; `ga_session_id` appears only as the parameter the SDK logged.

### QA rules

**What a result means.** Every check gives one of four statuses:

* `pass`: the rule held on what the device logged.
* `fail`: it did not.
* `warning`: the duplicate heuristic matched. Only the duplicate check warns.
* `not_checkable`: the capture does not carry what the rule needs. This is neither a pass nor a failure.

**A passing rule describes what the device logged. It does not prove that GA4 received or accepted the event.** No check flags a parameter for not being a GA4 recommended parameter, and there is no "unexpected parameter" check.

Every result names:

* the event (`eventId`, `eventName`);
* the target: the event itself, a parameter with its index in the event (`parameter state (#5)`), or an item path (`items[1].item_id`);
* the rule: a path such as `events[appstate].parameters[state].allowedValues`, and a readable label;
* what the rule expected.

Results never contain a captured value. The UI shows the value from the event, as text.

**Storage and editing.**

* There is one rule set per app package, stored in the agent's SQLite database. An app with no saved rules uses the defaults: only the duplicate heuristic, at 1000 ms.
* Findings are computed when read, never stored. A rule change applies at once to every stored session of that app, including sessions captured earlier.
* Each save gets a new revision. A save carries the revision it was based on. If someone saved in between (another tab, or `curl`), the save is refused with 409 `rules_changed`, and the page shows the change.
* **QA Rules** (`#/rules/<package>`) is a JSON editor with live validation. Its buttons:
  * **Save**, **Revert**, **Format**, **Delete saved rules…**;
  * **Export rules file** saves a `ga4md-rules-<package>.json`;
  * **Import file…** reads a rules file, or the rules inside a session export. The file must be for the same app, and it is not saved until you click **Save**.
* The side panel lists what the current rules check and what each check can conclude.
* **Start a rule from this event…** (Inspector) adds a draft rule for that event name to the editor. The draft marks every parameter the event logged as `required`. It copies no values, and nothing is saved until you click **Save**.

**Format** (`ga4md.rules`, version 1). The schema is strict: an unknown key, a duplicate event rule or a duplicate parameter rule is refused, with the path of the problem.

```jsonc
{
  "format": "ga4md.rules",
  "formatVersion": 1,
  "appIdentifier": "com.example.app",            // must match the app the rules are saved for
  "eventNameConvention": {
    "enabled": true,
    "preset": "snake_case",                       // or "custom" with "pattern": "<JS regex, whole-name match>"
    "maxLength": 40,                              // optional
    "checkAutoEvents": false                      // optional; SDK events (origin auto) are skipped by default
  },
  "duplicates": { "enabled": true, "windowMs": 1000, "ignoreParameters": [] },
  "events": [
    {
      "eventName": "purchase",                    // exact logged name, or the SDK short name
      "description": "optional note",
      "parameters": [
        { "name": "currency", "required": true, "allowedValues": ["USD", "CAD"], "ignoreCase": false },
        { "name": "value", "type": "number", "textFormat": "decimal_text" }
      ],
      "items": {                                  // optional structure check
        "parameter": "items",                     // default "items"
        "minItems": 1,
        "requiredKeys": ["item_id"],
        "requireOneOf": [["item_id", "item_name"]],
        "keyTypes": { "price": "number", "quantity": "integer" }
      }
    }
  ]
}
```

The comments above are for this README only: a rules file is plain JSON. A parameter rule needs at least one of `required`, `type`, `textFormat` or `allowedValues`. `ignoreCase` applies only to `allowedValues`. Parameter names match the logged name or the short name (`ga_screen` or `_sn`).

**The checks, and what each one can and cannot conclude:**

| Check | Rule field | Can conclude | Cannot conclude |
|---|---|---|---|
| Required parameter | `required: true` | `fail` when the logged event has no parameter of that name (or short name). | That the app never sends it (a parameter added after logging would not show). |
| Parameter type | `type`: `string`, `integer`, `number`, `boolean`, `array`, `object` | Pass or fail only when an upload-batch dump on the device stated the type. `number` also accepts `integer`. | With verbose logging alone, every value is logged as text with no type, so the result is `not_checkable`. A value is never converted to guess its type. |
| Logged text format | `textFormat`: `integer_text`, `decimal_text`, `non_empty_text` | Whether the exact logged text looks like an integer, a decimal, or is non-blank. This is labelled as a text check. | The type the app passed: Android prints the Long `3` and the String `"3"` the same way. |
| Allowed values | `allowedValues` (+ `ignoreCase`) | Whether the exact logged text is one of the listed values. The match is case-sensitive unless `ignoreCase` is set. | Anything about values the app formats differently from how they are logged. |
| Event name convention | `eventNameConvention` | Whether the whole logged name matches `snake_case` or your pattern, and is within `maxLength`. SDK events (origin `auto`) are skipped unless `checkAutoEvents` is set. | Names the SDK itself refused. Those are shown as *rejected by SDK* and have no QA results. |
| Items structure | `items` | Only on an `items` value whose type an upload dump stated as an array of objects: `minItems`, `requiredKeys`, `requireOneOf`, `keyTypes`, each failure with its item path. | With today's captures, `items` is only logged text, so the result is `not_checkable`. No verified log format for nested items exists (spike doc §2.5). A Java array identity (`[Landroid.os.Bundle;@…`) is also `not_checkable`. A missing `items` gives no structure result: add a `required` rule for that. |
| Possible duplicate (heuristic) | `duplicates` | `warning` when events of the same session, device, app, name and record kind have identical parameters within `windowMs` of each other. Parameters are compared as sorted (name, exact text) pairs, minus `ignoreParameters`. Matches chain: if A matches B and B matches C, all three are grouped. An event with no device time is `not_checkable`. | That the event is a real duplicate: an app may log the same event twice on purpose. It is never a `fail`. |

Real example (Galaxy S21, `com.chickfila.play`, verbose logging): the app logs `appstate` with `state=focus gained` twice, 13 ms apart, with identical parameters. The heuristic flags this pair. The SDK's own `screen_view` has no `ga_screen`, so a `required` rule on `ga_screen` fails for it.

### Export and import

All files are written and read on this computer only. **Exported files contain raw device log lines exactly as captured, including lines other apps logged through the shared Google Play services process. Never commit one unless it is redacted.**

**Session JSON** (`ga4md-session-<id>.json`): lossless, and reopens in this tool.

```text
{ format: "ga4md.session", formatVersion: 2 (3 for iOS sessions), eventModelVersion: 1,
  exportedAt, agentVersion, parserVersions: { android, ios },
  redaction: null | { rules, replacements },
  session, device, rawRecords[], events[{ event, typesUpgraded, evidence[{ rawRecordId, role }] }],
  rejectedEvents[], diagnostics[],
  qa?: { engineVersion, rulesFormatVersion, computedAt, ruleSet, ruleSetRevision,
         summary: { events, eventsWithFindings, pass, fail, warning, not_checkable },
         findings[] } }
```

* **`qa`** (new in format version 2) holds the findings at export time: every result that is not a pass, computed over every stored event of the session. It also holds the full rule set and revision they were computed with (`ruleSetRevision: null` means the defaults).
* Findings contain no captured values, so redaction does not need to change them.
* Version 1 files have no `qa` section.
* **Format version 3** is used only for sessions that carry the iOS fields: `session.capture_mode` (`stream` / `launch_debug`) and `session.platform_details` (tool versions, devicectl id, Developer Mode, the clock used to infer year and zone). Android sessions are still written as version 2, so older builds keep reading them. Version 3 fields in a version 1 or 2 file are refused.
* Redaction also covers `user_id` values that are not UUIDs, the iOS form of `ga_session_id (_sid)`, iOS `gmp_app_id`s (kept as `…:ios:…`), and the iPhone UDID.

**Event JSON** (`ga4md-event-<name>-<id>.json`): one event and its evidence lines with roles, plus the same version fields (`format: "ga4md.event"`). It also has a `qa` section with every result for that event, passes included, and the rules used. If the rules changed while the export was being read, `qa` is left out and the dialog says so. This file is for reading and sharing; it cannot be imported as a session.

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
* Format versions 1, 2 and 3 import. A version 1 file that contains `qa` is refused.
* A `qa` section is checked: its rule set must be valid and for the session's app, and every finding's event and matched events must be in the file. It is then reported (`qaInFile`: count, engine version, rule revision) but **not stored**. The findings are not trusted: the imported session is checked against *this* machine's rules for the app, like any other session. To see the sender's rules, use QA Rules → **Import file…** with the session file.
* CSV exports are unchanged: they have no QA columns.
* Events are stored exactly as in the file; re-exporting an imported session gives the same content (only `exportedAt` and the session's `imported_at` differ).
* **Already in history** (409 `session_exists`): the UI offers to open the stored one, or to **Import as a copy** (`?as=copy`), which gives the session, events, rejected events and diagnostics new ids, and raw lines new ids where needed.
* **Ids taken by another session** (409 `id_conflict`): import as a copy.
* A file exported while the capture was still running is stored as `aborted` with end reason `imported_snapshot_of_active_capture`. An import never touches a device.

**Debug mode in the UI** is an explicit opt-in:

* The panel always shows the device's current `debug.firebase.analytics.app` value.
* To enable it, you read the agent's description in a dialog and tick an acknowledgement that `debug_mode` events go to the **production** GA4 property and the BigQuery export. Only then is `acknowledgeProductionImpact: true` sent.
* While it is on, the panel offers **Disable debug mode**.

## Run the capture agent

```bash
pnpm agent
```

It listens on `http://127.0.0.1:4173` only. On start it writes a per-launch API token to `~/.ga4-mobile-debugger/agent-token` (mode 0600). The database is `~/.ga4-mobile-debugger/agent.sqlite`. Env overrides: `GA4MD_DATA_DIR`, `GA4MD_PORT`, `GA4MD_ADB`, `GA4MD_IDEVICE_DIR` (folder with the libimobiledevice tools), `GA4MD_DEVELOPER_DIR` (Xcode's `Contents/Developer`, for devicectl), `GA4MD_ALLOWED_ORIGINS`.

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

What an Android capture does:

1. Sets `log.tag.FA` and `log.tag.FA-SVC` to `VERBOSE` (and checks them).
2. Starts `adb -s <serial> logcat -v threadtime,year,zone,uid -T <device time> -s FA:V FA-SVC:V`.
3. Force-stops and relaunches the app as Android user 0, so its `App measurement enabled …` line is captured. Pass `"relaunch": false` to skip this. **Keep the phone unlocked**: a relaunch on a locked screen gets paused at once and the app's startup events are not logged.

On stop, or on agent shutdown (Ctrl-C), it restores both tags with `setprop log.tag.FA '""'` and checks them with `getprop`. If the device is unplugged at that moment, the restore is retried automatically when it reconnects; `/api/capture/status` lists any pending restores.

Events are logged by the Google Play services process (`FA-SVC`), which handles every app on the device. The agent attributes them per (pid, thread) as described in the spike doc §2.4, and keeps only the selected package's events from the personal profile. Every raw line is stored, linked to the events, rejected events (`Invalid public event name …`) and diagnostics it produced. Parameter values are the exact logged text, typed `unknown`.

### iOS capture

**iOS events appear ONLY while the app is in Firebase debug mode.** Debug mode sends `debug_mode` events to the app's **production** GA4 property (DebugView, and the BigQuery export). On Firebase iOS SDK 12.12.0, `-FIRDebugDisabled` turns it off **for that launch only**: the next plain launch is back in debug mode. The agent cannot turn it off permanently.

What an iOS capture does:

1. Checks the bundle ID, that libimobiledevice is installed, that the iPhone is on USB and trusted (`idevicepair validate`), and, with devicectl, that the app is installed (`devicectl device info apps --include-all-apps`).
2. Reads the iPhone's clock and UTC offset (`ideviceinfo -k TimeIntervalSince1970 / TimeZoneOffsetFromUTC`). Syslog headers print neither year nor zone, so both are inferred from that clock (the Mac's clock if it cannot be read) and marked *inferred*. The raw header text is kept exactly; nothing is ever de-duplicated by timestamp.
3. Starts `idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics -x`. `-m` keeps whole multi-line records; `-x` makes it exit when the iPhone disconnects, so the agent owns reconnection. It never uses `-p <process>` (it printed nothing in the spike).
4. Mode **Stream only** (default): nothing else. Nothing on the iPhone changes. Events appear only if the app is already in debug mode; the agent reports the debug state when the log shows it.
5. Mode **Relaunch with debug mode** (opt-in, needs `acknowledgeProductionImpact: true`, devicectl and Developer Mode): after the collector is running, `xcrun devicectl device process launch --terminate-existing --device <id> <bundle-id> -- -FIRDebugEnabled`. This terminates the running app, and debug mode then persists in the app.

On stop, or on agent shutdown, idevicesyslog is stopped (SIGTERM, then SIGKILL). There is no device setting to restore (the stop result says `logTags.notApplicable`), but it reports whether the log showed debug mode on for the app.

**Attribution by pid, never by process name.** The TestFlight and App Store builds of the same app both log as `CFAPlay(UnityFramework)[pid]`. Each new pid is resolved with devicectl: pid → executable (`device info processes`) → the app whose bundle folder contains it (`device info apps`) → bundle ID. A pid the agent launched is known at once from devicectl's output (`result.process.processIdentifier`). Records from a pid that is not resolved yet are held (at most 500 per pid) and stored once it is. They are stored marked **ambiguous**, with the reason, when the pid can't be resolved: devicectl is unavailable, the process exited first, too many records were held, or the capture stopped first. Records of other apps' pids are kept raw, marked `other_app`.

**What the agent reads from the log**, per process: the SDK start (I-ACS023007), whether debug logging is on or off for that launch (I-ACS023008 / I-ACS023009), and whether events are marked debug + real-time (I-ACS023073). Events rejected by the SDK (I-ACS013002) are stored as rejected events. Each event is linked to its debug-marked copy (023073) and the SDK's *Event logged* record (023072).

**Disconnects.** When the cable is pulled, idevicesyslog prints `[disconnected:<udid>]` and exits. The agent records the disconnect and polls for the iPhone. When it is back and trusted, the agent starts a new idevicesyslog, which prints `[connected:<udid>]`. Each reconnect is a **gap**: the relay sends only new records, so whatever the app logged in between is not in the session. Records are never merged or de-duplicated across connections. An unexpected exit with the iPhone still attached is restarted, at most 3 times a minute.

Debug-mode actions without a capture (both relaunch the app, both need the acknowledgements):

```bash
curl -H "Authorization: Bearer $T" "http://127.0.0.1:4173/api/devices/<udid>/debug-mode?bundleId=<bundle-id>"
curl -X POST -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"packageName":"<bundle-id>","acknowledgeProductionImpact":true,"acknowledgeRelaunch":true}' \
  http://127.0.0.1:4173/api/devices/<udid>/debug-mode/enable                # relaunch with -FIRDebugEnabled
curl -X POST -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"packageName":"<bundle-id>","acknowledgeRelaunch":true}' \
  http://127.0.0.1:4173/api/devices/<udid>/debug-mode/disable               # launch once with -FIRDebugDisabled
```

By hand, without the agent (with Developer Mode on):

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer   # only if xcode-select points at the CLT
xcrun devicectl device process launch --terminate-existing --device <id> <bundle-id> -- -FIRDebugEnabled   # note the --
idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics -x
```

### Endpoints

| Method | Endpoint | |
|---|---|---|
| GET | `/api/health` | no token needed; includes `protocolVersion` |
| GET | `/api/ws` | WebSocket: typed, versioned `AgentMessage`s (see below) |
| GET | `/api/devices` | Android and iOS devices, each with `platform`. `status`: `adb_missing` / `no_device` / `ok` (adb's). Each device is `connected` / `unauthorized` / `offline` / `unknown`; for iPhones `connected` means trusted, and `ios` holds `trust`, `developerMode`, `devicectlId`. `ios`: `status` (`tools_missing` / `error` / `no_device` / `ok`), tool paths and version, and devicectl availability with how `DEVELOPER_DIR` was found |
| POST | `/api/devices/:id/capture/start` | Android `{ packageName, relaunch? }`. iOS `{ packageName: <bundle id>, mode?: "stream" \| "launch_debug", acknowledgeProductionImpact? }`; the platform is looked up from the device id (or pass `platform`). 409 if a capture already runs on the device; iOS: 400 `acknowledgement_required`, 404 `app_not_installed`, 409 `device_not_ready` / `devicectl_unavailable` / `developer_mode_disabled`, 503 `ios_tools_missing` |
| POST | `/api/devices/:id/capture/stop` | Android: the tag restore and whether debug mode is still on. iOS: `logTags.notApplicable: true`, and `ios.debug` (what the log showed) |
| GET | `/api/capture/status` | `captures` (running), `ended` (last ended capture per device, so a failure stays visible), `pendingCleanups`. iOS captures add `platform` and `ios` (mode, processes seen with their attribution and debug state, observed debug state, gaps, launched pid) and the counts `pendingAttribution` / `ambiguousEvents` |
| GET | `/api/devices/:id/debug-mode` | Android: current `debug.firebase.analytics.app` value. iOS (`?bundleId=`): `observed` (what the log showed), `canLaunch` / `cannotLaunchReason`, and the exact devicectl commands |
| POST | `/api/devices/:id/debug-mode/enable` | Android `{ packageName, acknowledgeProductionImpact: true }`. iOS `{ packageName, acknowledgeProductionImpact: true, acknowledgeRelaunch: true }`: relaunches with `-FIRDebugEnabled` |
| POST | `/api/devices/:id/debug-mode/disable` | Android: `setprop debug.firebase.analytics.app .none.`. iOS `{ packageName, acknowledgeRelaunch: true }`: launches once with `-FIRDebugDisabled` |
| GET | `/api/sessions` | `?limit=1–1000 (default 200)&offset=`; newest first, with device, app version and counts; returns `total` |
| GET | `/api/sessions/:id` | one session with counts |
| GET | `/api/sessions/:id/events` | `?order=asc\|desc&limit=&offset=&name=`; returns `total` |
| GET | `/api/sessions/:id/rejected-events`, `/diagnostics`, `/raw-records` | |
| GET | `/api/events/:id` | normalized event + raw evidence |
| GET | `/api/sessions/:id/export` | session JSON (`ga4md.session`, format 2 with `qa`; format 3 for iOS sessions), as an attachment |
| POST | `/api/sessions/import` | body: a session export file (≤ 64 MiB, format 1, 2 or 3); `?as=copy` for new ids; 201 with the new session, counts and `qaInFile`; 400 with `issues` if invalid; 409 `session_exists` / `id_conflict`; 413 `too_large` |
| DELETE | `/api/sessions/:id` | 204; 409 `session_active` while the capture runs |
| GET | `/api/sessions/:id/findings` | `?eventId=` (optional); every QA result (passes included) for the session's stored events with the app's current rules, plus `summary`, `ruleSetStored` and `ruleSetRevision` |
| GET | `/api/rules` | every saved rule set (`ruleSet`, `revision`, `updatedAt`) |
| GET | `/api/rules/:app` | the app's rule set; `stored: false` and `revision: null` with the defaults if none is saved; 500 `stored_rules_invalid` if the stored row no longer validates |
| PUT | `/api/rules/:app` | `{ ruleSet, baseRevision }` (`null` when nothing is saved yet), ≤ 4 MiB; returns the stored rule set with its new revision; 400 `invalid_rules` / `not_a_rule_set` / `unsupported_version` with `issues`, 400 `app_mismatch`; 409 `rules_changed` with `currentRevision` |
| DELETE | `/api/rules/:app` | 204, back to the defaults; 404 if none is saved |

Security:

* The agent binds to loopback only, and `Host` must be the loopback address.
* A foreign `Origin` is refused, on REST and on the WebSocket handshake.
* Every `/api` route except health needs the token. Request bodies must be JSON.
* Outside `/api` the agent serves the built UI, GET only.
* Only fixed command templates reach adb, libimobiledevice and devicectl, as argument arrays (never a shell). Package names, bundle IDs, UDIDs and devicectl ids are validated first; the only launch arguments are `-FIRDebugEnabled` and `-FIRDebugDisabled`.

#### WebSocket messages (`packages/event-engine/src/protocol.ts`)

Every message is `{ v: 1, seq, at, type, payload }`. The first message is always `hello`. The UI refuses a version it does not know.

| `type` | When |
|---|---|
| `hello` | On connect: protocol version, agent version, agent start time |
| `devices.updated` | When the device list or a device state changes. The agent polls `adb devices`, `idevice_id -l` and `idevicepair validate` every 2 s, only while a browser is connected |
| `capture.status` | On every capture state change, and at most once a second while counts change |
| `event.created` | After the event row is committed (it can already be read over REST) |
| `event.updated` | When upload-batch types are applied to a stored event |
| `parser.warning` | A parser or agent diagnostic with severity warning or error |
| `agent.error` | For example, the device poll failed |
| `rules.updated` | A rule set was saved or deleted: `appIdentifier`, `revision`, `updatedAt`, `deleted`. Open pages re-read the rules and recompute their findings |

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
| iOS: `ios.status: tools_missing` | `brew install libimobiledevice`, or set `GA4MD_IDEVICE_DIR`. Android keeps working without it. |
| iOS: iPhone `unauthorized` (not trusted) | Unlock it and tap **Trust** on "Trust This Computer?", then enter the passcode. `idevicepair -u <udid> validate` should print `SUCCESS`. |
| iOS: devicectl not available | Install Xcode 15+, or start the agent with `GA4MD_DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. Do not change `xcode-select`. Without devicectl, stream-only capture works, but events are marked *ambiguous* and the app cannot be relaunched. |
| iOS: capture runs but no events | Debug mode is off for this launch (the readiness panel says so, from I-ACS023008), or the app has not started since. Relaunch it with debug mode (this sends `debug_mode` events to the production property). |
| iOS: `developer_mode_disabled` (409) | Turn on Developer Mode (Settings › Privacy & Security), restart the iPhone and confirm. Only the relaunch needs it. |
| iOS: `app_not_installed` (404) | Check the bundle ID; devicectl lists TestFlight and App Store builds separately (`--include-all-apps`). |
| iOS: events marked *ambiguous* | The pid could not be tied to the app: devicectl unavailable, or the process exited before it was looked up. Check the Inspector's attribution note. |
| iOS: "gap" after unplugging | Expected: records logged while the iPhone was unplugged are not in the session. |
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
| QA Rules: *changed elsewhere* / save refused (409 `rules_changed`) | Someone saved the rules after you loaded them (another tab, or the API). Copy your edit, click **Reload saved rules**, and apply it again. |
| QA Rules: Save is disabled, red issue list | The JSON does not match the format. Each issue names its path (for example `events.2.parameters.0.ignoreCase: ignoreCase only applies to allowedValues`). |
| QA Rules: `app_mismatch` on save or import | The file's `appIdentifier` is another app. Edit it, or open that app's rules. |
| QA Rules: `not_a_rule_set` / `unsupported_version` on import | The file is not a `ga4md.rules` file (or a session export with a `qa` section), or it was made by a newer version. |
| `stored_rules_invalid` (500) | The stored row no longer passes the schema (edited by hand, or written by a newer version). Delete the rules (`DELETE /api/rules/<app>`) and import a valid file. |
| A type rule always shows *not checkable* | Expected with verbose logging: log text carries no type. Use `textFormat` to check what the text looks like, or capture an upload-batch dump (it states types). |
| `items` structure always *not checkable* | Expected: Android verbose logging has not been seen to log nested items (spike doc §2.5). |
| A duplicate warning on events the app sends twice on purpose | It is a heuristic, not a failure. Lower `duplicates.windowMs`, or set `duplicates.enabled` to `false`. (`ignoreParameters` makes more events match, not fewer.) |
| Live and Timeline counts differ for the same session | Live checks only the events it has loaded (the newest 1000); the Timeline checks every stored event. |

## Limitations

* **Nested `items` is not verifiable yet.** No real capture so far has logged nested `items` through Android verbose logging (spike doc §2.5), so the parser has no real format to read and none has been invented. The inspector's items table is tested only with model-level data labelled *SYNTHETIC — NOT DEVICE OUTPUT*; with real captures `items` shows as its raw logged text.
* Local logging shows what the SDK logged on the device. **It does not prove that GA4 received or accepted an event, and neither does debug mode, nor a passing QA rule.**
* **iOS capture requires Firebase debug mode**, which sends `debug_mode` events to the app's production GA4 property. The agent turns it on only on request (relaunch with acknowledgement) and cannot turn it off permanently on SDK 12.12.0.
* iOS: the year and time zone of device times are inferred (from the iPhone's clock at capture start); a capture that spans New Year relies on that inference.
* iOS: records the app logs while the iPhone is unplugged are lost (each reconnect is a recorded gap). Records from before the capture started are not available either.
* iOS: without devicectl, events cannot be tied to an app by pid and are all marked *ambiguous*. The process name is never used, because two apps can share it.
* iOS parameter values are the logged NSDictionary text, typed `unknown`; no typed upload dump has been seen on iOS, and nested `items` has not been seen in an iOS capture.
* iOS simulators are not supported (physical iPhones over USB only).
* Parameter types are `unknown` unless an upload dump on the device gave them. Values are never converted. So with verbose logging alone, `type` rules are `not_checkable`, and `items` structure rules are `not_checkable` (they are tested only with data labelled *SYNTHETIC*).
* The duplicate check is a heuristic: it warns, it never fails, and it cannot tell an intentional repeat from an accidental one. On the Live page it sees only the loaded events.
* Rejected events (refused by the SDK, e.g. an invalid name) have no QA results; they are shown with the SDK's reason.
* Rule revisions restart at 1 after the rules are deleted and saved again.
* At a short window height, the Session Timeline's header and diagnostics leave little room for the list; make the window taller.

## Fixtures

Captured device logs must be redacted before committing:

```bash
pnpm redact <raw.log> fixtures/<platform>/<name>.log   # rules: packages/event-engine/src/redact.ts
pnpm parse:android fixtures/android/<file>.log [package] [--json]
```
