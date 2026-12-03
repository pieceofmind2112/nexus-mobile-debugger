# Milestone 7: the Nexus Mobile redesign, and Pause capture

You are continuing work on **Nexus Mobile** (formerly GA4 Mobile Debugger), a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–6 are merged. Read `README.md`, `docs/technical-spike.md` and `docs/roadmap.md` first.

Milestone 7 has two parts:

1. **Redesign the web UI** to the layout and visual design of the prototype at `/Users/markgorney/Downloads/Further-Mobile-Debugger.html`. Only existing features are redesigned; nothing new is added except part 2.
2. **Pause capture:** pause a running capture and resume it later in the same session.

Start a new branch, `milestone-7-redesign`, from `main` once `rename-nexus-mobile` is merged. Until then, start it from `rename-nexus-mobile`. If `docs/milestone-7-design-gaps.md` has been merged (from the `m7-design-gaps` work), read it: it lists the gaps between the prototype and the code with file references.

## The design reference

- The prototype is a self-contained 666 KB HTML file; about half of it is base64 (an embedded Inter font).
  - Work on a copy in your scratchpad.
  - To read it, strip the base64.
  - To look at it, serve the copy on 127.0.0.1 with `python3 -m http.server --bind 127.0.0.1` through a `.claude/launch.json` entry. The Browser pane cannot open it from `file://`.
  - Do not commit the prototype or the launch config.
- Treat it as a **visual and layout spec**, not as code to paste.
  - Rebuild it in our React 19 + Tailwind 4 stack.
  - Its demo data (Atlas Market, Segment, Adobe, the "Nexus demo catalog") is not real and must not appear in the app.
- It has five tabs. Only **Live debugger** is in scope. Saved events, Saved runs, Sequences, Catalog, *Download report* and *Save run* are deferred (see `docs/roadmap.md`).
  - Do not show them as disabled placeholders: leave them out.
  - Look at them only to learn the design language: cards, tables, empty states, dialogs.

## Decisions already made (do not reopen them)

- **Name:** **Nexus Mobile** everywhere the user sees a name. No "Further" or "Nexus Studio" branding, no "Demo workspace" badge, no avatar.
- **Vendors:** GA4 only. The event source badge shows GA4 for every event. No other vendors, and no parsers for them.
- **Validation:** the existing per-app QA rules stay exactly as they are.
  - The prototype's "Nexus validation" box shows our **QA rule findings** instead. Label it "QA rules · N findings".
  - Client specs, the catalog and data-type identification wait for the Nexus Studio integration.
  - **Never infer a value's type.** Show an inline per-field marker (like the prototype's "Expected number, got string") only when an existing QA finding names that parameter, and use that finding's own message.
- **Theme:** the prototype's light and dark themes.
  - **Default: light.** A toggle in the masthead switches between them; the choice is remembered (a UI preference in `localStorage`, like the existing UI preferences).
  - Later the default will follow Nexus Studio's setting. Not now.
  - The prototype's accent palette replaces spec §12's "neutral only, colour reserved for status" rule. Update the comment in `apps/web/src/styles/index.css` and any docs that cite §12.
  - Status colours keep their meaning: error, warning, ok and disconnected never borrow the accent colour, and the accent never means a status.
- **Old identifiers:** `ga4md`, `GA4MD_*`, `~/.ga4-mobile-debugger`, the `ga4md.*` export formats, the `ga4md.v1` subprotocol, `@ga4md/*`, the health name and `local.ga4md.agent` all stay as they are. Their rename is planned for a later milestone in `docs/roadmap.md`.
- **Pause:** the capture stays in the same session; it is paused until the user resumes it. Details below.

## Information architecture

The prototype has no place for some existing screens. Use this layout:

- **Masthead:**
  - left: the "Nexus Mobile" wordmark;
  - centre, nav tabs: **Live debugger**, **Sessions**, **Rules**, **Settings**;
  - right: the theme toggle, then a compact **agent connection pill**. The pill shows the existing `Connection` states from `apps/web/src/app/state.ts` (live, syncing, waiting with retry, auth failed, protocol mismatch). It replaces the workspace badge.
- **Intro row** on every page:
  - crumb "NEXUS MOBILE / <page>", an H1 and a one-line description in the prototype's style;
  - on Live, the actions are **Export session** (the existing `ExportDialog`) and the capture controls:
    - not capturing: **Start capture**, the primary button;
    - capturing: **Pause capture**, primary, plus **Stop**;
    - paused: **Resume capture**, primary, plus **Stop**.
- **Devices** is no longer a page. The **session hero card** on Live shows the selected device. A **Change device** control opens a drawer holding:
  - everything that is on the Device Manager page today: the device list, readiness checks with their fix text, the package field, Android *relaunch* and the iOS capture mode;
  - the **debug-mode panel** (`DebugModePanel.tsx`).

  The `devices` route must keep working: it opens Live with the drawer open.
- **Sessions:** the session history (`SessionHistory.tsx`), the Session Timeline and the standalone Event page, in the new design language. The Session Timeline shows pause gaps.
- **Rules** and **Settings** (data, retention, deletion, paths) keep their behaviour and get the new visual design.
- The **restart banner**, token refresh, `agent.error` messages and parser warnings keep their behaviour. They become styled banners or toasts in the new design. None may be dropped.

## The Live debugger

### Session hero card (dark in both themes, as in the prototype)

- **Pill:** Live capture, Paused, Starting, Device disconnected, Restarting, Stopping or Ended, taken from the session status.
- **Details:** the device model, OS version, app package and app `versionName`. All of these are already in the event and device schemas (`packages/event-engine/src/schemas.ts`). Show only what the agent actually knows; when a field is missing, show nothing or an em dash, never a placeholder value.
- **Metrics:**
  - **Events:** the session total.
  - **Need attention:** the number of events with at least one QA finding.
  - **Duration:** the capture's running time, **excluding paused time**. Its tooltip shows the paused time separately.
- **Event activity:** a per-second bar chart of the last 60 s, built from the stream's events by **host receive time**.
  - Draw it with plain SVG; no chart library.
  - Mark paused seconds as a band, not as zero-height bars.
  - Its bucketing is a pure function, with tests.
- **Phone illustration:** reuse the prototype's drawing if it is SVG or CSS. Otherwise draw a simple SVG. No raster assets from the internet.
- **When nothing is capturing:** the same card with the device and package, the readiness state and a **Start capture** button. If no device is connected, say so and open the device drawer.

### Workbench: three columns at ≥ 1440 px

**1. Event stream**
- Keep `VirtualList` and its performance; event bursts must not regress.
- Columns: Time, Event name with an event-type icon, Source badge (GA4), status icon (error, warning or none, from QA findings).
- The search box ("Search events or parameters"): **⌘K / Ctrl-K** focuses it.
- **Filters:** a menu holding the filters that exist today in `features/live-events/filters.ts`. Add no new filter semantics except a status filter for events with findings / without findings.
- **Sort:** Newest first, the current behaviour.
- **Footer:** the count, plus "Listening", "Paused" or "Disconnected".

**2. Event inspector**
- **Header:** the event name, source badge, the event's worst finding status, its time, and a link to the full Event page.
- **Payload tab:**
  - the existing **raw ⇄ normalized side-by-side** view stays (rule from M2–M5);
  - add a **JSON / Table** toggle for the normalized side, in the prototype's code-view style: line numbers, an `event.json` title bar, dashed rows for parameters a QA finding reports as missing, inline markers for findings on a specific parameter;
  - **Copy JSON** copies exactly what Copy does today;
  - captured values render as **text, never HTML**; unknown types stay unknown; raw values are never coerced.
- **Metadata tab:** session, device, timing (device clock, host clock and offset as they exist now), attribution, source, parser diagnostics for the event.
- **QA box:** "QA rules · N findings" listing each finding's rule, severity and message. If there are none, "No QA findings" and a link to the app's rules.

**3. Needs attention**
- The session's events that have QA findings, newest first, each with its findings' parameter paths and messages, as in the prototype.
- Clicking one selects it in the stream and the inspector.
- Errors sort before warnings at the same time.

### Responsive behaviour

- **1024–1439 px:** two columns, stream and inspector. Needs attention becomes a toggleable panel with a count badge.
- **Below 1024 px:** one column, with tabs for Stream / Inspector / Needs attention.
- The minimum supported width is 900 px.

## Design system

- **Tokens:** semantic CSS variables in `apps/web/src/styles/index.css` for surfaces, borders, text levels, accent, status colours and code-view colours. Map them through Tailwind 4 `@theme`.
  - Set the theme on `<html data-theme="light|dark">`.
  - Replace the hard-coded `neutral-*` classes across `apps/web/src` with the tokens. List the files you changed in the PR description.
- **Theme on load:** without an inline script (the CSP is `script-src 'self'`). Read the preference in `main.tsx` before the first render. The CSS default is light, so the default theme never flashes. Document how much a dark-theme user may flash, if any.
- **Fonts:** **Inter**, from the prototype's embedded `@font-face` (a single variable woff2, weights 100–900).
  - Extract it to a file under `apps/web/src/assets/fonts/` and load it with `@font-face` from the bundle. The CSP has no `font-src`, so `data:` fonts fall back to `default-src 'self'` and would be blocked.
  - Add Inter's licence (SIL OFL 1.1) next to it, and say in the README where it came from.
  - Before committing, report the file size and check it is the genuine Inter.
  - The monospace font stays the system stack: the prototype uses `ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace`.
- **Icons:** inline SVG React components, drawn from the prototype's icons or written by hand. **No icon library** unless I approve it first.
- **CSP:** no CSP changes. If the redesign seems to need one, stop and ask. React `style` props are fine; inline `<style>` and `style="..."` in HTML are not.
- **Accessibility:**
  - WCAG AA contrast for text in **both** themes. Check the code view and the badges explicitly.
  - Visible focus.
  - Every icon-only button has an accessible name.
  - The theme toggle and pills are not colour-only.

## Pause capture

Behaviour:

- **Pause:**
  - A running capture can be paused.
  - The session stays open with the same session id. Its status becomes a new **`paused`** status.
  - `paused` counts as an active session in `ACTIVE_SESSION_STATUSES`: one capture per device still holds, and starting another capture on that device is refused with a clear error.
  - While paused, the device's collector is stopped: the `adb logcat` process on Android, the os_log stream on iOS. **No events from the paused window are stored, shown or exported.**
  - The Android log tags and debug mode stay as they are while paused. They are restored on **Stop**, as today.
- **Resume:**
  - Restarts the collector in the same session and captures only from the resume time on.
  - On Android, verify on the S21 how to keep logcat from replaying the buffer: `logcat -T <device time>`, or dropping lines older than the resume time.
  - On iOS, verify the same on the iPhone.
  - The parser's incremental state is reset at a pause. An event cut in half by the pause is dropped, with a `parser.warning` that says so. Never stitch the halves together.
  - Reuse what you can from the existing `device_disconnected` → reconnect path in `capture-manager.ts`, which already stops and restarts a collector within one session.
- **Pause intervals:** record each one (start and end, host clock) in the database with a new migration: **migration 7**, following the existing migration pattern and backups.
- **Edge cases:**
  - **Stop while paused** ends the session normally and restores the tags.
  - **Device disconnected while paused** leaves the session paused. On reconnect it stays paused until the user resumes.
  - **Agent crash or kill while paused:** recovery closes the session the way it closes any active session, and the restart banner reports it. If the collector is still running, it is stopped (`stopOrphanCollectors`).
  - **Retention and deletion** treat a paused session as active: they must never delete it.
- **API:** `POST /api/devices/:id/capture/pause` and `POST /api/devices/:id/capture/resume`, modelled on the existing start/stop routes. Use the same token check, Zod schemas in `packages/event-engine/src/protocol.ts` and error codes such as `not_capturing`, `not_paused` and `already_paused`.
  - `capture.status` carries the paused state and the pause intervals.
  - This is a backwards-compatible protocol addition. Bump the protocol minor version only if the existing versioning rules require it.
- **Export:** session exports include the pause intervals as an optional field. Importing a file without the field still works. CSV is unchanged unless a column is clearly needed. Ask first.
- **UI:**
  - the Paused pill;
  - the stream footer says "Paused";
  - the activity chart shows the paused band;
  - Duration excludes paused time;
  - the Session Timeline shows each gap as a labelled band.

## Ground rules (unchanged from M6, and they still apply)

- **Ask me before:**
  - installing any dependency (npm or Homebrew);
  - enabling Firebase debug mode on any device or app;
  - launching any app with devicectl;
  - installing anything outside the repo (LaunchAgents, files in `~/Library`, `~/bin` or `/usr/local`);
  - committing. **Commit only when I say so.**
- **Debug mode** sends `debug_mode` events to the **production** GA4 property, on both platforms. Never enable it on the App Store build (`com.cfahome.play`), on `com.chickfila.play`, or on any other app without asking me first.
- **System settings:** never run `xcode-select -s` or `sudo`, and never change system or security settings. Use `DEVELOPER_DIR`.
- **Data dir:** never delete or migrate my real data dir (`~/.ga4-mobile-debugger`). All migration, pause, recovery and deletion tests use `GA4MD_DATA_DIR` in scratch space.
- **Device data:**
  - Use only real device output; don't invent log formats.
  - Keep full raw device logs out of the repo. Committed fixtures must go through `pnpm redact`.
  - Exported sessions contain raw logs: never commit one unredacted.
  - Application logs must not contain captured values.
- **GA4 acceptance:** do not claim that local logging, debug mode or a passing rule proves that the GA4 backend accepted an event.
- **Network:** no cloud services, Docker or message brokers. Loopback only; never bind `0.0.0.0`. No telemetry, update checks or web fonts from a CDN.
- **UI rules from M2–M5:** captured values render as text, never HTML; unknown types stay unknown; never coerce a raw value; show raw and normalized side by side.
- **Phone state:** keep the phone **unlocked** and trusted when capture starts. If it is locked or asks *Trust This Computer?*, ask me to handle it.
- **No regressions:** Android and iOS capture, the QA rules, export/import, retention, recovery and the `bin/ga4md` launcher must not regress. The existing 464 tests keep passing; change a test only when the behaviour it checks was deliberately redesigned, and say which ones in the PR.

## Tests and verification

- **Unit tests** for:
  - the theme preference: default, persistence, a bad stored value;
  - activity-chart bucketing, including paused seconds;
  - the Needs attention list and its ordering;
  - the duration calculation that excludes pauses;
  - the `devices` route opening the drawer;
  - pause/resume in the capture manager, with a fake collector: state changes, no events stored while paused, the half-event warning, stop while paused, disconnect while paused;
  - migration 7 and recovery of a paused session;
  - the export round trip with and without pause intervals.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web` all pass. Report the size of the web bundle and the font compared with M6.
- **Browser pane:**
  - screenshots of Live, Sessions, Rules and Settings in **both themes** at 1440 px and 1280 px, and of Live at 960 px;
  - compare Live side by side with the prototype and list any deliberate differences;
  - confirm there are no CSP errors in the console.
- **Galaxy S21:** capture `com.chickfila.play` with **verbose logging only, no debug mode**. Pause for at least 30 s while using the app, resume, and stop. Confirm:
  - no stored event has a host time inside the pause;
  - the Timeline shows the gap;
  - the log tags were restored.
- **iPhone 16 Pro:** a **stream-only** capture of `com.tactic.cfaplaypilot`, with the same pause, resume and stop checks.
- **Kill test:** `kill -9` the agent while a capture is paused, with a scratch `GA4MD_DATA_DIR`. Confirm recovery, the banner and that no orphaned collector is left.

## Deliverables

1. The redesigned UI and Pause capture on `milestone-7-redesign`, **uncommitted** until I say so.
2. README updates:
   - a status line for M7;
   - screenshots are optional;
   - the theme toggle;
   - pause/resume in the capture section and the API section;
   - the Inter licence note;
   - the §12 colour rule change.
3. `docs/roadmap.md` updated if anything else is deferred along the way.
4. A short report:
   - what was verified on which device;
   - any differences from the prototype, and why;
   - files touched by the token migration;
   - bundle size changes;
   - anything still open.

Before you start writing code, send me a short plan:
- the order of work;
- the token list;
- the pause state machine and migration 7's tables;
- anything in the prototype you can't map onto existing data.

Then wait for my approval.
