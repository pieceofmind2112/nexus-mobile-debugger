# Milestone 15: Fixes from the device checks

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–14 are merged (Milestone 14 is PR #21, `9ee1696`). Read `README.md`, `docs/roadmap.md` (*Done in Milestone 14* and *Found in the Milestone 12 device checks*) and `docs/milestone-14-prompt.md` first, then `packages/capture-agent/src/services/android-capture.ts`, `apps/web/src/features/live/Hero.tsx` and `apps/web/src/app/App.tsx`.

Work on the branch `milestone-15-device-check-fixes`, started from `main`, and keep this brief there as `docs/milestone-15-prompt.md`.

## The problem

The Milestone 12 and 14 device checks found four problems that are still open in `docs/roadmap.md`. They are small, but the first one can stop a capture without telling anyone:

1. **Two captures of one Android phone.** A capture sets `log.tag.FA` and `log.tag.FA-SVC` to `VERBOSE` and its Stop sets them back to empty (`doShutdown` in `android-capture.ts`). When a second agent (or Android Studio, or a script) captures the same phone and stops, it empties the tags under the first capture, which then receives nothing. The first capture still shows *Capturing* and gives no warning. The second capture already warns at its start that the tags were set (`log_tag_was_set`), but its Stop empties them anyway.
2. **Live hero shows the wrong device.** The hero card takes the model and OS from the selected device first and the shown session second (`Hero.tsx`: `device?.model ?? session?.device_model`). When Live shows another device's session, for example the newest stored session after a reload, the card shows "iPhone 16 Pro" above a Galaxy S21 session. Seen in the Milestone 12 and 14 checks.
3. **Nav counts are stale in other tabs.** *Saved events* and *Saved runs* in the masthead are re-read only when the page connects or sessions are deleted (`SavedSync` in `App.tsx`). Saving or removing in one tab leaves the counts and the saved marks on Live and Timeline rows wrong in every other open tab until it reloads.
4. **Plural text.** The delete confirmations say "1 rejected events", "1 events", "1 diagnostics" (`SessionHistory.tsx`, both dialogs).

## Decisions (do not reopen them)

- **Leave the tags as found.** A capture that found either tag already `VERBOSE` at its start leaves both tags `VERBOSE` at its Stop (the user chose this on 2026-12-08). A capture that found them empty, or set to anything else, restores them to empty as today. The start warning says another capture may be running and that this Stop will leave the tags on. The Stop diagnostic gives the `adb` commands to empty them by hand.
- **Notice when the tags change during a capture.** This is a check run while capturing, not a lock between agents. Agents do not talk to each other.
- **The hero card describes what Live shows.** The device identity on the card (model, OS, platform) belongs to the shown session. The selected device is still the one *Start capture* and *Change device…* act on.
- **Saved changes are pushed by the agent.** The agent announces them with a new WebSocket message, as it already does for `rules.updated`, so every open page updates, in any browser. No `BroadcastChannel`, no polling.
- **Out of scope:** the other roadmap items (run comparison follow-ups, Sequences, PDF report, other vendors, anything waiting for Nexus Studio), iOS capture changes (iOS changes nothing on the phone), the Change device drawer's *Force-stop and relaunch* default, any database migration.
- **No new dependencies.** The WebSocket message is additive. `PROTOCOL_VERSION` stays 1, since the agent serves the UI it ships with.

## 1. Android log tags (`packages/capture-agent/src/services/android-capture.ts`)

### At start

- Keep reading the tags before setting them (`tagsBefore`). If either is `VERBOSE`, mark the capture **found verbose** and replace the `log_tag_was_set` text with: `${tag} was already VERBOSE: another capture (another Nexus Mobile agent, Android Studio or adb) may be using this phone. Stop leaves the tags on so it keeps working.` Other non-empty values keep today's text ("stop restores it to empty").

### While capturing

- While the capture is *running* (not paused, starting, restarting or stopping), read both tags every 10 s (a `timing` value, so tests can shorten it). Use the same `adb` getprop as `readTags`, and skip a check while the previous one is still running.
- If a tag is no longer `VERBOSE`:
  - Set both back to `VERBOSE` and verify, as `resumeInner` does.
  - Add a **warning** diagnostic `log_tags_changed`: `${tag} was changed to "${value}" by another process at about ${time}; set back to VERBOSE. Events logged between ${lastGoodCheck} and ${now} may be missing.` Write at most one diagnostic per change, not one per check.
  - Publish the capture status, so the Live page's diagnostics show it at once.
- If setting them back fails, add an **error** diagnostic and keep checking. Do not stop the capture.
- The device-reconnect path (`pollForDevice`) and resume already set the tags, so they need no change. A disconnected device skips the check.

### At stop

- **Found verbose:** do not empty the tags. Report `logTags.restored: false`, `cleanupPending: false` and a new `keptVerbose: true` in the stop report (`StopReport` in the protocol), and add an **info** diagnostic `log_tags_left_verbose` with the `RESTORE_CMDS` text. Store the session with `log_tags_restored = null` and `cleanup_pending = 0`, so recovery never empties the tags later.
- **Otherwise:** unchanged.
- For `keptVerbose`, the stop report on the Live page (`LiveDebugger.tsx`, in the *ok* tone) and in the Change device drawer (`DeviceManager.tsx`, which shows *not restored* today) say "Log tags left on: they were on before this capture". They still list the manual commands.

## 2. Live hero device (`apps/web/src/features/live/Hero.tsx`, `LiveDebugger.tsx`)

- When there is no active capture on the selected device and the shown session's `device_id` differs from the selected device, the card's model, OS and platform come from the session (`device_model`, `device_os_version`, `platform`). The debug-mode chip, which belongs to the selected device, is hidden, and a muted line under the identity reads `Selected device: ${model}`, linking to *Change device…*.
- When the selected device is capturing, or the shown session is on the selected device, nothing changes.
- When there is no shown session, the card shows the selected device, as today.

## 3. Saved changes in every tab

- **Protocol (`packages/event-engine/src/protocol.ts`):** add `message("saved.changed", SavedChangedSchema)` with `{ events: number; runs: number }`, the totals after the change. Comment it like the others.
- **Agent:** send it after every saved-event save or unsave, run save, rename, baseline change or removal, and after deletes that remove saved items (sessions deleted, *Delete all local data*). Send it where the agent already logs `saved.event_changed` and `saved.run_changed` (`packages/capture-agent/src/services/saved.ts`), and do not send it twice for one request. An unsave of an event that was not saved sends nothing.
- **Page:** on `saved.changed`, run `loadSaved()` (the ids are needed for the row marks, not only the counts). Also bump a `savedChangedAt` in the state, like `sessionsChangedAt`, so *Saved events*, *Saved runs* and *Compare*, if open, re-read their lists.
- An older page, or a page of another milestone, never meets this message: the agent serves its own UI.

## 4. Plural text

- Both delete confirmations use a count helper that gives "1 event", "2 events", "1 rejected event", "1 diagnostic", "1 raw log line". Move the existing `plural` from `apps/web/src/features/sessions/summary.ts` to `apps/web/src/lib/` and use it from both.
- Search the UI for other `{count} things` text built the same way (`grep` for `} events`, `} diagnostics`, `} sessions`, `} lines` and similar) and fix those too. List each one in the report.

## Docs

- **README:** describe what happens when two captures share an Android phone (the tag check, *left on* at Stop), and the hero card following the shown session.
- **`docs/roadmap.md`:** add a *Done in Milestone 15* entry and mark the four items in *Found in the Milestone 12 device checks* and *Done in Milestone 14 → Found* as done.
- Historical milestone prompts stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*): ask before installing anything; never touch `~/.nexus-mobile` or the agent on port 4173 (test agents use other ports and a scratch `NEXUS_MOBILE_DATA_DIR`); use real device data only, and label synthetic test events *SYNTHETIC*; loopback only. Record the current test count before starting. All existing tests keep passing; list every changed test and why.

## Tests and verification

- **Unit (agent, with the fake adb used by the existing Android tests):**
  - Tags empty at start, then Stop: emptied, as today.
  - Tags `VERBOSE` at start, then Stop: left `VERBOSE`, `keptVerbose: true`, `cleanup_pending = 0`, and recovery does not empty them.
  - A tag emptied during a capture: set back within one check, one `log_tags_changed` warning with the window, and the status published.
  - The same change seen on two checks gives one diagnostic.
  - Setting back fails: an error diagnostic, and the capture continues.
  - No check while paused or disconnected.
- **Unit (protocol and agent):** `saved.changed` parses; each saved action sends exactly one message with the right totals, and so do session deletes that remove saved items.
- **Unit (page):** the hero takes the identity from a session on another device and from the selected device while it captures; `saved.changed` re-reads the saved state; plural text for 0, 1 and 2.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build:web`. Report the bundle size against Milestone 14.
- **Browser** (built UI, agent on a scratch data dir and another port): two tabs open; save, unsave, save a run, rename it, change the baseline and remove it in one tab, and check that the counts and row marks change in the other without a reload. Do the same with the Settings page's *Delete all local data* (scratch data only). The hero with an S21 session shown while the iPhone is selected, from the redacted fixtures. No console errors or CSP violations.

## Devices (with you)

- **Galaxy S21, two agents:** with the test agent A on one port and test agent B on another (both on scratch data dirs; never the agent on 4173), A starts capturing `com.chickfila.play` (no relaunch: untick *Force-stop and relaunch* in the Change device drawer **before** starting, and check it is unticked) and logs events. B starts the same phone: its start diagnostic says the tags were already on. B stops: `getprop` shows both tags still `VERBOSE`, and A keeps receiving events. Then empty the tags by hand with `adb shell setprop log.tag.FA '""'` while A runs: within 10 s A shows `log_tags_changed`, the tags are `VERBOSE` again and events arrive again. Stop A: the tags are empty (`getprop`).
- **iPhone 16 Pro:** a short capture, for the hero check only (stream only, nothing changed on the phone).
- Before each start, check the drawer's settings: the browser pane is shared with you, and a capture started by either of us runs with whatever the drawer shows.

## Deliverables

The work on `milestone-15-device-check-fixes`, README and roadmap updates, and a short report covering what changed, test changes, bundle size, the device checks and anything still open. Commit only when asked.
