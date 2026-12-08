# Milestone 11: polish found in Milestone 10 (Live memory cap, Inspector table, Timeline height)

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–10 are merged. Read `README.md`, `docs/roadmap.md` and `docs/milestone-10-prompt.md` first.

Milestone 11 fixes three things found while building and testing Milestone 10:

1. **Live memory:** the Live stream never drops an event it received, so a long capture keeps growing in the page. Cap it.
2. **Inspector table:** at some widths the Table view's *Raw value* column is about one character wide, so values print one letter per line.
3. **Timeline height:** at a short window height the Session Timeline's header, toolbar and diagnostics leave little room for the list.

**Before anything else:** check that `main` contains the Milestone 10 work (`git merge-base --is-ancestor d03b554 origin/main`, the M10 commit from PR #13). If it does not, stop and tell me. Then start a new branch, `milestone-11-polish`, from `main`, and save this brief as `docs/milestone-11-prompt.md` on it.

## Decisions already made (do not reopen them)

- **Scope:** only the three items above.
  - The **info colour** stays deferred until the Nexus Studio palette exists. Do not change it.
  - Nothing that waits for the Nexus Studio integration:
    - no client specs or catalog;
    - no type identification;
    - no database storage for saved runs, events or sequences;
    - no change to the theme default (light stays the default).
  - Nothing from *Later, as needed*: no PDF report, no sequences.
- **No new dependencies.** No protocol version bump. No schema change. No agent change is expected. If one turns out to be needed, say why in the plan.
- **UI rules from M2–M10 still hold:**
  - captured values render as text, never HTML;
  - unknown types stay unknown;
  - never coerce a raw value;
  - show raw and normalized side by side;
  - search and filters change only what is shown.
- **Nothing is deleted.** The cap drops events from the page's memory only. Every event stays stored in the agent and is in the Session Timeline and the exports.

## 1. Live memory: cap the events the page keeps

**Today:** `features/live-events/stream.ts` adds every `event.created` / `event.updated` to `byId` and `order` and never removes one.
- A REST read (`applySnapshot`) loads at most the newest 1,000 events. `notLoaded` counts the stored events older than that.
- Live arrivals are added on top of that with no limit.
- `LiveDebugger.tsx` recomputes QA (`findingsFor`) over every loaded event on each change.

So a capture of a few hours makes every arrival slower and the page larger.

- **The cap:** the stream keeps at most **5,000** events (`MAX_LIVE_EVENTS`).
  - M10 measured the shared search at under 4 ms per keystroke over 5,000 events, and the list is virtualized.
  - Above the cap it drops the **oldest** events, in the stream's own order (`compareNewestFirst`).
  - Each dropped event adds 1 to `notLoaded`, so the hero card's total and the "N older events are stored but not loaded here" note stay right and keep linking to the timeline.
- **Never dropped:**
  - the selected event (`selectedEventId`), while it is selected;
  - while the view is frozen (**Freeze view**), the events in the frozen list. Trim once the view is live again.
- **`hidden` ("Clear visible"):** drop trimmed ids from it too, so it cannot grow without limit.
- **QA:** findings keep being computed over the loaded events only, as the existing note says. Duplicates among dropped events are found in the timeline.
- **Updates to a dropped event:** an `event.updated` for an event no longer loaded (a typed upgrade) must not bring it back and push a newer event out. Ignore it, and say so in a comment.
- **Performance:**
  - measure the time to apply one `event.created` batch with 1,000 and 5,000 events loaded, before and after;
  - measure typing latency in the search box at the cap, the same way M10 did: one input event per character, timed to React commit plus layout.
  - Report the numbers. No debounce or index unless typing is over 50 ms per keystroke.

## 2. Inspector table: a readable Raw value column

**Today:** in `features/inspector/Inspector.tsx` the Payload tab shows *Raw log lines* and the normalized view side by side (`@[34rem]:grid-cols-2`). `ParamTable` is `table-fixed` with columns of 30%, auto, 76 px and 28%.

At 1440 px with the Needs attention column open, the Inspector is just over 34rem. Each half is then so narrow that *Raw value* gets a few pixels and values wrap one character per line. M10 saw this with `menu_featured` and `focus lost`.

- **Fix it so that:**
  - at every supported width (900 px and up, including 1024, 1280, 1440 and 1920), in every Live layout (narrow tabs, medium with and without Needs attention, wide) and in the Session Timeline's split view at its minimum and default side widths, the *Raw value* column is **at least 16 characters wide**;
  - a value wraps at character boundaries only when it is longer than the column, and is never cut or hidden;
  - raw and normalized stay on screen together: stacked, or side by side;
  - the copy button, the "in log ✓" badge, *typed:* lines and QA findings still show;
  - the JSON view, the Tree view and the M10 search marks (`data-search-match`) are unchanged.
- **The choice is yours.** Possible approaches: stack raw and normalized at a wider container breakpoint, give the table a minimum width that scrolls inside its box, or change the column widths. Say which in the plan and why.
- **Tests:** a unit test for any width or breakpoint logic you add. Plus browser screenshots at 1024, 1280, 1440 (with and without Needs attention) and 1920, before and after, in the PR.

## 3. Session Timeline: room for the list at short heights

**Today:** in `features/sessions/SessionTimeline.tsx` the timeline box is `h-[clamp(520px,calc(100vh-140px),1100px)]`. Inside it, the list (`ol`, `flex-1`) shares the height with:
- the *Session diagnostics (no raw line)* list, which has no height limit;
- the toolbar (search, toggles, QA filter, export);
- the QA line.

The session summary card sits above the box. At 1280 × 720 or 1366 × 768, and with several session diagnostics, only a few rows of the list are visible. README *Limitations* says "make the window taller".

- **Fix it so that:**
  - at 1280 × 720, 1366 × 768 and 1440 × 900 the list shows **at least 8 event rows** without scrolling the page, with 3 session diagnostics and with 10;
  - session diagnostics stay reachable: a box with its own scroll, or a collapsed summary that opens, with the count always visible. Agent warnings must not be hidden without a visible count;
  - the pause bands, keyboard navigation (↑/↓, `/`), the URL-selected event scrolled into view, and the split view with the Inspector all still work;
  - nothing changes at tall heights beyond the diagnostics limit.
- **Tests:** a unit test for any logic you add, such as the diagnostics summary text. Plus browser screenshots at the three sizes, before and after, in the PR.

## Docs

- **README:**
  - *Using it* (Event stream): the 5,000-event cap, what is dropped and what never is;
  - *Event Inspector*: anything about the table layout that changed;
  - *Sessions and the Session Timeline*: the diagnostics box;
  - *Limitations*: remove the short-height line, and say what the cap means for the duplicate heuristic on the Live page;
  - add the M11 status line.
- **`docs/roadmap.md`:** add a short *Done in Milestone 11* note. Keep *Info colour* where it is.
- **Historical docs stay unchanged:** `docs/technical-spike.md`, `docs/clean-machine-test.md` and the milestone prompts.

## Ground rules (unchanged, and they still apply)

- **Ask me before:**
  - installing any dependency (npm or Homebrew); `pnpm install --frozen-lockfile --offline` from the existing lockfile is fine;
  - enabling Firebase debug mode on any device or app;
  - launching any app with devicectl;
  - installing anything outside the repo (LaunchAgents, files in `~/Library`, `~/bin` or `/usr/local`);
  - committing. **Commit only when I say so.**
- **Debug mode** sends `debug_mode` events to the **production** GA4 property, on both platforms. Never enable it on the App Store build (`com.cfahome.play`), on `com.chickfila.play`, or on any other app without asking me first. It is currently on in `com.tactic.cfaplaypilot` from M5; leave it as it is.
- **System settings:** never run `xcode-select -s` or `sudo`, and never change system or security settings. Use `DEVELOPER_DIR`.
- **Data dir:** my real data lives in `~/.nexus-mobile` (schema v8).
  - Never delete, move, rename or migrate it, and never start an agent on it.
  - My own agent may be running on port 4173: leave it alone, and run test agents on another port (e.g. `NEXUS_MOBILE_PORT=4180`).
  - All device and browser tests use an explicit `NEXUS_MOBILE_DATA_DIR` in scratch space.
- **Login item:** tests use the existing fake launchctl and a fake home. Do not install or remove a real LaunchAgent, and do not touch `~/Library`, without asking me first.
- **Device data:**
  - use only real device output; don't invent log formats;
  - keep full raw device logs out of the repo; committed fixtures must go through `pnpm redact`;
  - exported sessions contain raw logs: never commit one unredacted;
  - application logs must not contain captured values.
- **Synthetic data:** synthetic events for the cap and layout tests are fine. They must be built from the redacted fixtures with new ids, be labelled *SYNTHETIC* where they are defined, live in tests or scratch space only, and never be presented as device output.
- **GA4 acceptance:** do not claim that local logging, debug mode or a passing rule proves that the GA4 backend accepted an event.
- **Network:** no cloud services, Docker or message brokers. Loopback only; never bind `0.0.0.0`. No telemetry, update checks or web fonts from a CDN.
- **Phone state:** keep the phone **unlocked** and trusted when capture starts. If it is locked or asks *Trust This Computer?*, ask me to handle it.
- **Capture API calls:** POST bodies for pause, resume and stop are `{}` (the UI's form); an empty JSON body is a `bad_request`. If a capture is left running by mistake, stop it at once and confirm the Android log tags are restored.
- **No regressions:**
  - Android and iOS capture, pause and resume, QA rules, Live and Timeline search, the theme script and the CSP hash, export and import, retention, recovery, the launcher and the login item must not regress;
  - the existing **592 tests** keep passing. List every changed test in the PR with the reason.

## Tests and verification

- **Unit tests:**
  - **the cap:**
    - trimming at 5,000, oldest first;
    - `notLoaded` goes up by the number dropped;
    - the selected event is kept;
    - a frozen view is not trimmed until it is live again;
    - `hidden` is pruned;
    - an `event.updated` for a dropped event is ignored;
    - a REST snapshot after reconnecting still works with the cap;
  - any width, breakpoint or diagnostics-summary logic from items 2 and 3.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web` pass. Report the web bundle size against M10: the main JS chunk is 279,320 bytes.
- **Browser** (built UI served by an agent on a scratch data dir, `nexus-mobile start --background` with an explicit `NEXUS_MOBILE_DATA_DIR` and port):
  - **the cap:** push the Live stream past 5,000 events. The built UI has no hook for this, so either replay the redacted Galaxy fixture through the real capture pipeline with the test helpers' fake adb, or use the Vite dev server's dev-only `window.__nexusMobile` hook to apply `event.created` messages. Say which in the plan.
    - Confirm the count stays at 5,000, the "older events" note and the hero total are right, the selected event survives, and search still works;
    - report the timings above;
  - **the Inspector table and the Timeline:** screenshots before and after at the sizes above, with a session imported from a redacted fixture;
  - no console errors and no CSP violations.
- **Galaxy S21:** a short capture of `com.chickfila.play` with **verbose logging only, no debug mode, no relaunch** (I open the app), on a scratch data dir, with me using the app: start, pause, resume, stop.
  - Check the Live stream, the Inspector table and the Timeline on the real session;
  - confirm the log tags are restored.
- **iPhone 16 Pro:** a short stream-only capture of `com.tactic.cfaplaypilot` (no relaunch, no change to debug mode), on a scratch data dir: start, stop. Check the Inspector table and the Timeline on the real session.

## Deliverables

1. The work on `milestone-11-polish`, **uncommitted** until I say so.
2. README and `docs/roadmap.md` updates as above.
3. A short report:
   - the cap: the value, what is dropped and what never is, and the timings before and after;
   - the Inspector table: the approach and the widths checked;
   - the Timeline: the approach and the sizes checked;
   - which tests changed and why;
   - the bundle size;
   - the device checks;
   - anything still open.

Before you start writing code, send me a short plan:
- the order of work;
- how the cap trims, and how it handles selection, a frozen view, `hidden`, `notLoaded` and late `event.updated` messages;
- the approach for the Inspector table and for the Timeline height, with the widths and heights you will check;
- how you will push the browser past 5,000 events;
- how you will test without touching my real data.

Then wait for my approval.
