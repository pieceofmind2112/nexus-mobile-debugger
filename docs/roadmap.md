# Roadmap: deferred work

Decisions made while planning Milestone 7 (the redesign from the Nexus Studio design prototype) and Milestone 8 (the rename). Each deferred item says when it comes back.

## Done in Milestone 8: the `ga4md` identifiers are renamed

The command, environment variables, data directory, login item, health name, file formats, WebSocket subprotocols, meta tag, package names, browser storage keys and file names use `nexus-mobile` (`NEXUS_MOBILE_*`, `@nexus-mobile/*`).

## Done in Milestone 9: the compatibility shims are removed

The Milestone 8 shims that kept the old names working (each marked `legacy-ga4md`) are gone: `bin/ga4md`, the `GA4MD_*` variables, finding and adopting `~/.ga4-mobile-debugger`, the `local.ga4md.agent` login item, the old health name, subprotocols and meta tag, the `ga4md.*` file formats and the `ga4md.*` localStorage keys. Database migration 8 rewrites rule sets stored with the `ga4md.rules` id; it is the only place in the code that still names an old id. An install on Milestone 7 or older upgrades through Milestone 8 (README, *Upgrading from Milestone 7 or earlier*). The leftover-scan test in `packages/capture-agent/test/m9-old-names.test.ts` finds no other old name outside the docs.

Not changed, and staying: `docs/technical-spike.md`, the milestone prompts and `docs/clean-machine-test.md` (a Milestone 6 record) keep the old names as history.

## Done in Milestone 10

- **iOS resume:** tested on the iPhone 16 Pro on 2026-12-03 (`com.tactic.cfaplaypilot`, stream only, app in use during the pause), with a second `idevicesyslog` connection as ground truth. 8 s pause: 75 records (11 events) logged inside it, none stored. 75 s pause: 181 records (23 events) logged inside it, none stored. Every record logged after the resume was stored, matched by content within 1 ms. No time guard was added.
- **Live search** matches parameters, values, warnings and findings with the matcher the Session Timeline uses (`apps/web/src/features/live-events/search.ts`).
- **Theme flash:** a one-line inline script applies a saved dark theme before the first paint; the CSP allows it by its SHA-256.

## Done in Milestone 11

- **Live memory:** the Live page keeps at most 5,000 events (`MAX_LIVE_EVENTS`, `capStream` in `apps/web/src/features/live-events/stream.ts`). The oldest leave the page, never the selected event and not while the view is frozen; they stay stored and are counted in the not-loaded note. An `event.updated` for an event no longer loaded is ignored. Measured in Chrome at 5,000 events with events arriving: typing in the search under 26 ms per keystroke, so no debounce. Also fixed: during a resync in a burst of events, buffered events the REST read had already counted were counted twice in the page's total (a Milestone 10 bug).
- **Inspector table:** the Table view's columns follow the table's width (`apps/web/src/features/inspector/table-layout.ts`): Raw value keeps at least 16 characters from the Timeline's 320 px Inspector up; it was down to 2 characters at 1440 px.
- **Timeline height:** a one-line session summary with a remembered **Details** toggle, the diagnostics in a box about three lines high with the count always in its heading, and a timeline box that fills the window: 8 or more rows without scrolling the page at 1280×720, 1366×768 and 1440×900, with 3 or 10 diagnostics (it was 0 to 6).
- **Device checks:**
  - **Galaxy S21, 2026-12-03** (`com.chickfila.play`, verbose log tags only, no relaunch, debug mode off): three captures were started, paused, resumed and stopped. Each time the `FA` and `FA-SVC` tags were `VERBOSE` while capturing and empty again after the stop (checked with `getprop`), and `debug.firebase.analytics.app` stayed empty. No events were captured: the app's process (the same pid in every run, also after it was swiped from recents) logged no analytics, and the phone's own log buffer showed only one `FA` line in the same window. The UI changes were therefore checked on this phone's Milestone 10 session (pause band, summary, diagnostics).
  - **iPhone 16 Pro, 2026-12-08** (`com.tactic.cfaplaypilot`, stream only, nothing changed on the iPhone): one capture, started and stopped; 3 events, 225 raw lines; the log showed debug mode on, as it has been since Milestone 5. With these events the Inspector table had four columns on the event page (Raw value about 26 characters wide) and three in the Timeline's default split (about 25 characters) at 1280×720, 1366×768 and 1440×900. The Timeline did not scroll the page at any of the three sizes, and its list had room for 8, 11 and 16 rows.

## Done in Milestone 12: saved events and saved runs

- **Saved events** (bookmarks) and **saved runs** with a **regression baseline** per app and a **comparison** (events by name and occurrence, parameters by name, frozen QA findings; volatile parameters skipped unless included). Stored in the agent database (migration 9, tables `saved_events` and `saved_runs`), not in browser storage. Retention keeps saved sessions; a manual delete names what saved items go with it. Brief: [docs/milestone-12-prompt.md](milestone-12-prompt.md).
- **Device checks:** still to do on the Galaxy S21 and the iPhone 16 Pro (save, baseline and compare on real captures).

## With the Nexus Studio integration

- **Client specs and Catalog:** separate client specs with their own rules (not the per-app QA rules), including "Add to client catalog".
- **Type identification:** identify each value's data type and check it against the known specs. This needs a design that keeps today's rule (unknown stays unknown, raw values are never coerced) for values the log does not type.
- **Storage:** catalogs and sequences live in the database, not in browser storage (saved events and runs already do, Milestone 12).
- **Theme default:** follow the Nexus Studio setting. Until then the default is the design's light theme, with a dark toggle.

## Found during Milestone 7

- **Info colour:** the light theme's info blue is `#3567ab`, not the planned `#3d6fb6`, which failed WCAG AA as text on its soft background. Revisit if the Nexus Studio palette defines its own info colour.

## Later, as needed

- Sequences (strict mode), the PDF report (it must apply the export redaction rules).
- Run comparison: an option to align events by sequence (so one extra event early on does not shift every later pairing), and comparing a run with a baseline of another app version side by side in the Timeline.
- Other vendors (Segment, Adobe Analytics): GA4 only for now. Parsers need real device logs from apps using those SDKs first.
