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
- **Device checks** (the user's agent upgraded to schema 9 first: backup `agent-v8-2026-12-08T18-31-32-518Z.sqlite`, the 4 existing sessions kept):
  - **Galaxy S21, 2026-12-08** (`com.chickfila.play` 2026.6.1 (422), Android 15, verbose log tags, debug mode off). Both captures also **relaunched the app**: the Change device drawer's *Force-stop and relaunch* box is ticked by default on Android and was left on, so the second capture started the same way as the first. Capture A, Featured menu → carousel → playlist → watch player, 2 skip-forwards, pause: 29 events, 384 raw lines, 1 rejected, 3 diagnostics. Capture B, the same path plus taps that log no event: 26 events, 250 raw lines. Log tags restored after each stop. *Save run…* was disabled while capturing, with "Stop the capture to save it as a run". A saved as a run and made the baseline; 3 events bookmarked, marked on Live and Timeline rows and listed on *Saved events*. B compared with A: 17 differences (3 missing events, 6 added parameters, 6 changed values, 2 findings added: B's skip-forward taps 0.8 s apart are possible duplicates), 26 matched events, 30 volatile value changes skipped (36 changed values with *Include volatile parameters*). A's slower start logged 3 events B did not (an unnamed `screen_view`, 2 `user_engagement`); the extra `screen_view` shifted every later `screen_view` pairing by one, so it shows as parameter changes on `screen_view` #2–#4 and a missing #5 (see *Found in the Milestone 12 device checks*). The links opened the right event in each timeline. Rename, baseline switch and back, *Remove run* (the session stays): pass. Retention preview with *keep at most 1 session*: A's session *kept: saved*; nothing saved or run. The delete confirmation for A's session named the run and its 3 saved events; cancelled.
  - **iPhone 16 Pro, 2026-12-08** (`com.tactic.cfaplaypilot`, iOS 27.2.1, stream only, debug mode already on in the app; nothing changed on the iPhone). Capture A, Cowz World start → character select → plant: 3 events, 229 raw lines, on 2027.0.0 (423). Saved, made the app's baseline (the S21 app's baseline stayed), 3 events bookmarked: pass, as on the S21. **The app updated itself on the phone between captures:** a first B attempt (18 events, menu navigation) ended with `shutdown` and is the last session on 2027.0.0; the second B (14 events) ran on **2027.1.0 (425)**. B compared with A: 11 added events (the lead-in into the game, which A started after), 3 matched events with `build` 423 → 425 and the app's own `session_id` changed on each, 3 volatile value changes skipped (`ga_screen_id`). Rename, baseline switch and back, retention preview (A *kept: saved*), delete confirmation (named the run and 3 saved events; cancelled): pass. B's session was then deleted by mistake with *Delete selected* on the Sessions page (after its confirmation), which removed run B with it, as designed; *Remove run* was checked on the S21 only.
  - **Logs and console:** `agent.log` had only `capture.state`, `saved.event_changed`, `saved.run_changed` and `sessions.deleted` lines for these steps, with no captured value, event name or run name. No CSP violations. The only console errors were 404s when a capture starts (below).

## Done in Milestone 13: better run comparison

- **Sequence alignment** (the default): events are paired by a longest common subsequence of the two runs' event names, in device-time order; ties go to the pairing whose pairs share more non-volatile parameter values, then to the one closer in time since each run's first event. Above 4,000,000 event pairs (about 2,000 events per run) it pairs by name only (Myers' diff). Occurrence matching stays as an option and gives the Milestone 12 result. Measured at the cap: 78 ms with five event names, 221 ms with one name (every cell weighs parameters).
- **Per-app volatile parameters** in the app's QA rules, `comparison.volatileParameters`, rules format version 2 (version 1 still read). Not frozen with a run: every comparison uses the current list. **Treat as volatile…** on a changed value opens the Rules page with the parameter added, unsaved.
- **App versions:** a banner when the two sessions' versions differ, and changes from the baseline's version name or code to the run's marked *version*.
- **Aligned** view (both runs side by side) and links to both events on every matched row.
- No database migration, no new dependency, no protocol change. Brief: [docs/milestone-13-prompt.md](milestone-13-prompt.md).
- **Checked on real runs, 2026-12-08** (read-only exports from the user's agent, compared in a test agent on another port, deleted afterwards):
  - **Galaxy S21** (`com.chickfila.play` 2026.6.1 (422)): capture B (26 events, 12:50) against the baseline A (29 events). Occurrence matching reproduces Milestone 12 exactly: 17 differences (3 missing events, 6 added parameters, 6 changed values, 2 findings added), 26 matched, 30 volatile value changes skipped. Sequence alignment: 9 differences, 25 matched, 31 skipped. The extra unnamed `screen_view` (the baseline's #2) and the two `user_engagement` events are the missing events at the start, and the later `screen_view`s stay paired with no parameter change. Left: `time` changed on `cdn_files_parsed` and `watch_load` (load timings), the 2 duplicate findings on B's skip taps, and `watch_progress` as one missing and one added event, because in B it was logged after the two skip taps and in A before them. With `time` in the app's volatile list: 7 differences.
  - **iPhone 16 Pro** (`com.tactic.cfaplaypilot` 2027.0.0 (423)): the 13:21 menu-navigation capture (18 events) shares no event name with the cowz farming baseline (3 events), so nothing pairs in either mode (3 missing, 18 added). The 2027.1.0 (425) capture was deleted in Milestone 12, so the version banner was checked on a DERIVED copy of the baseline set to 2027.1.0 (425) with `build` 425: 3 changed values, all marked *version*.

## Found in the Milestone 12 device checks

- **Failed start leaves a phantom capture.** An iOS start that the agent refuses after its checks begin (here `app_not_installed`) was already listed in the capture status with a new session id. The agent drops it without publishing a new status, so the Live page keeps the phantom capture, reloads its events in a loop (404 each time, which aborts the resync before the fresh status is applied) and *Stop* answers 404. It ends only when another capture starts. **Fixed:** the agent publishes the status after a failed start (`dropFailedStart` in `capture-manager.ts`), and a resync whose session answers 404 shows the newest stored session (`apps/web/src/app/sync.ts`). Tests: `packages/capture-agent/test/m12-device-fixes.test.ts`, `apps/web/test/m12-device-fixes.test.ts`.
- **404s on every capture start** (Android and iOS): the capture status names the new session before its row is written, so the page's first reads of it fail and then succeed. **Fixed:** the page does not read a session while its capture is *starting* (`isStartingSession`), and reads it once the capture has started.
- **Change device drawer keeps the Android package** when the iPhone is chosen; the start then fails with `app_not_installed`. **Fixed:** each device gets back the app last started on it (`packageByDevice`, kept in the UI preferences, at most 20 devices).
- **Live hero card** shows the remembered device's model above another device's last session (seen at the start: "iPhone 16 Pro" over an S21 session).
- **Comparison:** matched rows link only to the run's event, not the baseline's partner. One extra early event shifts every later pairing of that name (10 rows from 1 event on the S21). App-specific per-run values (`session_id`, `time` load timings, here also `build`) show as changes on every run. *Done in Milestone 13.*
- **Nav counts** (*Saved runs*, *Saved events*) do not update in another open tab until it reloads.
- Text: "1 rejected events" in the delete confirmation.

## With the Nexus Studio integration

- **Client specs and Catalog:** separate client specs with their own rules (not the per-app QA rules), including "Add to client catalog".
- **Type identification:** identify each value's data type and check it against the known specs. This needs a design that keeps today's rule (unknown stays unknown, raw values are never coerced) for values the log does not type.
- **Storage:** catalogs and sequences live in the database, not in browser storage (saved events and runs already do, Milestone 12).
- **Theme default:** follow the Nexus Studio setting. Until then the default is the design's light theme, with a dark toggle.

## Found during Milestone 7

- **Info colour:** the light theme's info blue is `#3567ab`, not the planned `#3d6fb6`, which failed WCAG AA as text on its soft background. Revisit if the Nexus Studio palette defines its own info colour.

## Later, as needed

- Sequences (strict mode), the PDF report (it must apply the export redaction rules).
- Run comparison, after Milestone 13: a two-session Timeline (both runs with their Inspectors); pairing an event that moved past others (today one missing and one added event, as `watch_progress` on the S21); comparing two runs where neither is the baseline from the UI (the API allows it).
- Other vendors (Segment, Adobe Analytics): GA4 only for now. Parsers need real device logs from apps using those SDKs first.
