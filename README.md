# Nexus Mobile

Nexus Mobile is a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices.

**Status:** Milestone 20 (QA pass report: one print report over 2–6 stopped captures, saved runs or stored sessions, possibly from different apps, from checkboxes on *Saved runs* and *Sessions* or *Add captures…* on a QA report; a summary with a captures table, event coverage, recurring findings and sequences across captures matched by name, then each capture's QA report body; one reviewer block and one redactor for the whole pass; nothing stored, the URL carries the selection; also the Live stream card's tab bar no longer overlaps *Freeze view*; no agent change, no database migration, no new dependency) is implemented and tested ([docs/roadmap.md](docs/roadmap.md)); see *Pass report* under *QA report*. Milestone 18 (QA report: a print page for one finished capture, from *Report…* on the Session Timeline, *Saved runs*, the Compare page and the Sequences test; the header, computed counts with *not checkable* on its own, the reviewer's own verdict and notes (never a computed one), a local-logs-only disclaimer, events grouped by name with their findings, and optional sequence results, a comparison with another run and an appendix of every value; redaction on by default; *Print / Save as PDF* through the browser, always light; a saved run's frozen findings from one additive endpoint; no database migration, no new dependency) is implemented and tested ([docs/roadmap.md](docs/roadmap.md)); see *QA report*. Milestone 17 (sequences: write an app's expected journey as ordered steps, an event name with optional *present* or *equals* parameter conditions; test it on any saved run or stored session, where attempts are found by themselves and each step is marked matched, out of order, missing or waiting, with strict mode flagging other events except an ignore list; follow it live on a *Sequence* tab of the Live stream card; *Test a sequence…* on the Session Timeline and *Saved runs*; database migration 10, additive REST endpoints and a `sequences.changed` WebSocket message) is implemented and tested, and was checked on real Galaxy S21 and iPhone 16 Pro runs and live on the iPhone 16 Pro ([docs/roadmap.md](docs/roadmap.md)); see *Sequences*. Milestone 16 (run comparison follow-ups: an event that moved past others is paired as one *moved event* and compared parameter by parameter, instead of one missing and one added event; a pair Inspector on the Compare page shows a row's two events together, with their parameters compared and both Inspectors; *Compare with…* on *Saved runs* compares any two runs of an app, with a *Swap* link; no database, API shape or protocol change) is implemented and tested ([docs/roadmap.md](docs/roadmap.md)); see *Saved events and saved runs*. Milestone 15 (fixes from the device checks: an Android capture that finds the Firebase log tags already `VERBOSE` leaves them on at Stop, so it no longer silences another capture of the same phone, and a running capture checks the tags every 10 s and sets them back when another process empties them; the Live hero card describes the shown session's device and names the selected device below it; saved events and runs update in every open tab through a new `saved.changed` WebSocket message; "1 event", not "1 events", in the delete confirmations and the rest of the UI; no database change) is implemented and tested, and was checked on the Galaxy S21 with two agents and on the iPhone 16 Pro ([docs/roadmap.md](docs/roadmap.md)); see *Two captures of one Android phone*, *Using it* and *Saved events and saved runs*. Milestone 14 (payload readability and a two-column Live page: from 1024 px the Live debugger is the stream and a wider Inspector; Needs attention is a tab on the stream card, and the hero's *Need attention* figure opens it; the Payload tab gets a *Side by side / Stacked* toggle, a raw log block that wraps at word boundaries with a muted log prefix, *Copy raw lines* and click-to-scroll between raw and normalized, and a JSON view that wraps and folds; no agent, API or stored-data change) is implemented and tested, and was checked on the Galaxy S21 and the iPhone 16 Pro ([docs/roadmap.md](docs/roadmap.md)); see *Using it* and *Event Inspector*. Milestone 13 (better run comparison: events are paired by aligning the two runs' sequences, so one extra or missing event no longer shifts every later pair, with Milestone 12's occurrence matching kept as an option; per-app volatile parameters in the app's QA rules, rules file format version 2; a banner and *version* marks when the two runs are on different app versions; an **Aligned** view of both runs side by side; links to both events on every matched row; no database change) is implemented and tested, and was checked on real Galaxy S21 and iPhone 16 Pro runs ([docs/roadmap.md](docs/roadmap.md)); see *Saved events and saved runs*. Milestone 12 (saved events and saved runs: bookmark any stored event; save a finished session as a named run with its QA findings frozen; choose one baseline run per app and compare another run with it, event by event and parameter by parameter; retention never deletes a saved item, and a manual delete says what saved items go with it; database migration 9) is implemented and tested, and was checked on the Galaxy S21 and the iPhone 16 Pro ([docs/roadmap.md](docs/roadmap.md), with what the checks found); see *Saved events and saved runs*. Milestone 11 (polish found in Milestone 10: the Live page keeps at most 5,000 events in memory, dropping the oldest from the page only; the Inspector's Table view keeps the *Raw value* column at least 16 characters wide at every supported width; the Session Timeline shows a one-line session summary and a bounded diagnostics list, so the event list keeps its room at short window heights) is implemented and tested, and was checked on the Galaxy S21 and the iPhone 16 Pro ([docs/roadmap.md](docs/roadmap.md)); see *Using it*, *Event Inspector* and *Sessions and the Session Timeline*. Milestone 10 (Milestone 7 follow-ups: the Live debugger search matches parameters, values and findings with the same matcher as the Session Timeline; a saved dark theme applies before the first paint, through one inline script allowed by its hash in the CSP; the iOS pause was tested on the iPhone with the app in use and stores nothing logged while paused, so no time guard was added) is implemented and tested; see *Using it*, *Theme and design*, *Pause and resume* and *Security model*. Milestone 9 (the Milestone 8 compatibility shims are removed: only the `nexus-mobile` names are read; database migration 8 rewrites rule sets that Milestone 7 saved under the old format id; an install still on Milestone 7 or older upgrades through Milestone 8 first) is implemented and tested; see *Upgrading from Milestone 7 or earlier*. Milestone 8 (the identifiers that still used the old name are renamed: the `nexus-mobile` command, `NEXUS_MOBILE_*` variables, `~/.nexus-mobile`, the `local.nexus-mobile.agent` login item, the `nexus-mobile.*` file formats and WebSocket subprotocols, the `@nexus-mobile/*` packages) is complete. Milestone 7 (the redesign: a new Live debugger page with a device hero card, the Needs attention panel and a JSON/Table code view; a Change device drawer; light and dark themes; the bundled Inter font; and **pause capture**) is implemented and tested; see *Using it*, *Theme and design* and *Pause and resume*. Milestone 6 (hardening and packaging: the `bin/nexus-mobile` launcher with a preflight check and an optional login item, retention and bulk deletion, recovery after a crash or kill, structured application logs, redaction choices for JSON and CSV exports, a security audit) is implemented and tested; see *Install and run (macOS)*, *Data, retention and deletion*, *Restart and recovery*, *Application logs* and *Security model*. Milestone 5 (iOS capture over USB: device discovery, stream-only capture and opt-in relaunch in Firebase debug mode, attribution by pid, the same storage, UI, export and QA rules as Android) is complete and verified on a real iPhone 16 Pro. Milestone 4 (QA rules: per-app rule sets, findings in the Live stream, Inspector and Session Timeline, findings in session exports) is complete and verified on a real Galaxy S21. Milestone 3 (Event Inspector, session history, Session Timeline, export and import), Milestone 2 (browser UI: Device Manager and Live Event Stream) and Milestone 1 (Android capture agent) are complete. Milestone 0 findings, including the iOS answers: [docs/technical-spike.md](docs/technical-spike.md).

Deferred work: [docs/roadmap.md](docs/roadmap.md). The design prototype compared with the current build: [docs/design-gaps.md](docs/design-gaps.md).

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
                        src/runtime/: data dir and permissions, single-instance lock, structured logger;
                        src/agent.ts: start-up order and clean shutdown; src/services/data-management.ts: retention, deletion
fixtures/               redacted real device captures (never commit raw captures)
bin/nexus-mobile               launcher (sh): checks Node >= 25, then runs scripts/nexus-mobile.ts
scripts/nexus-mobile.ts        doctor, start, stop, status, open, logs, login-item, uninstall
scripts/redact-fixture.ts
```

## Install and run (macOS)

This runs from the source checkout. Nothing is installed outside it unless you ask for the login item. Nothing needs `sudo` or changes system settings. Nothing reaches the network once the dependencies are installed.

### From zero

1. **Node.js 25 or later** (it runs `.ts` directly and has `node:sqlite` built in): `brew install node`, or with nvm `nvm install 25`.
2. **pnpm**: `corepack enable pnpm` (the version is pinned in `package.json`).
3. **Get the code and its dependencies** (from the lockfile only):

   ```bash
   git clone <repository URL> nexus-mobile-debugger && cd nexus-mobile-debugger
   pnpm install --frozen-lockfile
   ```

4. **Check what is missing**. Each line says what it is needed for and gives the exact fix:

   ```bash
   bin/nexus-mobile doctor
   ```

   | Check | Needed for | Fix |
   |---|---|---|
   | Node.js ≥ 25 | everything | `brew install node` (or `nvm install 25 && nvm use 25`) |
   | Dependencies | everything | `corepack enable pnpm && pnpm install --frozen-lockfile` |
   | Web UI build | the browser UI | `nexus-mobile start` builds it when the checkout changed, or `pnpm build:web` |
   | adb | Android capture | `brew install --cask android-platform-tools` (or set `NEXUS_MOBILE_ADB`) |
   | libimobiledevice (`idevice_id`, `idevicepair`, `ideviceinfo`, `idevicesyslog`; verified 1.4.0) | iOS capture | `brew install libimobiledevice` (or set `NEXUS_MOBILE_IDEVICE_DIR`) |
   | Xcode devicectl (verified: Xcode 16.2, devicectl 397.28) | iOS: Developer Mode, installed apps, which app a log line came from, relaunch with debug mode | install Xcode 15+ and open it once, or set `NEXUS_MOBILE_DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. If `xcode-select` points at the Command Line Tools, the agent sets `DEVELOPER_DIR` for its own devicectl commands only. It never runs `xcode-select -s`. |
   | Port (default 4173) | the agent's listener | stop the other program (`lsof -nP -iTCP:4173 -sTCP:LISTEN`), or `NEXUS_MOBILE_PORT=<port>` |
   | Data directory | sessions, token, logs, backups | a real directory you own; looser permissions are tightened at start |

   adb, libimobiledevice and Xcode are warnings, not failures: Android works without the iOS tools and the other way round. `doctor` exits 1 only when the agent cannot start. It reads the data directory without changing it.

5. **Start it**, then open **http://127.0.0.1:4173**:

   ```bash
   bin/nexus-mobile start --open
   ```

6. **Android phone:** turn on USB debugging (Settings › About phone › tap *Build number* 7 times, then Developer options › USB debugging), plug it in, unlock it and accept *Allow USB debugging?*.
7. **iPhone:** plug it in, unlock it, tap **Trust** and enter the passcode. Developer Mode (Settings › Privacy & Security) is needed only to relaunch the app with debug mode.

To run `nexus-mobile` from anywhere: `ln -s "$PWD/bin/nexus-mobile" ~/bin/nexus-mobile` (any folder on your `PATH`).

### Commands

```text
nexus-mobile doctor [--json]                  preflight; exits 1 if the agent cannot start
nexus-mobile start [--background] [--open] [--no-build]
nexus-mobile stop                             SIGTERM: captures stop, Android log tags are restored
nexus-mobile status                           pid, URL, data dir, log file, login item
nexus-mobile open                             open the UI in the default browser
nexus-mobile logs [-n N] [-f] [--json]        the application log, readable (or raw JSON lines)
nexus-mobile login-item install|remove|status optional: start at login
nexus-mobile uninstall [--yes] [--delete-data]
```

* **`start`** runs the agent in the foreground (Ctrl-C stops it cleanly). It first runs the preflight, and it rebuilds the web UI if the build is missing, was made from another commit, or the UI sources have uncommitted changes. `--background` detaches it, waits until `/api/health` answers, and prints the URL. Its console output then goes to `<data dir>/logs/console.log`.
* **`stop`** sends SIGTERM to the agent named in the data dir's lock file, but only if that process really is the agent (`ps`, or its answer on `/api/health`). Then it waits up to 25 s.
* **Startup is manual by default.** `nexus-mobile login-item install` writes `~/Library/LaunchAgents/local.nexus-mobile.agent.plist` and loads it with `launchctl bootstrap gui/<uid>`:
  * it starts the agent at login;
  * it restarts the agent after a crash (`KeepAlive` / `SuccessfulExit = false`, at most every 30 s), but not after `nexus-mobile stop`;
  * its `PATH` includes `/opt/homebrew/bin` and `/usr/local/bin`, so it finds adb and libimobiledevice;
  * its console output goes to `<data dir>/logs/launchd.log`;
  * it keeps the `NEXUS_MOBILE_*` variables set when it was installed.

  `nexus-mobile login-item remove` unloads it (the agent stops cleanly) and deletes the file. Install it only when no agent is running for that data dir.

### Development

```bash
pnpm test        # Vitest (agent, event engine, UI logic, launcher)
pnpm typecheck   # tsc --noEmit for every package, the web app and scripts/
pnpm lint        # oxlint (no warnings allowed)
pnpm dev         # agent + Vite with hot reload (see below)
```

## Run the web UI

### Development (two processes, one command)

```bash
pnpm dev
```

Open **http://127.0.0.1:5173**. This starts the agent on `127.0.0.1:4173` and Vite on `127.0.0.1:5173`:

* Vite proxies `/api` (REST and the `/api/ws` WebSocket) to the agent, so the page is same-origin with the API. The agent sends no CORS headers.
* `pnpm dev` adds `http://127.0.0.1:5173` and `http://localhost:5173` to `NEXUS_MOBILE_ALLOWED_ORIGINS`. The agent still checks `Origin` on every request and on the WebSocket handshake.
* The Vite dev plugin reads the token file on every page load and puts it in a `<meta>` tag of `index.html`. Vite runs with `cors: false`, so no other origin can read that page.
* Ctrl-C stops both. The agent stops any capture and restores the device log tags first.

### Single process (built UI served by the agent)

```bash
pnpm build:web   # writes apps/web/dist
pnpm agent
```

Open **http://127.0.0.1:4173**. The agent serves `apps/web/dist` (override with `NEXUS_MOBILE_WEB_DIST`) and adds the token to `index.html` on each request:

* `Cache-Control: no-store`
* a strict CSP (`script-src 'self'`, `frame-ancestors 'none'`)
* `X-Frame-Options: DENY`

Without a build, `/` explains how to start the UI and does not reveal the token.

### How the browser gets the token

The token reaches the page only through `index.html`. It never appears in a URL, `localStorage` or a cookie, and the page keeps it in memory.

* **REST:** the page sends `Authorization: Bearer <token>`.
* **WebSocket:** browsers cannot set headers on a WebSocket, so the page offers two subprotocols, `nexus-mobile.v1` and `nexus-mobile.token.<token>`. The agent answers with `nexus-mobile.v1` only. A missing or wrong token gets `401`, and a foreign `Origin` gets `403`, both before the upgrade.
* **Agent restart:** the agent issues a new token each time it starts. When the old token is refused, the page fetches `index.html` again (same origin), takes the new token from it, and reconnects. A banner says the agent restarted with a new token, and lists any capture the previous agent left open (see *Restart and recovery*). Only if that fails does the page say *Token refused* and ask you to reload.

### Using it

The masthead has seven pages: **Live debugger** (the start page), **Sessions**, **Saved events**, **Saved runs**, **Sequences**, **Rules** and **Settings**, plus the theme picker and the agent connection pill. Below 1440 px (1600 px in Windows 98, whose scheme picker needs the room) the *Nexus Mobile* wordmark leaves only its mark, and the connection pill shows only its dot; both keep their names for screen readers, and the pill its tooltip (Milestone 17).

1. **Change device.** On the Live debugger, open **Change device…** (or go to `#/devices`, which opens the Live debugger with the drawer open). It opens by itself once when no device is connected. Select the phone and enter the package name (Android, e.g. `com.chickfila.play`) or bundle ID (iPhone, e.g. `com.tactic.cfaplaypilot`). Each device shows its platform; iPhones also show trust and Developer Mode.
   * Readiness shows six separate states: detected, authorized, app selected, debug mode, log stream active, events parsed.
   * Problems give the exact fix and commands. Pending log-tag restores and debug mode are listed here too.
2. **Start capture** (top right, or on the hero card). Android: this sets verbose logging and relaunches the app; it does **not** turn on Firebase debug mode. iPhone: choose *Stream only* (default) or *Relaunch with debug mode* in the drawer (asks for confirmation first; see *iOS capture*). **Keep the phone unlocked** (and the iPhone trusted).
3. **Hero card.** The capture status (*Live capture*, *Paused*, *Device disconnected*, *Ended*, …), the device model, OS, app and versionName of the session it shows, and three numbers: **Events**, **Need attention** (events with a QA failure or warning; a button that opens the *Needs attention* tab, Milestone 14) and **Duration**, which leaves out paused time (hover it for the paused and wall-clock time). The chart shows events per second over the last 60 s, with paused seconds shaded. If other devices are capturing, *+N other captures* switches to them. The model, OS and platform belong to the shown session (Milestone 15): when the page shows a session from another device than the selected one (for example the newest stored session after a reload) and the selected device is not capturing, the card shows that session's device, hides the debug-mode chip (it describes the selected device) and adds *Selected device: …*, a link to *Change device…*. *Start capture* always uses the selected device.
4. **Event stream.**
   * The newest event is at the top. Each row: time, event name with its category icon, the GA4 badge, and a QA status icon.
   * **Search** with `⌘K` / `Ctrl K` or `/` (Milestone 10; from the *Needs attention* tab they switch back to *Stream*). It is the Session Timeline's search for events, case-insensitive: event names and short names, parameter names and short names, exact raw values, typed values, parse warnings, and the event's QA findings (rule, check, target, message; passes are not searched). It runs over the events loaded on the page, with the QA results the page already has; it never reads the database and never changes the stream, the session or what is stored. When the selected event matches through parameters, the Inspector names them and marks them in the JSON and Table views. Typing stays under about 12 ms per keystroke with 1000 events loaded, and under about 26 ms with 5,000 while events arrive (Milestone 11, Chrome, input to layout), so the box is not debounced.
   * **Filters**: event name, QA result (including *Without QA findings*), and capture status (parse warnings, typed from an upload dump, types unknown). They combine with the search.
   * **Freeze view** (`p`) freezes the list. Capture continues, and the button shows how many new events are waiting. This only freezes the screen; **Pause capture** stops capturing.
   * **Clear visible** hides the listed events and deletes nothing; **Show cleared** brings them back.
   * The footer says *Listening*, *Paused* or *Disconnected*.
   * **At most 5,000 events in the page** (Milestone 11). On connecting, the page reads the newest 1000 events of the session; live events add to them. Past 5,000, the oldest leave the page, never the selected event, and not while the view is frozen (the list on screen stays as it is; the page trims when you unfreeze). Nothing is deleted: dropped events stay stored, in the Session Timeline and in exports, and **Events** on the hero card still counts every stored event.
   * When older events are not loaded (more than 1000 at connect, or past 5,000), a note says how many and links to the session's timeline, which reads them all.
   * The Live page checks the events it has loaded, so the duplicate heuristic cannot see a match among older, unloaded events, and in a long capture the oldest events leave the page; the Session Timeline and the export check every stored event.
5. **Event Inspector** (beside the stream): click a row, or use ↑/↓. From 1024 px the page has two columns, the stream and the Inspector, which gets about 60% of the width and stays in view as the page scrolls (Milestone 14). See *Event Inspector*.
6. **Needs attention:** every event with a QA finding, in stream order, failures before warnings at the same time. From 1024 px it is a tab on the stream card, **Stream | Needs attention (n)** (Milestone 14): the count turns red when an event has a rule failure and amber when there are only possible duplicates, and new findings never switch the tab for you. Search, filters, *Freeze view* and the QA summary belong to *Stream*; ↑ ↓ move through whichever list is shown. The hero's *Need attention* figure opens the tab. The chosen tab is not saved: a reload starts on *Stream*. Below 1024 px the stream, inspector and Needs attention are tabs, as before. The minimum supported width is 900 px.
7. **Pause capture / Resume capture**, **Stop.** See *Pause and resume*. Stop shows whether the log tags were restored (or *Log tags left on: they were on before this capture*, see *Two captures of one Android phone*) and whether debug mode is still on.
8. **Sessions.** Every capture is kept locally until you delete it. Open one to see its **Session Timeline**, export it, or import a file someone sent you.
9. **Rules.** Write the QA checks for an app (see *QA rules*). Findings appear at once in the Live stream, the Inspector and the Session Timeline, including for sessions captured before the rules were written.
10. **Sequences.** Write an expected journey as ordered steps, test it on a saved run or a stored session, and follow it on the Live stream card's **Sequence** tab while you walk it (Milestone 17; see *Sequences*).
11. **QA report.** *Report…* on a finished capture writes it up for print, with the reviewer's verdict, and saves it as a PDF through the print dialog (Milestone 18; see *QA report*).
12. **Pass report.** Check 2–6 captures on *Saved runs* or *Sessions* and choose *Pass report…* to write them up as one QA pass (Milestone 20; see *Pass report*).

Banners report an agent restart with a new token, action failures, the last stop, and parser warnings; agent errors appear as dismissible notices at the bottom right.

### Theme and design

* **Light** (default), **dark** and **Windows 98** themes. The picker is in the masthead; the choice is kept in the browser's `localStorage` (`nexus-mobile.prefs.v1`, with the other UI preferences; never the token). In light and dark, the masthead, the hero card and the code view are dark.
* **Windows 98** repaints the same colour tokens: a teal desktop, silver windows with raised 3D bevels, sunken inputs, square corners, the system's MS Sans Serif or Tahoma, and chunky scrollbars in Chromium browsers (Firefox keeps its own). The masthead is a title bar, the hero card a silver window and the code view an MS-DOS Prompt window. While it is on, a second list picks one of the nine Appearance schemes (Windows Standard, Eggplant, Rose, Storm, Teal, Maple, Desert, Lilac, Black & Red), kept as `win98Scheme` in the same preferences and applied as `<html data-win98-scheme>`. The text colours meet WCAG AA in every scheme (`apps/web/test/win98-theme.test.ts`).
* A saved dark or Windows 98 theme applies **before the first paint** (Milestone 10). A one-line inline script in `apps/web/index.html`, ahead of the stylesheet, reads `nexus-mobile.prefs.v1` from `localStorage` and sets `<html data-theme>` only if the stored `theme` is exactly `"dark"` or `"win98"`, and under `"win98"` sets `data-win98-scheme` only to a known scheme other than the default; anything else, bad JSON or storage that is unavailable leaves the page light. It reads and writes nothing else. The agent allows that one script by its SHA-256 in the CSP (see *Security model*). `main.tsx` still applies the same stored value before React renders, so the two never disagree. The Vite dev server sets no CSP, and the script runs there unchanged.
* **Colour rule** (replaces the *neutral only, colour reserved for status* rule of spec §12): the design's teal accent marks navigation, selection, focus and primary actions. Status colours (green ok, amber warning, red error, blue info, slate) are used only for status, and never take the accent; the accent never means a status. Every status also has an icon or text, so nothing depends on colour alone. Text and controls meet WCAG AA contrast in both themes, and keyboard focus is always visible.
* **Font:** Inter (variable, Latin subset, 56 KB woff2) is bundled with the UI and served by the agent: no font CDN. Its licence, the SIL Open Font License 1.1, is in `apps/web/src/assets/fonts/OFL.txt`. Code and raw log lines use the system monospace font.
* Icons are inline SVG.

The page treats the agent's REST API as the source of truth:

* On every connection and reconnection it re-reads devices, capture status and the newest 1000 events of the session it shows.
* It then applies the WebSocket messages that arrived during that read, de-duplicated by event id. An event the read counted as stored but did not load (it is older than the newest 1000) is not counted twice when its message is applied (Milestone 11).
* A dropped socket or a page reload loses nothing the agent stored.

Values captured from the device are rendered as text, never as HTML. The linter forbids `dangerouslySetInnerHTML` and `innerHTML`.

### Event Inspector

Shown beside the Live list and the Session Timeline, and on its own page (`#/events/<id>`).

* **Header:** event name (and the short name the SDK logged), device time as logged plus its ISO reading, received time, platform, device, app package or bundle ID and version, session.
* **iOS record** (iOS events only): the process as the syslog header printed it (`CFAPlay(UnityFramework)[1005]`), the bundle ID and executable the pid was resolved to, the Firebase SDK version and log level, whether the SDK marked the event debug + real-time, that the **year and time zone were inferred** (the syslog header has neither) and from which clock, and the SDK's own *Event logged* parameters (I-ACS023072).
* **Confidence, attribution, warnings:** how sure the parser is, how the event was attributed to the app (spike doc §2.4), and every parser warning, in full.
* **Parameters:** one row per parameter, in logged order: name, the **exact raw text** from the log, and the type. A type is only shown as known when the device said so (an upload dump); otherwise it is `unknown` and the value is never converted. Copy any raw value with one click.
* **Payload** and **Metadata** tabs. Metadata groups the session, device and app (including versionCode), timing (with the host − device clock offset), attribution and source, and parser diagnostics.
* **Raw ⇄ normalized:** the raw log lines and the normalized event, together in the Payload tab (Milestone 14 revises the earlier rule that they are always side by side). The header has the **Side by side / Stacked** toggle and the **JSON / Table / Tree** views; both are remembered in the browser. The default follows the width the payload has: side by side when each side gets at least 23rem (368 px; in the Table view, when each side gets its four-column table, so from a 1088 px Inspector), stacked otherwise, raw above normalized. On the Live page that is side by side from about 1366 px for JSON and Tree; the Timeline's and Saved events' side panel at its default 440 px stacks. Choosing the width's default again goes back to following the width.
  * **Raw log lines:** one bordered block, one row per raw line, with a dimmed gutter: a role mark (● event, ○ context, ◆ typed source, ▲ SDK debug mark, ■ SDK event logged; hover it for the role) and the record number. Lines other than the event's own are dimmed, and a legend under the block names the marks. Lines wrap at word boundaries (a long token with no spaces breaks only when it cannot fit), and continuation lines stay indented past the gutter. On the event line the log prefix (Android: up to the tag and `Logging event:`; iOS: up to `Logging event: origin, name, params:`) is muted and the event name is bold; **Hide prefix** collapses the prefix to `…` (hover for the full text), **Show full prefix** brings it back. A line whose prefix is not recognised is shown in full. Each parameter is highlighted where it occurs in the line; hovering pairs it with the normalized side, and **clicking it scrolls the normalized side to that parameter and focuses it** (and clicking a parameter on the normalized side scrolls back to the raw text). **Copy raw lines** copies the lines exactly as logged, in log order. *in log ✓* means the exact parameter text was found in the event's log record (Android `name=value`; iOS the whole line `    name (_short) = value;`). Side by side, the raw block has the same maximum height as the normalized side; stacked, it is not capped.
  * **JSON** (default): the normalized event as `event.json` with line numbers. **Params: compact** (the default, remembered) shows each parameter as one `"name": value` line. Only a **confirmed** type is written as JSON: a value from a typed source (an Android upload batch) is coloured and quoted as JSON (`"129"` is a string, `129` an integer, including integers too large for JavaScript, which are stored as text; nested values on one line) and tagged with its type. A value known only from the log text is shown as the exact logged text, **unquoted** and uncoloured, and tagged *type unknown*, since the `Logging event` text cannot tell a number from a string. Quotes therefore always mean a confirmed string. **Params: full** shows the event exactly as the agent stored it (`name`, `rawValue`, `type`, `typeSource` per parameter). The box's **Copy** copies what is shown; **Copy JSON** above always copies the stored event. **Wrap** (on by default, remembered) wraps long lines with a hanging indent and no line number on the continuation rows; with Wrap off, long lines scroll sideways. Each parameter object (in Full) and the `device`, `app`, `timestamps` and `capture` objects can be **folded** from the gutter; **Fold all** / **Unfold all** do all of them. Everything is open when an event is opened, and Fold all never folds an object with a QA finding or a search match. Folding only changes what is shown: **Copy JSON** still copies the stored event. A parameter line is marked only when an existing QA finding names that parameter, with that finding's own message. A required parameter that is missing shows as a dashed row. The box starts at the top when you select another event and keeps its place when the same event is updated.
  * **Table:** parameter (with its short name under it), raw value, stored type and QA finding, with the same missing rows. Text wraps at word boundaries. The columns follow the width the table has (Milestone 11), so **Raw value** always fits at least 16 characters, down to the Timeline's narrowest Inspector (320 px): four columns from a 520 px table; below that the QA findings move under the raw value; below 400 px the stored type also moves, under the parameter name. Nothing is hidden: values, *in log ✓*, typed lines, findings, search marks and the copy button stay. Clicking a row scrolls the raw block to that parameter.
  * **Tree:** an expandable JSON tree (expand/collapse all).
  * **Height:** the JSON, Table and Tree boxes use the height the Inspector has left (side by side: below the payload's top, so both sides fit without scrolling the panel; stacked: the panel's visible height), at least 240 px.
* **Copy JSON** copies the stored event, unchanged.
* **Items:** an `items` table is shown only when the parser stored `items` as a typed array of objects. Android verbose logging has not been seen to log nested `items` (spike doc §2.5), so with today's captures `items` shows as its raw text. See *Limitations*.
* **Evidence:** every raw log line behind the event, with its role: *context* (a nearby line used to attribute the event to the app), *event* (the `Logging event` line or, on iOS, record), *typed source* (the upload dump that gave types), and on iOS *SDK debug mark* (I-ACS023073) and *SDK event logged* (I-ACS023072).
* **QA checks** (the *QA rules · N findings* box): every rule result for the event: status, check, target (parameter and its index, or an item path), message, the rule (`rulePath`) and what it expected. Passes are hidden until **show passes**. Failing parameters are also marked in the parameter table. For a possible duplicate, the matched events are links. **Start a rule from this event…** opens *Rules* with a draft rule for this event name (see *QA rules*).
* **Export event JSON** saves the event with its evidence and its QA results (see *Export and import*).

### Sessions and the Session Timeline

* **Sessions** (`#/sessions`) lists every stored capture, newest first, 50 per page: start time, device, app and version, status, duration and counts (events, rejected, diagnostics, raw lines). Imported sessions are marked.
* **Delete** asks for confirmation and removes the session with its raw lines, events, rejected events and diagnostics. It is refused (409 `session_active`) while that session is still capturing.
* **Delete several:** tick sessions (or the header box for the whole page), then **Delete selected (N)…**. The dialog shows the totals. A session that is capturing cannot be ticked. The delete is all or nothing: if one of them started capturing meanwhile, nothing is deleted. See *Data, retention and deletion* for retention and *Delete all local data*.
* **Session Timeline** (`#/sessions/<id>`):
  * a one-line summary (Milestone 11): session id, device and OS, app version, start, captured time without pauses, events and pauses (hover for the full time, and the rejected, diagnostic and raw-line counts), status. **Details** opens the full metadata (OS, versions, parser version, the collector command, end and end reason, all counts); the page remembers whether it was open;
  * each pause as a shaded band at the point where capture stopped, with its length, host-clock start and end, and how it ended (resumed, stopped while paused, or agent exited while paused);
  * events in device-time order, oldest first, every stored event (not only the newest 1000);
  * rejected events in place by device time, and agent diagnostics after the event whose raw lines come just before theirs; diagnostics with no raw lines are listed at the top for the whole session, in a box about three lines high that scrolls on its own, under a heading that always gives the count and the number of warnings and errors;
  * the timeline fills the window below the summary (at least 400 px, at most 1100 px), so the page itself does not scroll: at 1280×720 the list shows about 8 rows, at 1366×768 about 10, at 1440×900 about 15;
  * expand a row to see its parameters, or expand/collapse all; click a row to open it in the inspector; ↑/↓ move between events; the URL keeps the selected event, so a link reopens it;
  * search (`/`) over event names, parameter names, raw values, typed values, warnings, rejected reasons and diagnostics; matching parameters are marked; toggles hide rejected events or diagnostics;
  * **Export CSV** exports the events currently shown; **Export session** saves the whole session as JSON;
  * a QA line (rule revision, counts, **Edit rules →**), a QA filter (with findings, rule failures, possible duplicates, not checkable), badges on rows with findings, and the findings listed under an expanded row. Search also matches finding messages and rule names.
* A *session* here is one local capture. The tool does not work out or show a GA4 `session_id`; `ga_session_id` appears only as the parameter the SDK logged.

### Saved events and saved runs

Milestone 12, with a better comparison in Milestones 13 and 16. Both are stored by the agent in its database (migration 9), not in the browser.

* **Save an event:** **Save event** in the Inspector (Live, Session Timeline, event page) bookmarks the stored event. Saved events carry a bookmark mark in the Live stream and the Timeline. **Saved events** (`#/saved`) lists them, newest saved first, 50 per page, with the Inspector beside the list and a link to each event's session. **Remove** (or the Inspector's **Saved** toggle) takes the bookmark off; the event stays in its session. A saved event belongs to its session: deleting the session deletes it.
* **Save a run:** **Save run…** on a finished session (Sessions list, the Session Timeline, the Live page once the capture has stopped) names the session and keeps it as a run. It is disabled while the session captures. Nothing is copied: the run is the stored session. Its QA findings are computed with the app's current rules when you save it and frozen, so a comparison does not change when the rules change later. A session can be one run. Saved sessions show a *saved run* (or *baseline run*) badge and a count of saved events.
* **Saved runs** (`#/runs`) groups runs by app. Per run: **Open** (the Session Timeline), **Use as baseline** (one per app; choosing another replaces it), **Compare with baseline**, **Compare with…** (Milestone 16, on every run of an app with two or more runs: the app's other runs, the baseline first and marked *baseline*, then newest saved first), **Rename**, **Remove run** (the session stays).
* **Compare** (`#/runs/<run>/compare/<reference>`), both runs of the same app (they may be on different app versions). The other run is the **reference**: the app's baseline from *Compare with baseline*, or any run from *Compare with…*. When it is not the baseline, the title reads *“Run B” vs “Run A”*, the intro says *Reference: Run A (saved …), not this app's baseline*, and *Reference* replaces *Baseline* on the page (the version banner, the links, the Aligned view's column, the pair Inspector). **Swap** compares the other way round (`#/runs/<reference>/compare/<run>`).
  * **Match events by Sequence** (the default, Milestone 13): each run's events, in device-time order, are aligned like a text diff on their event names (a longest common subsequence), so an extra or missing event is one row and the events after it stay paired. When several pairings pair as many events, the one whose pairs share more parameter values (same name and logged text, volatile parameters left out) wins, then the one whose pairs are closer in time since each run's first event; on a full tie, a pair, then leaving the baseline's event unpaired. Above 4,000,000 event pairs to weigh (for example 2,000 events in each run) the events are paired by name only, without these tie-breaks, and the page says so;
  * **moved events** (Milestone 16, sequence matching only): an event that moved past other events (logged before them in one run and after them in the other) cannot stay in the alignment. After it, a leftover baseline event and a leftover run event with the same name are paired as one *moved event* when that name has exactly one leftover on each side, or when they share enough parameters: counting non-volatile parameters by name, the ones with the same logged text on both sides, times two, are at least as many as the names on either side (and there is at least one name). Pairs are chosen greedily: the most equal parameters first, then the closest in time since each run's first event, then the baseline's order and the run's. A moved event is compared parameter by parameter like a matched one; its row sits at the run event's place, and notes where the baseline's event was (the row after the baseline's nearest earlier event that is not itself moved). Occurrence matching never moves anything;
  * **Match events by Occurrence** (Milestone 12): the 1st `screen_view` of the run with the 1st of the baseline, the 2nd with the 2nd, and so on. One extra event early on shifts every later pair of that name;
  * an event with no partner is a *missing event* (only in the baseline) or an *added event* (only in the run); a *moved event* names both sides' occurrences (`watch_progress #2` → `watch_progress #3`);
  * matched (and moved) events are compared parameter by parameter, by name: *missing parameter*, *added parameter*, *changed value* (the logged text differs: `1` and `1.0` are different, nothing is converted) and *changed type* (the stored type differs);
  * QA findings are compared per matched event from each run's frozen findings: *finding added* and *finding resolved*;
  * **volatile parameters** differ on every run. Built in: `ga_session_id` (`_sid`), `ga_session_number` (`_sno`), `engagement_time_msec` (`_et`), `ga_screen_id` (`_si`), `ga_previous_id` (`_pi`). An app adds its own in its QA rules, as `comparison.volatileParameters` (for example an app's own session id, or a load time): see *QA rules*. **Treat as volatile…** on a changed value opens the app's rules with that parameter added (nothing is saved until you click **Save**). The list is the app's current one, not frozen with a run: a change applies to every comparison at once, and the page names the rules revision it used. Value and type changes of volatile parameters are skipped and counted unless you tick **Include volatile parameters**; a volatile parameter that is added or missing is always shown;
  * **app versions:** when the two sessions' app versions differ, a banner names both (*baseline 2027.0.0 (423), this run 2027.1.0 (425)*), and a changed value that goes from the baseline's version name or code to the run's (an app's `build` parameter going from `423` to `425`) is marked *version*. It is still listed; **Hide changes that follow the version** hides it;
  * **Differences** lists the differences in sequence order (by run time with occurrence matching) and filters them by kind. Each row links to the event in this run's timeline (**Run**) and to its partner in the baseline's timeline (**Baseline**), and names the baseline's occurrence when it differs (`screen_view #1 · baseline #2`). **Inspect pair** opens the row in the Aligned view with the pair Inspector;
  * **Aligned** shows both runs side by side, one numbered line per pair or unpaired event, with each event's occurrence and time since its run's first event, and a mark: `=` no differences, `≠ 3` differences, `−` missing in this run, `+` added in this run, `↕` a moved pair (`↕ ≠ 2` with two other differences; its baseline side says *from row N*). **Only rows with differences** hides the rest;
  * **pair Inspector** (Milestone 16): click a row of the Aligned view, or move with <kbd>↑</kbd> <kbd>↓</kbd> (<kbd>Home</kbd>, <kbd>End</kbd>) and press <kbd>Enter</kbd>, to open both of its events in a resizable side panel; with the panel open, <kbd>↑</kbd> <kbd>↓</kbd> move it to the next row and <kbd>Esc</kbd> closes it. Its header names the event, `baseline #2 → run #3` (or *moved from row 7*) and links to each event in its own timeline. First, a table with one row per parameter in either event (*Parameter* | *Baseline* | *Run*): each value is the logged text as stored, with its type under it when the two types differ, *—* on a side that lacks it, and rows that differ highlighted in the colour of their kind (*version* marked as in the Differences table). Volatile parameters stay in the table, muted and marked *volatile*, whatever *Include volatile parameters* says. **Only differing parameters** filters it. Under it, the pair's *finding added / resolved* rows. Then each event's own Inspector (the Timeline's, with its Payload and Metadata tabs): side by side when the panel gives each at least 400 px, otherwise a *Baseline / Run* switch. An event without a partner shows in one Inspector with a note. The selection is page state, not in the URL.
* **Deleting:** retention never deletes a session that holds a saved run or saved events (see *Data, retention and deletion*). Deleting such a session by hand asks first and names what goes with it (*This also removes the saved run “…” and 2 saved events*). **Delete all local data** removes saved events and runs with everything else.
* **Every open tab follows** (Milestone 15): after each save, unsave, run save, rename, baseline change or removal, and after a delete that removes saved items, the agent sends `saved.changed` to every open page. Each re-reads the saved ids and run count, so the *Saved events* and *Saved runs* counts in the masthead and the bookmark marks on Live and Timeline rows change in every tab without a reload, and an open *Saved events*, *Saved runs* or *Compare* page re-reads its list.
* The application log records only that something was saved or changed (`saved.event_changed`, `saved.run_changed`): never an event, a value or a run's name.

### Sequences

Milestone 17. A **sequence** is the expected journey of one app, written down as ordered steps: `screen_view` *Home* → `view_item` → `add_to_cart` → `begin_checkout`. Test it on any saved run or stored session of that app, or follow it on the Live debugger while you walk the journey on the phone. Sequences are stored by the agent in its database (migration 10), one per name per app.

**The format** (`nexus-mobile.sequence`, version 2 since Milestone 19; `packages/event-engine/src/sequences.ts`). The schema is strict (unknown keys are refused) and bounded, because a sequence file can come from someone else:

* `appIdentifier`, `name` (1–120 characters, trimmed), an optional `description` (≤ 2000), `strict`, `ignoredEvents` (≤ 100 names) and `steps` (1–50).
* A **step** is an event name (1–100 characters) with an optional `label` (shown instead of the name) and up to 20 **conditions**. Each condition names a parameter (by name or short name) and a `check`; see *Conditions* below. One parameter can have several conditions; the same condition twice is refused.
* **Matching:** an event matches a step when its event name or short name is the step's name and every condition holds. The ignore list matches names the same way.
* **Version 1 files** (Milestones 17 and 18) are still read: `{ parameter }` becomes *is present* and `{ parameter, equals }` becomes *equals*. Stored version 1 sequences are upgraded when read and written as version 2 the next time they are saved; there is no migration. An agent before Milestone 19 cannot read a version 2 file.
* A new sequence is strict and ignores GA4's automatically collected events: `user_engagement`, `session_start`, `first_open`, `app_update`, `os_update`, `app_exception`, `firebase_campaign`. `screen_view` is not on the list, because it is usually a step.

**Conditions** (Milestone 19). Every check reads the logged `rawValue` text; nothing is parsed into another type or coerced. Every check except *is absent* fails when the parameter is not logged, *does not equal* included. *Any case* lower-cases both sides, as QA rules' allowed values do.

| Check | Example | Holds when |
| --- | --- | --- |
| is present | `item_id present` | the parameter is logged (any value, even empty) |
| is absent | `coupon absent` | the parameter is not logged |
| equals | `firebase_screen = "Home"` | the text is exactly the value; `1` and `1.0` differ |
| does not equal | `firebase_screen ≠ "menu_debug"` | the parameter is logged with another text |
| contains | `promotion_name contains "spring"` | the text contains the value |
| is one of | `currency one of "USD", "EUR", "GBP"` | the text is one of up to 100 values (one per line in the builder) |
| matches pattern | `firebase_screen matches /menu_.*/` | a regular expression matches the **whole** text (`^(?:…)$`, Unicode); texts over 1,000 characters are not tested |
| number | `value > 0`, `value between 1 and 10` | the text is a plain decimal number (`-?digits[.digits]`: no spaces, `+`, exponent or separators) and `>`, `≥`, `<`, `≤`, `=` or *between* (inclusive) holds. Compared as decimal text, exactly: no floating point, so a 19-digit `ga_screen_id` compares correctly and `5.0` = `5` |
| same as step | `item_id = step 1's item_id` | the text equals the text of a parameter (the same name, or another) of the event matched to an **earlier** step in the same attempt; it fails while that step is not matched |

**Near misses** (Milestone 19). A *missing* step, and a *waiting* step on the Live tab, lists the attempt's events with the step's name that are not tied to a step and failed one of its conditions: each event (linked), then one line per failed condition, such as *`value`: is not > 0 · logged `0.00`* or *`item_id`: does not equal step 1's item_id · logged `B` · step 1 logged `A`*. At most 3 events are listed per step, with *and N more*. With no attempt at all, each step that never matched lists its near misses over the whole capture, using only its conditions that do not compare with another step (its count says *not counting comparisons with other steps*).

**Attempts.** Events are taken in order (device time, then received time, then id), cut first to the optional *Start at* and *End at* events, both included. The first event that matches step 1 starts an attempt. While an attempt waits for step *c*, each event is checked in this order:

1. It matches step *c*: that step is **matched**.
2. It matches step 1 (and *c* > 1): the attempt ends and a new one starts. Rule 1 comes first, so a journey whose later step has step 1's name still works.
3. It matches a later step *k*: the steps between are skipped and step *k* is matched.
4. It matches an earlier step: a skipped step that turns up late becomes **out of order**; otherwise the event is a **duplicate** of that step.
5. It is on the ignore list: **ignored**.
6. Otherwise it is **unexpected** in strict mode, and *not a step* (muted) when *Strict* is off.

When an attempt ends, unexpected events after its last step event become *after the journey* and are not flagged. Steps never reached are **missing**, except in the last attempt of a capture that is still running, where they are **waiting**. Skipped steps that never turned up are missing. Events before the first attempt are counted, not flagged.

An attempt **fails** on any missing or out-of-order step, and in strict mode on any unexpected event or duplicate. Otherwise it is **in progress** while a step is waiting, and **passed** when every step is matched. With no attempt at all, the page says how often each step appeared (*Step 1 (`screen_view` …) never appeared*). Results are computed when you look, never stored, so they follow the current sequence and the stored events. The agent and the browser run the same function; 20,000 events against 50 steps take well under the test's 2 s limit, and about the same with every kind of check in use.

**The Sequences page** (`#/sequences`, in the masthead after *Saved runs*):

* The list groups sequences by app, each with its step count, *strict* or *order only*, and when it was updated. **New sequence** takes the app (recent apps, apps with rules, or typed). **Import** reads a `nexus-mobile.sequence` file; a file whose name is already taken for that app is refused (`name_taken`).
* **One sequence** (`#/sequences/<id>`) is the builder and the test, side by side from 1280 px. The builder has the name, description, *Strict*, the steps (event name, label, conditions; move up or down, remove, *+ Condition*) and the ignore list. Each condition shows only the inputs its check uses, and its own problems under it (*pattern: invalid regular expression: …*). Moving a step renumbers the *same as step* conditions that name it; a step another step compares with cannot be removed (its button says which steps) (chips, add, *Reset to defaults*). Event and parameter names are suggested from the tested capture. Problems show as you type, in words (*Step 2, condition 1, parameter: is empty*). **Save** sends the revision it started from: if another tab saved in between, a banner says so, *Save* is disabled, and **Reload** shows the newer revision (the agent refuses a stale save with 409 `sequence_changed`). An open page with no unsaved edit follows another tab's save by itself. **Export** (`<app>-<name>.sequence.json`), **Duplicate** and **Delete** (after a confirmation) are beside it.
* **The test** (`#/sequences/<id>/test/<sessionId>`): pick a capture (the app's saved runs first, the baseline marked, then its other sessions newest first; two captures with the same label get the start of their session id), and optionally *Start at* and *End at*. The summary reads *3 attempts · 1 passed · 2 failed*. Each attempt is a card with its steps and their marks, each tied event linked to its place in the Session Timeline; **Show all events** lists the attempt's events with their marks (unexpected and duplicates highlighted, ignored and after muted). Failed attempts start open. A saved sequence is tested by the agent; a sequence with unsaved edits is tested in the page on the capture's events, so you can try a change before saving it. **Refresh** re-reads a capture that is still running.
* **Test a sequence…** on the Session Timeline header and on each *Saved runs* row lists the app's sequences and opens one tested on that capture, or starts a new one for the app.

**Live tracking.** The Live stream card has a third tab, **Sequence** (also in the tabs below 1024 px). Choose one of the shown session's app's sequences; the choice is remembered per app (at most 20 apps). The page checks it on the events it holds for that session, again at most every 250 ms as events arrive, and treats the session as running while it captures. The tab shows the latest attempt's steps ticking from *waiting* to *matched*, findings in the error tone, a line for earlier attempts, and **Open in Sequences**; choosing a step's event selects it in the Inspector. The tab's label shows progress (*2/5*), red when the latest attempt has a finding; it never switches tabs by itself. When the page has dropped older events (more than 1,000 at connect, or past 5,000), a note says the result covers only the events on the page, with a link to the full test.

* **Every open tab follows:** after each create, save or delete the agent sends `sequences.changed` with the app; open Sequences pages and Live tabs re-read.
* The application log records only that a sequence changed (`sequence.changed` with `action`: `created`, `updated` or `deleted`): never its name, steps or values.

### QA report

Milestone 18. A **QA report** is one capture written up for someone outside the tool: what was tested, on which build and device, what was found, and what the reviewer concluded. It is a page in the app, styled for print. **Print / Save as PDF** opens the browser's print dialog; choose *Save as PDF* there. There is no PDF writer and no embedded font, and nothing is stored: the report is built from what the agent holds each time it is opened, and the verdict and notes go when you leave the page.

**Open it** with **Report…** on the Session Timeline header, on each *Saved runs* row, on the Compare page (the comparison with that reference is preselected) or on the Sequences test panel (that sequence is preselected). The page is `#/sessions/<id>/report`, with the optional `?sequence=<id>` and `?against=<run id>`. A session that is still capturing cannot be reported: *Report…* is disabled with *Stop the capture to make a report*, as *Save run…* is.

**Which findings it uses:**

* **A saved run:** the findings frozen when the run was saved (`GET /api/saved-runs/:id/findings`), so a report agrees with the run's comparisons. The report says *QA frozen when the run was saved (rules revision N, date)*.
* **Any other session:** the app's current rules. The report says *QA with the app's current rules (revision N)*, or *default rules*.

**What is in it:**

* **The header:** *Analytics QA report*, the run's name or the session's label, the app, its version and code, the platform, the device model and OS version, the capture's start and end (local time with the zone), its duration in words (*8 min 25 s*) and event count, and *Generated … by Nexus Mobile* with the agent version.
* **The reviewer's verdict:** *Approved*, *Changes needed* or *Needs review*, the reviewer's name and notes (plain text, line breaks kept), labelled as the reviewer's. With no verdict chosen the block is left out. The tool never computes a verdict: there is no *Ready to launch*, no pass rate and no percentage anywhere.
* **The counts:** *Events captured*, *Event names*, *Events with findings*, then *Fail*, *Warning* and *Not checkable*, each counted on its own. *Not checkable* is never counted as passed. With sequences or a comparison, a line each (*Sequences: 2 · attempts passed 3 · failed 1*, *Differences: 9 (against “Run A”)*).
* **The disclaimer**, always, under the counts: *From local device logs only. This report does not show that Google Analytics received, accepted or processed these events.*
* **Events by name:** one row per event name with its count, its worst status (fail, then warning, then not checkable; a name with none reads *no findings*) and its distinct findings, each once with how many events had it (*×3*). Worst first, then by name. Findings contain no captured values.
* **Sequences** (optional, at most 5 of the app's sequences): each one's steps, *strict* or *order only*, its summary, and each attempt with its steps marked *matched*, *out of order* or *missing* and the device time of each tied event. A missing step lists its near misses (at most 3), with their logged values redacted like the appendix's. Device times print in one shape on both platforms, `2026-12-08 13:16:42.542 -0600` in the device's offset: on iOS that is the normalized time, whose year and zone are inferred (see *Limitations*), not the syslog text. Unexpected events are listed by name and count (*12 unexpected events: `activity_start` ×4, …*), never with values. The whole capture is tested; *waiting* never appears, since the capture has stopped.
* **Comparison** (optional, a saved run only, when its app has another run): against the baseline, or any other run of the app; sequence matching with volatile parameters ignored, as the Compare page's defaults. It states the match method, how many volatile changes were skipped and the rules revision of the volatile list, shows the version banner when the app versions differ, counts the differences by kind and lists them (kind, event and occurrence, parameter, reference value → run value), at most 200 rows, then *and N more: open the Compare page*.
* **Appendix** (optional, off by default): every event in order, with its device time and each parameter's name, short name, logged `rawValue` and type. At most 2,000 events, then *Appendix limited to the first 2,000 of N events. Use Export CSV for all of them.*

**Redaction** uses the export dialog's rules and the same redactor, one for the whole report, so a value gets the same placeholder in every section. It applies to the header (the device id and the Firebase app id), the comparison's values, the sequences' near-miss values and the appendix; event names, finding messages and sequence names are kept. Unlike the export dialog it is **on by default with every rule ticked**, because a report is made to be shared. Switching it off shows a warning. The report's footer names the rules it applied and the replacement count (*Redacted: gmp_app_id, uuid, … · 14 replacements*), or says *Not redacted: contains identifiers as logged* in the error tone. As with exports, redaction is not anonymisation: read the report before you share it.

**The reviewer's name** is remembered in this browser's preferences (`reportReviewer`, at most 120 characters). The verdict and the notes (at most 2,000 characters) are page state only, and the page says so.

**Printing:**

* *Print / Save as PDF* is disabled while anything loads (the report says what it is waiting for) and after a failed read, so a partial report is never printed.
* The suggested file name is `<app>-<run or session label>-qa-report-<YYYY-MM-DD>`, made file-safe: the page title is set to it while the print dialog is open, since browsers use the title as the PDF's name.
* The report always prints in the light theme, whatever theme is on screen (dark and Windows 98 included), and every status keeps its word, so a black-and-white print still reads.
* The masthead, the setup panel and every button are left out. Pages have 16 mm margins and *Page N of M* at the bottom right where the browser supports `@page` margin boxes (Chrome does). The counts, the reviewer block, each event-name row and each sequence attempt are kept on one page, headings stay with their first row, and a table's header repeats on each page. Long values wrap; nothing is cut off at the page edge.
* On screen the setup panel (*Sections*, *Redaction*, *Reviewer*) sits beside the report from 1280 px, above it below that. The report is shown at page width, in the light theme, exactly as it prints.

#### Pass report

Milestone 20. A **pass report** is one QA pass over several captures: the same build on two phones, a journey tested on Android and iOS, or a few runs of one flow. It is a print page like the QA report, printed the same way, and nothing is stored: the selection is in the URL (`#/reports/pass?s=<id>,<id>…`, with the optional `name=` and `sequence=`), so reloading or sharing the link opens the same pass. The reviewer's verdict and notes go when you leave the page.

**Open it** from:

* **Saved runs:** check 2–6 runs (a checkbox on each row) and choose **Pass report…** at the top. The captures are in the order you checked them.
* **Sessions:** check 2–6 stopped sessions and choose **Pass report…** beside *Delete selected*. A session that is still capturing cannot be checked for it.
* **A QA report:** **Add captures…** opens a pass that starts with that capture and its chosen sequences; add the rest there.

**Captures.** 2 to 6 stopped captures, saved runs or stored sessions, possibly from different apps. With 1, the page says that one capture is a QA report and *Print* stays disabled. A link with more than 6, duplicates or ids that are not session ids keeps the first 6 valid ones and says what it left out. On the page each capture can be moved up or down, removed or added (*Saved runs* and *Sessions, newest first*), and has its own *Sections*: sequences (at most 5 of its app's), the comparison with another run of its app (saved runs only) and the appendix. A sequence in the link is chosen on every capture whose app has it. The pass has a name (*QA pass* by default, at most 120 characters).

**What is in it:**

* **The summary:** *QA pass report*, the pass name, what it covers (each app, version and platform once), the number of captures, the earliest start and latest end, and a *Redaction* line; then the reviewer's verdict and notes and the local-logs-only disclaimer, once for the whole pass.
* **Captures:** one row per capture, linked to its section (with its page number where the browser supports `target-counter`): its name, the device model and OS version (never a serial), app and version, events, *Fail*, *Warning*, *Not checkable*, the sequences' results, the comparison's differences (*8 against capture 1* when the reference run is in the pass) and where its QA came from (frozen or current rules).
* **Event coverage:** each event name against each capture, *N · status* (worst status) or *not logged*. A name is **missing** (a shaded cell) only from a capture whose app logged it in another capture, so an event the other app never logs is not counted as a gap. Names missing from a capture come first, then names whose status differs between the captures that logged them, then the rest, by name. When the captures come from more than one app, a note says that names are compared exactly as each app logged them.
* **Recurring findings:** findings (the same event, status and message) seen in 2 or more captures, with in how many captures and on how many events. The rest are counted: *N other findings occur in one capture only: see that capture's section.*
* **Sequences across captures:** a sequence chosen on 2 or more captures, **matched by name**, since each app has its own copy: *passed*, *passed ×N*, *failed (step N missing)* and so on per capture, or *not tested*.
* **One section per capture**, each starting on a new page: *Capture i of n*, its header, counts and the QA report's body (events by name, sequences, comparison, appendix), as its own QA report shows them.
* **The redaction rules and counts**, once, at the end.

**Redaction** is on by default, with every rule, as in the QA report. One redactor serves the whole pass, so a value gets the same placeholder in every capture (the same phone is *REDACTED-DEVICE-1* in each), and every capture's device id is known to it first, so a serial logged in another capture's values is replaced too. The appendices share a limit of 6,000 events in all; a capture past it says so and points to *Export CSV*.

**Printing** follows the QA report's rules, always light. Each capture's section starts on a new page, the summary's tables repeat their header row, and the coverage table's columns narrow as captures are added. *Print / Save as PDF* is disabled until every capture and every chosen part has loaded; a capture that failed to load shows its error and a *Retry*. The suggested file name is the pass name with the date, made file-safe (`qa-pass-2026-12-10`). The page reads the agent at most two requests at a time.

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
* **Rules** (`#/rules/<package>`) is a JSON editor with live validation. Its buttons:
  * **Save**, **Revert**, **Format**, **Delete saved rules…**;
  * **Export rules file** saves a `nexus-mobile-rules-<package>.json`;
  * **Import file…** reads a rules file, or the rules inside a session export. The file must be for the same app, and it is not saved until you click **Save**.
* The side panel lists what the current rules check and what each check can conclude.
* **Start a rule from this event…** (Inspector) adds a draft rule for that event name to the editor. The draft marks every parameter the event logged as `required`. It copies no values, and nothing is saved until you click **Save**.

**Format** (`nexus-mobile.rules`, version 2). The schema is strict: an unknown key, a duplicate event rule or a duplicate parameter rule is refused, with the path of the problem. Version 2 (Milestone 13) adds the optional `comparison` section; a version 1 file (Milestones 4–12) is still read, as version 2 without it, and is written as version 2 when saved.

```jsonc
{
  "format": "nexus-mobile.rules",
  "formatVersion": 2,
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
  ],
  "comparison": {                                 // optional, formatVersion 2: run comparison only, no QA check uses it
    "volatileParameters": ["session_id", "time"]  // this app's values that differ on every run (name or short name, unique, at most 100)
  }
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

**Session JSON** (`nexus-mobile-session-<id>.json`): lossless, and reopens in this tool.

```text
{ format: "nexus-mobile.session", formatVersion: 2 (3 for iOS sessions), eventModelVersion: 1,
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

**Event JSON** (`nexus-mobile-event-<name>-<id>.json`): one event and its evidence lines with roles, plus the same version fields (`format: "nexus-mobile.event"`). It also has a `qa` section with every result for that event, passes included, and the rules used. If the rules changed while the export was being read, `qa` is left out and the dialog says so. This file is for reading and sharing; it cannot be imported as a session.

**CSV** (UTF-8 with BOM, CRLF, every field quoted): one row per event parameter; an event with no parameters gets one row with empty parameter columns. Columns:

```text
session_id, event_id, event_name, device_time_text, device_time_iso, received_at, platform, device_id,
app_package, app_version, param_index, param_name, param_short_name, raw_value, type, type_source,
value_json, confidence, attribution, record_kind, parser_version, warnings_json, redaction_rules
```

`redaction_rules` (new in Milestone 6, the last column) lists the redaction rules applied to the file, comma-separated in the order of the table below, and is empty when the file is not redacted. **Export CSV** opens the same dialog as the JSON exports.

`raw_value` is the exact logged text. **Values are not escaped against spreadsheet formulas**: a value logged as `=…`, `+…`, `-…` or `@…` may be evaluated if you open the file in Excel, Numbers or Sheets. Import it as text, or open it in a text editor, if the capture may contain such values.

**Redact identifiers** (export dialog, for session JSON, event JSON and CSV): applies the rules you tick, the same ones `pnpm redact` uses, consistently across raw lines and parameters. Switching redaction on ticks every rule. The preview shows the counts per rule (*off* for an unticked rule) and before/after samples before you save. Redacting with no rule ticked is refused. The stored session is never changed; only the file is redacted, and its name gets `-redacted`.

| Rule | Replaces |
|---|---|
| `gmp_app_id` | Firebase app ids (`1:…:android:…`, `1:…:ios:…`) |
| `uuid` | UUIDs (advertising id, app-generated ids) |
| `ga_session_id` | `ga_session_id` / `_sid` values |
| `instance_ids` | upload-batch identity fields (`app_instance_id`, `firebase_instance_id`, `resettable_device_id`, `dev_cert_hash`, `consent_*`) |
| `device_serial` | the device serial (becomes `REDACTED-DEVICE-1`) |

Event names and every other value are kept as logged. Redaction is not anonymisation: read the preview.

In a JSON export, `redaction.rules` lists **the rules you chose**, whether or not each one matched anything (until Milestone 6 it listed only the rules that matched). `redaction.replacements` counts the replacements per rule.

**Import** (Sessions → Import, or `POST /api/sessions/import`):

* Files up to 64 MiB. The whole file is checked before anything is written, and written in one transaction: a failed import stores nothing.
* Checks: format and versions, the shape of every record (unknown fields are refused), size limits (1M raw lines, 250k events, nesting depth 64), and that every reference in the file resolves (events and diagnostics to raw lines, events to the session and device).
* Format versions 1, 2 and 3 import. A version 1 file that contains `qa` is refused.
* A `qa` section is checked: its rule set must be valid and for the session's app, and every finding's event and matched events must be in the file. It is then reported (`qaInFile`: count, engine version, rule revision) but **not stored**. The findings are not trusted: the imported session is checked against *this* machine's rules for the app, like any other session. To see the sender's rules, use Rules → **Import file…** with the session file.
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

(`nexus-mobile start` runs the same entry point.) It listens on `http://127.0.0.1:4173` only. On start it writes a per-launch API token to `~/.nexus-mobile/agent-token` (mode 0600). The database is `~/.nexus-mobile/agent.sqlite`. Env overrides:

| Variable | |
|---|---|
| `NEXUS_MOBILE_DATA_DIR` | data directory (default `~/.nexus-mobile`) |
| `NEXUS_MOBILE_PORT` | port (default 4173); the host is always 127.0.0.1 |
| `NEXUS_MOBILE_ADB` | adb binary |
| `NEXUS_MOBILE_IDEVICE_DIR` | folder with the libimobiledevice tools |
| `NEXUS_MOBILE_DEVELOPER_DIR` | Xcode's `Contents/Developer`, for devicectl |
| `NEXUS_MOBILE_ALLOWED_ORIGINS` | extra browser origins (`pnpm dev` sets the Vite ones) |
| `NEXUS_MOBILE_WEB_DIST` | built UI folder (default `apps/web/dist`) |
| `NEXUS_MOBILE_LOG_LEVEL` | `debug`, `info` (default), `warn`, `error` |
| `NEXUS_MOBILE_LOG_CONSOLE` | `text` (default), `json`, `off` |

`bin/nexus-mobile` also reads `NEXUS_MOBILE_NODE` (the Node.js binary to use).

Exit codes: 0 after a clean stop, 1 if the shutdown timed out (20 s) or the agent crashed, 2 if it could not start. A start failure prints `<code>: <message>` and the fix (see *Troubleshooting*).

```bash
T=$(cat ~/.nexus-mobile/agent-token)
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

On stop, or on agent shutdown (Ctrl-C), it restores both tags with `setprop log.tag.FA '""'` and checks them with `getprop`, unless they were already `VERBOSE` when it started (see below). If the device is unplugged at that moment, the restore is retried automatically when it reconnects; `/api/capture/status` lists any pending restores.

#### Two captures of one Android phone

The log tags are a setting of the phone, shared by everything that reads its log: a second Nexus Mobile agent, Android Studio, a script. Agents do not talk to each other, so (Milestone 15):

* **At start** the agent reads the tags before setting them. If either is already `VERBOSE`, another capture may be using the phone: the warning `log_tag_was_set` says so, and this capture **leaves the tags on at Stop**, so the other capture keeps receiving events. Its stop report says *Log tags left on: they were on before this capture* (`keptVerbose: true` in the API) and still lists the commands to empty them by hand; the info diagnostic `log_tags_left_verbose` gives them too. Nothing restores them later: the session is stored with no pending restore, also if the agent is killed. Tags found empty, or set to anything else, are restored to empty as before.
* **While capturing** (running, not paused or disconnected) the agent reads both tags every 10 s. If another process changed them, for example another capture's Stop emptied them, it sets them back to `VERBOSE`, checks them, and adds one warning `log_tags_changed`, which shows on the Live page at once: which tag changed, about when, and the window in which events may be missing (`Events logged between <last good check> and <now> may be missing`). One diagnostic per change, not per check. If they cannot be set back, an error diagnostic (`log_tags_set_back_failed`) says so and the capture keeps running and checking.
* So with two captures of one phone, stop the one that started first last, or empty the tags by hand afterwards: `adb -s <serial> shell setprop log.tag.FA '""'` and the same for `log.tag.FA-SVC`.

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

**Disconnects.** When the cable is pulled, idevicesyslog prints `[disconnected:<udid>]` and exits. The agent records the disconnect and polls for the iPhone. When it is back and trusted, the agent starts a new idevicesyslog, which prints `[connected:<udid>]`. Each reconnect is a **gap**: the relay sends only new records, so whatever the app logged in between is not in the session. Records are never merged or de-duplicated across connections. An unexpected exit with the iPhone still attached is restarted, at most 3 times a minute. idevicesyslog also prints `[disconnected:<udid>]` when the agent itself stops it (stop, pause). After a stop the line is kept in the raw log like the other status lines, without a disconnect warning; after a pause it is dropped with the rest of the paused window.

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
| POST | `/api/devices/:id/capture/pause` | `{ capture }` with `state: "paused"` and `pauses`. 404 `no_capture`; 409 `already_paused` / `not_capturing` (only `running`, `restarting` or `device_disconnected` can be paused) / `capture_busy`. See *Pause and resume* |
| POST | `/api/devices/:id/capture/resume` | `{ capture }`, running again in the same session. 404 `no_capture`; 409 `not_paused` / `capture_busy` / `device_not_ready`; Android 500 `setprop_failed` / `device_time_unavailable`. On failure the capture stays paused |
| POST | `/api/devices/:id/capture/stop` | Android: the tag restore and whether debug mode is still on. iOS: `logTags.notApplicable: true`, and `ios.debug` (what the log showed) |
| GET | `/api/capture/status` | `captures` (running or paused, each with `pauses`), `ended` (last ended capture per device, so a failure stays visible), `pendingCleanups`. iOS captures add `platform` and `ios` (mode, processes seen with their attribution and debug state, observed debug state, gaps, launched pid) and the counts `pendingAttribution` / `ambiguousEvents` |
| GET | `/api/devices/:id/debug-mode` | Android: current `debug.firebase.analytics.app` value. iOS (`?bundleId=`): `observed` (what the log showed), `canLaunch` / `cannotLaunchReason`, and the exact devicectl commands |
| POST | `/api/devices/:id/debug-mode/enable` | Android `{ packageName, acknowledgeProductionImpact: true }`. iOS `{ packageName, acknowledgeProductionImpact: true, acknowledgeRelaunch: true }`: relaunches with `-FIRDebugEnabled` |
| POST | `/api/devices/:id/debug-mode/disable` | Android: `setprop debug.firebase.analytics.app .none.`. iOS `{ packageName, acknowledgeRelaunch: true }`: launches once with `-FIRDebugDisabled` |
| GET | `/api/sessions` | `?limit=1–1000 (default 200)&offset=`; newest first, with device, app version and counts; returns `total` |
| GET | `/api/sessions/:id` | one session with counts and `pauses` |
| GET | `/api/sessions/:id/events` | `?order=asc\|desc&limit=&offset=&name=`; returns `total` |
| GET | `/api/sessions/:id/rejected-events`, `/diagnostics`, `/raw-records` | |
| GET | `/api/events/:id` | normalized event + raw evidence; `savedAt` (null if the event is not saved) |
| GET | `/api/sessions/:id/export` | session JSON (`nexus-mobile.session`, format 2 with `qa`; format 3 for iOS sessions), as an attachment |
| POST | `/api/sessions/import` | body: a session export file (≤ 64 MiB, format 1, 2 or 3); `?as=copy` for new ids; 201 with the new session, counts and `qaInFile`; 400 with `issues` if invalid; 409 `session_exists` / `id_conflict`; 413 `too_large` |
| DELETE | `/api/sessions/:id` | `?includeSaved=true` to also delete its saved run and saved events; 204; 409 `session_active` while the capture runs; 409 `session_saved` with `details.saved` (`[{ sessionId, runName, savedEvents }]`) if it holds saved items and `includeSaved` is not set; 404 if it does not exist |
| POST | `/api/sessions/delete` | `{ ids: [...], includeSaved? }` (1–1000): all or nothing; `{ deleted, ids }`; 409 `session_active` with `details.activeSessionIds`; 409 `session_saved` with `details.saved`; 404 `not_found` with `details.missingSessionIds` |
| GET | `/api/saved-events` | `?limit=1–500 (default 50)&offset=`; `{ savedEvents: [{ event, session, savedAt }], total, limit, offset }`, newest saved first |
| GET | `/api/saved-events/ids` | `{ ids }`: every saved event id (the UI marks rows with it) |
| PUT | `/api/saved-events/:eventId` | save; idempotent (saving again keeps the first `savedAt`); `{ eventId, savedAt }`; 404 if there is no such event |
| DELETE | `/api/saved-events/:eventId` | 204; 404 if it is not saved |
| GET | `/api/saved-runs` | `{ runs }`: each run (`id`, `name`, `savedAt`, `isBaseline`, `appIdentifier`, `sessionId`, `qa` summary of its frozen findings) with its `session` as the session list shows it |
| POST | `/api/saved-runs` | `{ sessionId, name }` (name 1–120 characters, trimmed); 201 `{ run }`; 404 no such session; 409 `session_active` (still capturing) / `already_saved` with `details.runId` |
| PATCH | `/api/saved-runs/:id` | `{ name?, baseline? }` (at least one); `{ run }`. `baseline: true` makes it the app's only baseline |
| DELETE | `/api/saved-runs/:id` | 204; the session stays; 404 if there is no such run |
| GET | `/api/saved-runs/:id/findings` | Milestone 18. `{ run, qa }`: `qa` is the run's frozen QA as a session export holds it (`findings`, `summary`, `ruleSet`, `ruleSetRevision`, `computedAt`, the engine and rules format versions), validated on read; for the QA report. 404 `not_found` if there is no such run; 500 `stored_run_invalid` if its stored findings no longer validate |
| GET | `/api/saved-runs/:id/compare` | `?against=<run id>` (the reference: any other run of the same app, the baseline or not)`&volatile=ignore\|include` (default `ignore`)`&match=sequence\|occurrence` (default `sequence`); `{ run, baseline, comparison }` (`baseline` is the reference run, whichever it is) with `match`, `alignment.method` (`sequence`, `names_only` above the size cap, or `occurrence`), `counts`, `differences` (each with `baselineOccurrence`, `runOccurrence`, `position`, `versionLinked`; kind `moved_event` (Milestone 16), `before` and `after` the two sides' keys, followed by the pair's parameter and finding differences), `aligned` (one row per pair or unpaired event: ids, occurrences, offsets, difference count, `moved` and `movedFrom` (the row the baseline's event would have had; null unless moved); no values), `matchedEvents`, `movedEvents` (moved pairs, not in `matchedEvents`; always 0 with `match=occurrence`), `volatileSkipped`, `versionLinked`, `versions` (both sessions' app version and code, `differ`) and `volatileParameters` (`builtIn`, the app's own, `ruleSetRevision`); 400 `different_apps` or a bad query; 404 if either run does not exist |
| POST | `/api/data/delete-all` | `{ confirm: "delete all local data", includeRuleSets?, includeLogs? }`: every session, device, retention run and pre-migration backup, then `VACUUM`; `includeRuleSets` also deletes the sequences (Milestone 17); `{ deletedSessions, deletedRuleSets, deletedSequences, deletedLogFiles, deletedBackups, databaseFileBytes }`; 409 `captures_running` |
| GET | `/api/settings/retention` | `{ settings, updatedAt, lastRun, intervalMs }` |
| PUT | `/api/settings/retention` | `{ enabled, maxAgeDays, maxSessions, maxDataMiB }` (each limit a whole number or `null`); returns the stored state |
| POST | `/api/retention/preview` | `{ settings? }` (default: the saved ones): `{ candidates, skippedActive, skippedSaved, totals, databaseFileBytes, ... }`. Deletes nothing |
| POST | `/api/retention/run` | `{ expectedIds }`: the candidate ids from the preview you reviewed; `{ run }`; 409 `retention_preview_changed` with `details.preview` if the run would delete anything else |
| GET | `/api/agent` | version, pid, start time, data dir, database, log and token paths, schema version, `recoveredSessions` |
| GET | `/api/sessions/:id/findings` | `?eventId=` (optional); every QA result (passes included) for the session's stored events with the app's current rules, plus `summary`, `ruleSetStored` and `ruleSetRevision` |
| GET | `/api/rules` | every saved rule set (`ruleSet`, `revision`, `updatedAt`) |
| GET | `/api/rules/:app` | the app's rule set; `stored: false` and `revision: null` with the defaults if none is saved; 500 `stored_rules_invalid` if the stored row no longer validates |
| PUT | `/api/rules/:app` | `{ ruleSet, baseRevision }` (`null` when nothing is saved yet), ≤ 4 MiB; returns the stored rule set with its new revision; 400 `invalid_rules` / `not_a_rule_set` / `unsupported_version` with `issues`, 400 `app_mismatch`; 409 `rules_changed` with `currentRevision` |
| DELETE | `/api/rules/:app` | 204, back to the defaults; 404 if none is saved |
| GET | `/api/sequences` | Milestone 17. `?app=` (optional); `{ sequences }`, newest updated first: each `{ id, revision, createdAt, updatedAt, sequence }`; 500 `stored_sequence_invalid` if a stored row no longer validates |
| POST | `/api/sequences` | `{ sequence }` (a `nexus-mobile.sequence` document), ≤ 4 MiB; 201 with the stored sequence (revision 1); 400 `invalid_sequence` / `not_a_sequence` / `unsupported_version` with `issues`; 409 `name_taken` (the app has a sequence with that name) |
| PUT | `/api/sequences/:id` | `{ sequence, baseRevision }`; the stored sequence with its new revision; 400 as above, 400 `app_mismatch` (the app cannot change); 404; 409 `sequence_changed` with `currentRevision`, 409 `name_taken` |
| DELETE | `/api/sequences/:id` | 204; 404 if there is no such sequence |
| GET | `/api/sequences/:id/test` | `?session=<id>&from=<event id>&to=<event id>` (`from` and `to` optional, both included); `{ sequence, session, open, result }`: `session` is `{ id, appIdentifier, startedAt, status, deviceModel }`, `open` is true while it captures, `result` has `windowEventCount`, `beforeFirstAttempt`, `attempts` (each with `steps`, `events` and their marks, `findings`), `summary` and `stepCounts` (only with no attempt); 400 `different_apps`, `window_event_not_found`, `window_reversed`; 404 no such sequence or session |

Security: see *Security model*.

#### WebSocket messages (`packages/event-engine/src/protocol.ts`)

Every message is `{ v: 1, seq, at, type, payload }`. The first message is always `hello`. The UI refuses a version it does not know.

| `type` | When |
|---|---|
| `hello` | On connect: protocol version, agent version, agent start time, and `recoveredSessions` when this agent closed sessions a previous agent left open |
| `devices.updated` | When the device list or a device state changes. The agent polls `adb devices`, `idevice_id -l` and `idevicepair validate` every 2 s, only while a browser is connected |
| `capture.status` | On every capture state change, and at most once a second while counts change |
| `event.created` | After the event row is committed (it can already be read over REST) |
| `event.updated` | When upload-batch types are applied to a stored event |
| `parser.warning` | A parser or agent diagnostic with severity warning or error |
| `agent.error` | For example, the device poll failed |
| `rules.updated` | A rule set was saved or deleted: `appIdentifier`, `revision`, `updatedAt`, `deleted`. Open pages re-read the rules and recompute their findings |
| `sessions.deleted` | Sessions were deleted: `ids`, `all` (delete-all), `trigger` (`user`, `bulk`, `retention`, `delete_all`). Open lists re-read; the Live page drops a deleted session |
| `sequences.changed` | Milestone 17. A sequence was created, saved or deleted, or delete-all removed sequences: `{ appIdentifier }`, one per request (one per app for delete-all). Open Sequences pages and Live tabs re-read |
| `saved.changed` | Milestone 15. Something saved changed: an event saved or unsaved, a run saved, renamed, made or unmade the baseline or removed, or sessions deleted with saved items in them (sent after their `sessions.deleted`). Payload: the totals after the change, `{ events, runs }`. One per request; nothing when nothing changed. Open pages re-read their saved state |

A client that falls too far behind is disconnected (code 1013); it then reconnects and re-reads over REST.

### Pause and resume

**Pause capture** keeps the session open and stops the collector (`adb logcat` or `idevicesyslog`). **Nothing the device logs while paused is stored: no raw log lines, no events and no rejected events from the paused window.** Lines that reach the agent after the pause began are discarded; only the `capture_paused` / `capture_resumed` diagnostics mark the gap. **Resume capture** starts a new collector in the same session:

* **Android:** the log tags stay VERBOSE while paused (they are restored on stop, as usual) and debug mode is not touched. Resume checks the device, sets the tags again if needed, reads the device clock and starts `adb logcat -T <device time>`, so logcat does not print the paused window again; any line from before the resume that still arrives is discarded.
* **iOS:** `idevicesyslog` streams only new records, so the paused window is not replayed. Milestone 10 checked this on the iPhone 16 Pro (iOS, `com.tactic.cfaplaypilot`, stream only) with the app in use during the pause, against a second `idevicesyslog` connection running for the whole capture: in an 8 s pause the iPhone logged 75 Firebase records (11 events) and in a 75 s pause 181 records (23 events); the agent stored none of them, by device time or by content, and stored every record logged after the resume. So iOS has no time guard, and `capture_pauses.resume_device_epoch_ms` stays Android only. Records logged during the resume call itself (before the new connection attaches, well under a second) are not stored either.
* Each pause is stored (migration 7, table `capture_pauses`) on the host clock with how it ended: `resumed`, `stopped` (stopped while paused) or `agent_exited_without_stopping`. A `capture_paused` / `capture_resumed` diagnostic is added to the session.
* **Stop** works while paused and ends the pause.
* Session exports carry `pauses` (no format change; older files without it still import). Durations on the hero card and the Session Timeline leave paused time out.
* If the agent is killed while paused, the next start closes the session where the pause began (see *Restart and recovery*).

### Firebase debug mode (Android): explicit opt-in only

Not needed for capture: verbose logging alone shows every event in real time. Debug mode makes uploads immediate and so produces typed upload dumps quickly. **On a production build it sends `debug_mode` events to the production GA4 property, and those events still land in the BigQuery export.** It persists until disabled.

```bash
adb shell setprop debug.firebase.analytics.app <package>
adb shell setprop debug.firebase.analytics.app .none.   # disable
```

## Data, retention and deletion

Everything stays in the data directory (`~/.nexus-mobile`, or `NEXUS_MOBILE_DATA_DIR`), which is private to your user: the directory is 0700 and every file in it 0600. Looser permissions left by an older version are tightened at start, and each change is logged (`data.permissions_fixed`).

```text
agent.sqlite (+ -wal, -shm)   sessions, events, raw lines, rule sets, sequences, settings, retention runs, collector pids, saved events and runs
agent-token                   this launch's API token (removed on a clean stop)
agent.lock                    { pid, port, startedAt } of the running agent
logs/agent.log[.1-.5]         application log (see Application logs)
logs/console.log, launchd.log console output of nexus-mobile start --background / the login item
backups/agent-v<N>-<time>.sqlite   copy made before a schema upgrade (the last 3 are kept)
```

**Deleting.** A session that is capturing is never deleted, by any path. The database runs with SQLite `secure_delete` on, so deleted rows are overwritten in the file, and every delete checkpoints the WAL.

* One session: **Delete** on the Sessions page. If it holds a saved run or saved events, the confirmation names them and they are deleted with it.
* Several: tick them on the Sessions page (see *Sessions*).
* **Data & settings → Delete all local data:** type `delete all local data` to confirm. It deletes every session (events, raw lines, rejected events, diagnostics), every saved event and saved run, the device list, the retention history and the pre-migration backups, then runs `VACUUM`, so no deleted raw line is left in the file. Rule sets and sequences (Milestone 17) go only if you tick *Also delete the QA rule sets and sequences*, and log files only if you tick theirs. Retention settings are kept. Sequences are definitions, like rule sets: deleting a session or retention never touches them. Refused while any capture runs. Files you exported are not touched.

**Retention** (Data & settings → Retention) is **off by default**. Every limit is optional:

* **Age:** delete sessions older than N days. An imported session counts from when it was imported.
* **Count:** keep the newest N sessions.
* **Stored capture data:** keep the newest sessions while their total is within N MiB. The total counts raw log text, normalized event JSON and diagnostics, not SQLite overhead, so the database file is larger. The file shrinks only after delete-all, which runs `VACUUM`.

A session is deleted if any limit selects it. Sessions are ranked newest first, and capturing sessions are always kept. So are **saved** sessions: a session that is a saved run or holds saved events (Milestone 12). Both still count towards the limits, and the preview lists them as *kept: capturing* or *kept: saved*. To let one go, remove its run and bookmarks, or delete it by hand.

* **Preview before every run.** The page previews whatever you type before you save. **Run now…** shows the preview of the saved settings, and runs only after you confirm it. The run sends the ids you saw, and if anything else would be deleted (a capture started or ended, or a session was imported), it is refused with the new preview (409 `retention_preview_changed`).
* **Automatic runs** (when *Run automatically* is on and at least one limit is set) happen at agent start and every hour.
* Every run, manual or automatic, is stored with its settings and counts (the page shows the last one) and logged as `retention.run` with `trigger`, `deletedSessions`, `deletedEvents`, `deletedRawLines`, `skippedActive`, `skippedSaved`, `bytesFreed`.

Retention settings are stored in the database (`settings` table, migration 5).

## Restart and recovery

Only one agent runs per data directory: a second one stops with `already_running`. A lock left by an agent that was killed is detected (its pid is gone), replaced, and logged as `agent.lock_stale`.

When the agent was killed or crashed during a capture (SIGKILL, power loss), the next start:

1. **Closes every session it left open** as `aborted`, with end reason `agent_exited_without_stopping`. Its end time is the time of its last stored raw line (its start time if it has none). A session that was paused ends where its pause began, and the pause is closed with the same end reason. It adds a warning diagnostic `agent_restart_recovery` that says so. Nothing stored is lost; whatever the phone logged after that point is not in the session. Each one is logged (`recovery.session_closed`).
2. **Stops the collectors the killed agent left running.** SIGKILL does not reach the agent's children, so an `adb logcat` or `idevicesyslog` it started keeps running. Each collector's pid is recorded (migration 6). At start the agent sends it SIGTERM, then SIGKILL after 2 s, but only if that pid's command line is still that session's collector (`adb -s <serial> logcat …` / `idevicesyslog -u <udid> …`). A pid reused by another program is left alone. Logged as `recovery.collector_stopped`.
3. **Android:** marks the log-tag restore as pending (`recovery.cleanup_pending`; *Change device* and `/api/capture/status` list it), unless the tags were already `VERBOSE` when that capture started: those are left on, as its Stop would have done (Milestone 15). When the phone is connected, the agent restores `log.tag.FA` / `log.tag.FA-SVC` (`recovery.cleanup_done`). It also reads `debug.firebase.analytics.app` once and logs `recovery.debug_mode_on` if debug mode is on. It reports this and changes nothing.
4. **iOS:** nothing to restore on the iPhone. The session is closed as above.
5. Issues a new token. Open pages fetch it and reconnect by themselves, and show a banner: the agent restarted, the token changed, and which sessions were closed (with links).

On a clean stop (Ctrl-C, `nexus-mobile stop`, SIGTERM, logout with the login item), the agent stops every capture, restores the Android tags, closes the database, removes the token file and releases the lock. If that takes more than 20 s, it kills the collectors and exits 1.

## Application logs

`<data dir>/logs/agent.log`: one JSON object per line, `{ ts, level, code, msg, ...fields }`, rotated at 5 MiB with 5 old files kept (`agent.log.1` is the newest of those). The console gets the same entries as readable lines. The console is best effort: if a write to it fails (the terminal that ran `nexus-mobile start` was closed, or whatever read the agent's output quit), console output stops for good, `agent.console_lost` records why in the file, and the agent and its file log carry on.

```text
2026-12-03T21:09:01.123Z INFO  capture.state  capture state changed  sessionId=ses_… deviceId=R5CR… platform=android state=running events=3 rawLines=40
```

* **Read it:** `nexus-mobile logs -n 100`, `nexus-mobile logs -f` (follow), `nexus-mobile logs --json`.
* **Level:** `NEXUS_MOBILE_LOG_LEVEL=debug|info|warn|error` (default `info`). **Console:** `NEXUS_MOBILE_LOG_CONSOLE=text|json|off`.
* **Codes:**
  * agent: `agent.starting`, `agent.listening`, `agent.start_failed`, `agent.stopping`, `agent.stopped`, `agent.shutdown_timeout`, `agent.uncaught_exception` (the first 5; the agent then shuts down), `agent.console_lost` (once: the console failed with `errorCode`, e.g. `EIO` or `EPIPE`), `agent.lock_stale`;
  * data dir and database: `data.permissions_fixed`, `db.backup_created`, `db.backups_pruned`, `db.migrated`, `db.compacted`;
  * recovery: `recovery.session_closed`, `recovery.collector_stopped`, `recovery.cleanup_pending`, `recovery.cleanup_done`, `recovery.cleanup_failed`, `recovery.debug_mode_on`;
  * captures: `capture.state`, `capture.stopped`, `capture.status_notify_failed`, `ios.app_launched`;
  * deletion and retention: `sessions.deleted`, `data.deleted_all`, `retention.run`, `retention.failed`, `settings.updated`;
  * saved events and runs: `saved.event_changed` (`saved`: true or false), `saved.run_changed` (`action`: `created`, `renamed`, `baseline_set`, `baseline_cleared`, `deleted`);
  * sequences: `sequence.changed` (`action`: `created`, `updated`, `deleted`; Milestone 17);
  * security: `security.request_refused` (at most 20 a minute), `security.inline_script_unexpected` (once per agent: the served `index.html` does not hold exactly one inline script, so the page gets no script hash and a saved dark or Windows 98 theme may flash).
* **What it never contains:**
  * the API token: it is scrubbed from every string;
  * a captured parameter value, a raw device log line or a request body: each code has a fixed list of fields, and any other field is dropped.

  Device ids appear only in capture lifecycle and recovery entries, as in the Change device drawer. Strings are capped at 500 characters.

**Delete all local data** can also empty the log files.

## Security model

The agent is a local tool for one user. It protects the captured data and the devices from other local users, from web pages open in your browser, and from other programs that might try to drive it.

| Control | How |
|---|---|
| Loopback only | Binds `127.0.0.1` only; no source path binds `0.0.0.0` or takes the host from the environment. |
| Host check (DNS rebinding) | `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>`; anything else is 403 `bad_host`. |
| Origin check (CSRF, cross-site WebSocket) | A request or WebSocket handshake with a foreign `Origin` is 403 `bad_origin`. Allowed: the agent's own origins and `NEXUS_MOBILE_ALLOWED_ORIGINS`. |
| Per-launch token | 32 random bytes, new at every start. It is in `agent-token` (0600) and in the served `index.html` (`Cache-Control: no-store`). It is never in a URL, cookie or `localStorage`. Every `/api` route except `/api/health` needs it (`Authorization: Bearer …`, or the `nexus-mobile.token.<t>` WebSocket subprotocol); otherwise 401. |
| No CORS | The agent sends no `Access-Control-*` headers, so other origins cannot read responses. |
| JSON bodies only | A request with a body must be exactly `application/json`, including chunked bodies. Form posts and `text/plain` are 415 `json_required`. |
| Body limits | 64 KiB by default, 4 MiB for rule sets, 64 MiB for session imports; larger is 413 `too_large`. |
| Headers | Every response: `nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY`, and a CSP (`default-src 'none'; frame-ancestors 'none'`). `/api` responses are `no-store`. |
| UI page CSP | `default-src 'self'; script-src 'self' 'sha256-…'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:<port> ws://localhost:<port>; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. The hash (Milestone 10) is the SHA-256 of the one inline script in the `index.html` being served (the theme script), computed on every request, so a rebuilt UI works without a restart. No `'unsafe-inline'`, no nonce: any other inline script is blocked. If the page holds no inline script or more than one, it is served with plain `script-src 'self'` and the agent logs `security.inline_script_unexpected` once. |
| File permissions | Data dir 0700; database, WAL, token, lock, logs and backups 0600. A data dir that is a symlink or owned by another user is refused (`data_dir_unsafe`). |
| Single instance | `agent.lock`: a second agent would replace the token and close the first one's live sessions. |
| Device commands | Fixed templates run as argument arrays with `execFile`/`spawn`, never a shell. Serials, UDIDs, devicectl ids, package names and bundle ids are validated first, and none may start with `-`. The only launch arguments are `-FIRDebugEnabled` / `-FIRDebugDisabled`. |
| Debug mode | Never turned on without an explicit request that acknowledges the production impact. |
| Captured values | Rendered as text, never HTML. They never reach the application log. |
| Network | No telemetry, update checks or other outbound connections. The UI font is bundled, not loaded from a CDN. |

Not covered: anything running as your own user can read your files, including the token and the database. Use FileVault for data at rest. Exported files contain raw device logs, so redact them before you share them.

## Upgrade and uninstall

### Upgrading from Milestone 7 or earlier

Milestone 9 reads only the `nexus-mobile` names. It does not find, move or read the Milestone 7 data directory `~/.ga4-mobile-debugger`, the `GA4MD_*` variables, the `local.ga4md.agent` login item, the old browser preferences, or files with the `ga4md.*` format ids. An install still on Milestone 7 (or older) therefore runs Milestone 8 once first; Milestone 8 moves the data directory to `~/.nexus-mobile` and replaces the login item.

1. Stop the old agent (`bin/ga4md stop` in the Milestone 7 checkout), then switch the checkout to the Milestone 8 merge commit, `fdbbcc3` (*Merge pull request #11 from pieceofmind2112/milestone-8-rename* on `main`):

   ```bash
   git fetch
   git checkout fdbbcc3
   pnpm install --frozen-lockfile
   bin/nexus-mobile start
   ```

2. Wait until the agent's output shows `data_dir.adopted` (`~/.ga4-mobile-debugger` is now `~/.nexus-mobile`), then stop it with Ctrl-C. If you want to keep your browser preferences (theme, package, panel widths), open the UI once before you stop it.
3. If you had the login item, run `bin/nexus-mobile login-item install` (it replaces `local.ga4md.agent` with `local.nexus-mobile.agent`), then `bin/nexus-mobile stop`.
4. Update to Milestone 9 and start it. Its first start backs up the database to `backups/` and migrates it (`db.migrated`); rule sets saved by Milestone 7 are rewritten to the `nexus-mobile.rules` id.

   ```bash
   git checkout main
   git pull
   pnpm install --frozen-lockfile
   bin/nexus-mobile start             # or bin/nexus-mobile login-item install, if you use the login item
   ```

If you start Milestone 9 on a Milestone 7 install without these steps, it creates a new, empty `~/.nexus-mobile` and leaves `~/.ga4-mobile-debugger` where it is, untouched. Your data is not lost, but Milestone 9 does not show it. To recover, stop the agent, move the new `~/.nexus-mobile` aside (it holds nothing from before), and follow the steps above: Milestone 8 moves the old directory only when `~/.nexus-mobile` does not exist.

**Files exported by Milestone 7 or older (`ga4md.session`, `ga4md.event`, `ga4md.rules`) cannot be imported by Milestone 9** (`not_a_session_export`, `not_a_rule_set`). Milestone 8 still imports them; export them again from Milestone 8 to get files with the new ids. Rename `GA4MD_*` in your shell profile and scripts to `NEXUS_MOBILE_*`, and replace a symlink such as `~/bin/ga4md` with one to `bin/nexus-mobile`.

### Upgrade

```bash
nexus-mobile stop
git pull
pnpm install --frozen-lockfile
nexus-mobile start        # rebuilds the UI for the new commit
```

**Milestone 13** changes no database schema. It writes rule sets as `nexus-mobile.rules` format version 2: rules files, the `qa` section of session exports, and the rules a saved run freezes. It reads version 1 everywhere (rules files, stored rule sets, runs saved in Milestone 12, older session exports), but **a Milestone 12 agent cannot read a version 2 rules file or a session export made by Milestone 13** (`unsupported_version`, or an invalid `qa` section). Since the schema does not change, no backup is made and a Milestone 12 agent still opens the database, but not everything Milestone 13 wrote: an app whose rules were saved with Milestone 13 gets `stored_rules_invalid` there until you delete its rules, and once a run is saved with Milestone 13, Milestone 12's saved runs list fails with `stored_run_invalid` until that run is removed (with Milestone 13). Remove those runs before going back.

If the database schema changed, the first start of the new version first copies the database to `backups/agent-v<old>-<time>.sqlite` (0600, `VACUUM INTO`, the last 3 kept), then migrates it, and logs `db.backup_created` and `db.migrated`. An older agent refuses a database from a newer one (`db_newer_than_agent`) and leaves it untouched. To go back after a failed upgrade: stop the agent, then copy the backup over `agent.sqlite` and remove `agent.sqlite-wal` / `-shm`.

### Uninstall

```bash
nexus-mobile uninstall          # prints exactly what it would remove and keep; removes nothing
nexus-mobile uninstall --yes
```

It stops the agent (captures stop, Android tags are restored), then removes:

* the login item, if installed (unloaded first);
* `apps/web/dist`;
* the `node_modules` folders.

It **keeps**:

* **the data directory.** `--delete-data` removes it too, after you type `delete all local data` (or pass `--confirm "delete all local data"`).
* **the checkout.** Remove it with `rm -rf <checkout>`.
* **the Homebrew tools.** Remove them with `brew uninstall --cask android-platform-tools` and `brew uninstall libimobiledevice`.

On the phones it changes nothing. If a capture was cut off and the agent cannot run anymore, restore the Android tags by hand: `adb shell setprop log.tag.FA '""'` and the same for `log.tag.FA-SVC`. Debug mode, if you turned it on, stays on until you turn it off (see *Firebase debug mode*).

### Troubleshooting

| Symptom | Fix |
|---|---|
| iOS: `ios.status: tools_missing` | `brew install libimobiledevice`, or set `NEXUS_MOBILE_IDEVICE_DIR`. Android keeps working without it. |
| iOS: iPhone `unauthorized` (not trusted) | Unlock it and tap **Trust** on "Trust This Computer?", then enter the passcode. `idevicepair -u <udid> validate` should print `SUCCESS`. |
| iOS: devicectl not available | Install Xcode 15+, or start the agent with `NEXUS_MOBILE_DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. Do not change `xcode-select`. Without devicectl, stream-only capture works, but events are marked *ambiguous* and the app cannot be relaunched. |
| iOS: capture runs but no events | Debug mode is off for this launch (the readiness panel says so, from I-ACS023008), or the app has not started since. Relaunch it with debug mode (this sends `debug_mode` events to the production property). |
| iOS: `developer_mode_disabled` (409) | Turn on Developer Mode (Settings › Privacy & Security), restart the iPhone and confirm. Only the relaunch needs it. |
| iOS: `app_not_installed` (404) | Check the bundle ID; devicectl lists TestFlight and App Store builds separately (`--include-all-apps`). |
| iOS: events marked *ambiguous* | The pid could not be tied to the app: devicectl unavailable, or the process exited before it was looked up. Check the Inspector's attribution note. |
| iOS: "gap" after unplugging | Expected: records logged while the iPhone was unplugged are not in the session. |
| `adb_missing` | Install platform-tools or set `NEXUS_MOBILE_ADB`. |
| device `unauthorized` | Unlock the phone and accept "Allow USB debugging?". |
| `pm` SecurityException | The agent always passes `--user 0` (devices with a work profile need it). |
| capture state `device_disconnected` | Reconnect the cable. The collector resumes where it stopped, without duplicates. |
| `failed` with `collector_failed` | logcat exited repeatedly; see `stderrTail` in `/api/capture/status`. Tags are restored anyway. |
| tags left VERBOSE (agent killed with SIGKILL) | Restored automatically on the next agent start when the device is connected, or run `adb shell setprop log.tag.FA '""'` and the same for `log.tag.FA-SVC`. |
| UI: banner *The agent restarted … with a new token* | Expected after a restart: the page fetched the new token and reconnected. If it lists closed sessions, see *Restart and recovery*. |
| UI: *Token refused* | The page could not get the new token from the agent (for example the UI is served by another process). Reload the page. |
| UI: *Agent offline* | Start it (`nexus-mobile start`, `pnpm dev` or `pnpm agent`). The page retries every 0.5–10 s. |
| UI: `bad_origin` (403) when running Vite on its own | Use `pnpm dev`, or start the agent with `NEXUS_MOBILE_ALLOWED_ORIGINS=http://127.0.0.1:5173`. |
| UI: blank page at :4173 saying *web UI is not built* | Run `pnpm build:web`, or use `pnpm dev` and open :5173. |
| UI: "N older events … not loaded" | The Live page reads the newest 1000 events when it connects and keeps at most 5,000. Follow the link to the Session Timeline, which reads every stored event. |
| Import: *already in the local history* | That session is stored already. Open it, or choose **Import as a copy**. |
| Import: ids already stored in another session (`id_conflict`) | Choose **Import as a copy**. |
| Import: *not a session export* | The file is an event export or another JSON file. Only `nexus-mobile.session` files import. |
| Import: `unsupported_version` | The file was made by a newer version of this tool. |
| Import: `invalid_export` / `inconsistent_export` | The file was edited or truncated. The message lists the first problems found. Nothing was stored. |
| Import: `too_large` (413) | The file is over 64 MiB. |
| Delete refused: `session_active` (also for **Delete selected**) | One of the sessions is capturing. Stop that capture first; nothing was deleted. |
| Delete: `not_found` with `missingSessionIds` | Another tab or a retention run deleted them already; nothing was deleted. Reload the list. |
| Delete all: `captures_running` (409) | Stop every capture first; nothing was deleted. |
| Retention: `retention_preview_changed` (409) | A capture started or ended, or sessions were added or deleted, after your preview. Nothing was deleted. Review the new preview and confirm again. |
| Retention: *Automatic runs need at least one limit* | Set an age, count or size limit, or turn *Run automatically* off. |
| Start: `already_running` | Another agent uses this data dir (`nexus-mobile status`). Stop it (`nexus-mobile stop`), or use another `NEXUS_MOBILE_DATA_DIR`. |
| Start: `port_in_use` | Another program listens on the port: `lsof -nP -iTCP:4173 -sTCP:LISTEN`. Stop it, or `NEXUS_MOBILE_PORT=<port> nexus-mobile start`. |
| Start: `invalid_port` | `NEXUS_MOBILE_PORT` must be a number from 1 to 65535, and not a port browsers refuse to open (the Fetch standard's blocked ports, such as 4190, 5060, 6000, 6665–6669, 10080): the UI could not reach the agent there. 4180 is fine. |
| Start: `data_dir_unsafe` | The data dir is a symlink, not a directory, or owned by another user. Point `NEXUS_MOBILE_DATA_DIR` at a real directory you own. |
| Start: `db_newer_than_agent` | The database was upgraded by a newer version. Update this checkout, or use another `NEXUS_MOBILE_DATA_DIR`. The file was not changed. |
| Start: `lock_failed` | The lock file could not be created. Check the data dir's owner and permissions (`nexus-mobile doctor`). |
| Shim: `node_too_old` / `node_missing` | Install Node 25+ (`brew install node`, or `nvm install 25`). `NEXUS_MOBILE_NODE=/path/to/node` picks a specific one. |
| API: `json_required` (415) | Send the body as `Content-Type: application/json`. |
| API: `too_large` (413) | Bodies are limited to 64 KiB (4 MiB for rule sets, 64 MiB for imports). |
| API: `bad_host` / `bad_origin` (403) | Use `http://127.0.0.1:<port>`. For another UI origin, set `NEXUS_MOBILE_ALLOWED_ORIGINS`. |
| Login item does not start the agent | `nexus-mobile login-item status`, then read `<data dir>/logs/launchd.log`. After moving the checkout or changing Node, reinstall it (`nexus-mobile login-item remove`, then `install`). |
| `nexus-mobile start --background` says the agent did not come up | It prints the end of `<data dir>/logs/console.log`, which has the start error and its fix. |
| CSV opens with values turned into formulas or numbers | Import the CSV as text in the spreadsheet; the file holds the exact logged text. |
| No startup events after Start capture | The phone was locked, so the relaunch was paused. Unlock it, stop, and start again. |
| Rules: *changed elsewhere* / save refused (409 `rules_changed`) | Someone saved the rules after you loaded them (another tab, or the API). Copy your edit, click **Reload saved rules**, and apply it again. |
| Rules: Save is disabled, red issue list | The JSON does not match the format. Each issue names its path (for example `events.2.parameters.0.ignoreCase: ignoreCase only applies to allowedValues`). |
| Rules: `app_mismatch` on save or import | The file's `appIdentifier` is another app. Edit it, or open that app's rules. |
| Rules: `not_a_rule_set` / `unsupported_version` on import | The file is not a `nexus-mobile.rules` file (or a session export with a `qa` section), or it was made by a newer version. |
| `stored_rules_invalid` (500) | The stored row no longer passes the schema (edited by hand, or written by a newer version). Delete the rules (`DELETE /api/rules/<app>`) and import a valid file. |
| Sequence: *saved elsewhere*, Save disabled (409 `sequence_changed`) | Another tab (or the API) saved the sequence after you loaded it. Copy your edit, click **Reload**, and apply it again. |
| Sequence: `name_taken` on create, import or rename | The app already has a sequence with that name. Rename it (in the file, for an import), or delete the other one. |
| `stored_sequence_invalid` (500) | A stored sequence no longer passes the schema (edited by hand, or written by a newer version). Delete it (`DELETE /api/sequences/<id>`) and import a valid file. |
| Sequence: every attempt fails on *unexpected* events | Strict mode flags every event between the steps that is not on the ignore list. Add the app's background events to the ignore list, or turn *Strict* off to check the order only. |
| Live *Sequence* tab differs from the Sequences test | Live checks only the events the page holds (at most 5,000, and the newest 1,000 at connect); the test reads every stored event of the capture. |
| A type rule always shows *not checkable* | Expected with verbose logging: log text carries no type. Use `textFormat` to check what the text looks like, or capture an upload-batch dump (it states types). |
| `items` structure always *not checkable* | Expected: Android verbose logging has not been seen to log nested items (spike doc §2.5). |
| A duplicate warning on events the app sends twice on purpose | It is a heuristic, not a failure. Lower `duplicates.windowMs`, or set `duplicates.enabled` to `false`. (`ignoreParameters` makes more events match, not fewer.) |
| Live and Timeline counts differ for the same session | Live checks only the events it has loaded (at most 5,000); the Timeline checks every stored event. |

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
* The duplicate check is a heuristic: it warns, it never fails, and it cannot tell an intentional repeat from an accidental one. On the Live page it sees only the loaded events: at most 5,000, so in a long capture it cannot match an event against one that has left the page. The Session Timeline and the export check every stored event.
* Rejected events (refused by the SDK, e.g. an invalid name) have no QA results; they are shown with the SDK's reason.
* Rule revisions restart at 1 after the rules are deleted and saved again.
* Packaging is macOS only and runs from the source checkout. It is not signed or notarized, and there is no auto-update.
* Run comparison matches events by name and occurrence. If a run logs one extra `screen_view` early on, every later `screen_view` pairs with the one after its counterpart, so the differences show up on those events rather than as one added event.
* Two captures of one Android phone share its log tags. The tag check notices another process emptying them within 10 s and sets them back, but events the app logged in that window are not received. A capture that found the tags on leaves them on; empty them by hand once every capture of the phone has stopped.
* **The QA report and the pass report are printed by the browser**, so their PDFs vary slightly between browsers: page breaks, fonts and whether *Page N of M* appears (it needs `@page` margin boxes). It was checked in Chrome. The suggested file name comes from the page title, which some browsers ignore.
* Retention's size limit counts stored capture data, not the database file. The file shrinks only after **Delete all local data**, which runs `VACUUM`.

## Fixtures

Captured device logs must be redacted before committing:

```bash
pnpm redact <raw.log> fixtures/<platform>/<name>.log   # rules: packages/event-engine/src/redact.ts
pnpm parse:android fixtures/android/<file>.log [package] [--json]
```
