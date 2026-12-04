# Milestone 10: Milestone 7 follow-ups (iOS pause, Live search, theme flash)

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–9 are merged. Read `README.md`, `docs/roadmap.md` (*Found during Milestone 7*) and `docs/milestone-7-prompt.md` first.

Milestone 10 closes three of the four items under *Found during Milestone 7* in `docs/roadmap.md`:

1. **iOS pause:** prove on the iPhone that nothing logged inside a pause is stored after a resume. Add a time guard only if something is.
2. **Live search:** search parameters, values and findings on the Live page, as the Session Timeline does.
3. **Theme flash:** apply the saved theme before the first paint, using an inline script allowed by a CSP hash.

The fourth item, the **info colour**, stays deferred until the Nexus Studio palette exists. Do not change it.

**Before anything else:** check that `main` contains the Milestone 9 merge (`git merge-base --is-ancestor f3c3c96 origin/main`). If it does not, stop and tell me. Then start a new branch, `milestone-10-m7-followups`, from `main`, and save this brief as `docs/milestone-10-prompt.md` on it.

## Decisions already made (do not reopen them)

- **Scope:** only the three items above. Nothing that waits for the Nexus Studio integration:
  - no client specs or catalog;
  - no type identification;
  - no database storage for saved runs, events or sequences;
  - no change to the theme default (light stays the default).
- **No new dependencies.** No protocol version bump. No schema change. The `capture_pauses` table already has the column an iOS guard would need (below).
- **UI rules from M2–M9 still hold:**
  - captured values render as text, never HTML;
  - unknown types stay unknown;
  - never coerce a raw value;
  - show raw and normalized side by side.
- **Search changes only what is shown.** It never changes the stream, the session or the stored data, same as today's filters.

## 1. iOS pause: records logged inside a pause

**Today:** pause kills `idevicesyslog`, and resume starts a new relay connection (`packages/capture-agent/src/adapters/ios/ios-capture.ts`, `pauseInner` / `resumeInner`). We rely on the relay sending only new records. The stream-only test on 2026-12-04 found no leak, but the app was idle during the pause.

**Order:**

1. **Device test first.** I need to be present for this; ask me when you are ready.
   - Run a stream-only capture of `com.tactic.cfaplaypilot` on the iPhone 16 Pro, on a scratch data dir: start, use the app, pause, use the app during the pause (I do this), resume, use the app, stop.
   - Note the host time of the pause and of the resume. Then look at every stored raw record and event: none may have a device time inside the pause.
   - Repeat it twice, once with a pause under 10 s and once with a pause over 60 s.
2. **If nothing from the pause is stored:** do not add a guard. Record the result (dates, durations, counts) in `docs/roadmap.md` and close the item.
3. **If anything from the pause is stored:** add a guard like Android's, then repeat the device test.
   - At resume, read the iPhone's clock the way `readClock()` does at start.
   - Store it in `capture_pauses.resume_device_epoch_ms`. Today that column is Android only; update the comment in migration 7 and the repository docs to say iOS uses it too.
   - Drop, and count in `dropped_lines`, any record whose syslog header time (as the iOS parser reads it, with the inferred year and zone) is before that value.
   - Base the guard only on real `idevicesyslog` output. Check what precision the header time has, and allow for it. Records whose time cannot be read are kept, with a diagnostic.
   - Add unit tests with real device lines from the test (redacted with `pnpm redact`).

## 2. Live search: parameters, values and findings

**Today:** the Live page's search box (`features/live/Workbench.tsx`, placeholder "Search event names") matches event names only (`matchesFilters` in `features/live-events/filters.ts`). The Session Timeline searches more (`itemMatches` and `matchingParams` in `features/sessions/timeline.ts`): names, short names, parameter names and short names, raw values, typed values, warnings, and the event's QA findings (passes not searched).

- **One matcher:** the Live search uses the same matching as the Timeline for events. Move the event part of `itemMatches` into a shared function that both pages call, so the two can never drift apart, and keep the Timeline's results exactly as they are.
- **Text:**
  - the placeholder and `aria-label` say what is searched (e.g. "Search events, parameters, values, findings");
  - the empty state says "No events match the search or filters." as today.
- **Inspector:** when the selected event matches the search through a parameter, the Inspector opens and marks those parameters, as the Timeline does with `matchingParams`.
- **Performance:**
  - the Live stream keeps its current limit of events on screen;
  - search runs over what is loaded, never over the database;
  - measure typing latency with a full stream (the largest stream the UI keeps) and report it;
  - if it is over 50 ms per keystroke, debounce the search input. A debounce alone is enough; no index.
- **Findings:** QA findings are searched with the results the page already has (computed with the app's current rules), never recomputed per keystroke.

## 3. Theme flash: apply the theme before the first paint

**Today:** `main.tsx` applies the saved theme (`<html data-theme>`) after the bundle loads. A slow load can show the light background before dark. There is no inline script because the CSP is `script-src 'self'` (`packages/capture-agent/src/server/app.ts`, pinned in `packages/capture-agent/test/security.test.ts`).

- **The script:** add a small inline script to `apps/web/index.html`, in `<head>` before the stylesheet. It:
  - reads `nexus-mobile.prefs.v1` from `localStorage`;
  - sets `document.documentElement.dataset.theme` to `"dark"` only if the stored `theme` is exactly `"dark"`, and does nothing otherwise;
  - is wrapped in try/catch: storage unavailable or bad JSON leaves it light.

  It must not read or write anything else, and must not touch the token meta tag.
- **The CSP:** `script-src 'self' 'sha256-<hash>'`, where the agent computes the hash from the inline script in the `index.html` it serves. It reads that file on every request today, so a rebuilt UI keeps working without a restart.
  - Exactly one inline script is allowed. If `index.html` holds a different number, the agent serves the page without the hash and logs a warning once.
  - No `'unsafe-inline'`, no nonce.
- **`main.tsx`** still applies the theme, so the two can never disagree. The theme toggle is unchanged.
- **Vite dev server:** it sets no CSP today; keep it that way. The script works there unchanged.
- **Tests:** update the pinned CSP string in `security.test.ts` to include the hash. Add a test that the hash matches the served script, and that a changed script changes the hash.
- **Proof:** check in a browser, with a throttled network, that the dark theme shows from the first paint. A screenshot or recording before and after goes in the PR.

## Docs

- **README:** update *Theme and design*, the Live debugger search description, *Pause and resume* (the iOS result, and the guard if one was added) and *Security model* (the CSP line). Add the M10 status line.
- **`docs/roadmap.md`:** remove the three closed items from *Found during Milestone 7* and add a short *Done in Milestone 10* note with the iOS result. Keep *Info colour* where it is.
- **Historical docs stay unchanged:** `docs/technical-spike.md`, `docs/clean-machine-test.md` and the milestone prompts.

## Ground rules (unchanged, and they still apply)

- **Ask me before:**
  - installing any dependency (npm or Homebrew); `pnpm install --frozen-lockfile --offline` from the existing lockfile is fine;
  - enabling Firebase debug mode on any device or app;
  - launching any app with devicectl;
  - installing anything outside the repo (LaunchAgents, files in `~/Library`, `~/bin` or `/usr/local`);
  - committing. **Commit only when I say so.**
- **Debug mode** sends `debug_mode` events to the **production** GA4 property, on both platforms. Never enable it on the App Store build (`com.cfahome.play`), on `com.chickfila.play`, or on any other app without asking me first. It is currently on in `com.tactic.cfaplaypilot` from M5; leave it as it is. The iOS test above is stream-only: no relaunch, no change to debug mode.
- **System settings:** never run `xcode-select -s` or `sudo`, and never change system or security settings. Use `DEVELOPER_DIR`.
- **Data dir:** my real data lives in `~/.nexus-mobile` (schema v8 once I have run M9 on it; ask me if you need to know).
  - Never delete, move, rename or migrate it, and never start an agent on it.
  - All device tests use an explicit `NEXUS_MOBILE_DATA_DIR` in scratch space.
- **Login item:** tests use the existing fake launchctl and a fake home. Do not install or remove a real LaunchAgent, and do not touch `~/Library`, without asking me first.
- **Device data:**
  - use only real device output; don't invent log formats;
  - keep full raw device logs out of the repo; committed fixtures must go through `pnpm redact`;
  - exported sessions contain raw logs: never commit one unredacted;
  - application logs must not contain captured values.
- **GA4 acceptance:** do not claim that local logging, debug mode or a passing rule proves that the GA4 backend accepted an event.
- **Network:** no cloud services, Docker or message brokers. Loopback only; never bind `0.0.0.0`. No telemetry, update checks or web fonts from a CDN.
- **Phone state:** keep the phone **unlocked** and trusted when capture starts. If it is locked or asks *Trust This Computer?*, ask me to handle it.
- **Capture API calls:** POST bodies for pause, resume and stop are `{}` (the UI's form); an empty JSON body is a `bad_request`. If a capture is left running by mistake, stop it at once and confirm the Android log tags are restored.
- **No regressions:**
  - Android and iOS capture, pause and resume, QA rules, export and import, retention, recovery, the launcher and the login item must not regress;
  - the existing **564 tests** keep passing. List every changed test in the PR with the reason.

## Tests and verification

- **Unit tests:**
  - the shared matcher: Live and Timeline give the same answer for the same event and query, including names, short names, parameter names, raw values, typed values, warnings and failing findings (not passes);
  - the Live filters combine search with the event-name, status and QA filters as before;
  - `matchingParams` marking in the Inspector;
  - the theme script: dark, light, missing, bad JSON, unknown theme, no storage;
  - the CSP hash, as above;
  - the iOS guard, only if added.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web` pass. Report the web bundle size against M9: the main JS chunk is 277,720 bytes. A small increase for the shared matcher is fine; say how much.
- **Browser:** the Live search and the theme check run in the built UI served by an agent on a scratch data dir (`nexus-mobile start --background` with an explicit `NEXUS_MOBILE_DATA_DIR`), with a session imported from a redacted fixture. Verify the CSP header in the browser's network panel, and check there is no CSP violation in the console.
- **Galaxy S21:** a short capture of `com.chickfila.play` with **verbose logging only, no debug mode**, on a scratch data dir, with me using the app so events arrive: start, pause, resume, stop. Search the Live page by a parameter value while it runs. Confirm the log tags are restored.
- **iPhone 16 Pro:** the pause test in section 1.

## Deliverables

1. The work on `milestone-10-m7-followups`, **uncommitted** until I say so.
2. README and `docs/roadmap.md` updates as above.
3. A short report:
   - the iOS pause result, with what was stored and what was dropped, and whether a guard was added and why;
   - the Live search: what is matched, the measured typing latency, and whether a debounce was needed;
   - the theme fix: the CSP before and after, and the browser check;
   - which tests changed and why;
   - the bundle size;
   - the device checks;
   - anything still open.

Before you start writing code, send me a short plan:
- the order of work;
- the shared matcher: where it lives and what moves;
- how the agent finds and hashes the inline script, and what happens if `index.html` changes;
- the iOS test procedure, including what you will compare to decide whether records from the pause were stored;
- how you will test without touching my real data.

Then wait for my approval.
