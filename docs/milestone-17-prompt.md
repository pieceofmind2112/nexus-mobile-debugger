# Milestone 17: Sequences

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–16 are merged, and so is the Windows 98 theme (PR #28, `199e656`).

Read first:
- `README.md`: *Saved events and saved runs*, *QA rules* and *Endpoints*.
- `docs/design-gaps.md`: *G5* and *Still open*.
- `docs/roadmap.md`: *Later, as needed*.
- `docs/milestone-16-prompt.md`.

Then read the code:
- `packages/event-engine/src/compare.ts` (`compareEventOrder`) and `packages/event-engine/src/qa/rules.ts`, which shows how a definition file is validated.
- `packages/capture-agent/src/db/database.ts` (migrations), `src/services/qa.ts` and `src/services/saved.ts`.
- `apps/web/src/features/qa/` (`RulesPage.tsx`, `useRules.ts`), `apps/web/src/features/saved/` and `apps/web/src/features/live/` (`Workbench.tsx`, `tabs.ts`).
- The prototype's Sequences tab in `~/Downloads/Further-Mobile-Debugger.html` (`evaluateSequence`, the `sequence-*` markup). Use it only to see what was intended: this brief overrides it.

Work on the branch `milestone-17-sequences`, started from `main`, and keep this brief there as `docs/milestone-17-prompt.md`.

## The problem

A QA pass is mostly "did this journey log the right events in the right order". Today the only check is a run comparison against an earlier run, so the expected journey is whatever a past run happened to do. There is nowhere to write down the expected journey itself (`screen_view` Home → `view_item` → `add_to_cart` → `begin_checkout`), test a capture against it, or watch it tick off while you walk the journey on the phone.

## Decisions (do not reopen them)

The user made these choices on 2026-12-09 (the recommended options):

- **A step is an event name plus optional conditions.** A condition is a parameter that must be present, or must equal a given value. Name-only steps are allowed.
- **Strict mode flags other events between the steps, except those on an ignore list.** Each sequence has its own ignore list, which starts with GA4's automatically collected events (below). Non-strict mode checks order only.
- **Tested on stored captures, with live progress.** A **Sequences** page tests a sequence on any saved run or stored session of its app. The Live debugger can track one chosen sequence, so its steps tick off as the events arrive.
- **Attempts are found automatically.** Each event that matches step 1, and is not needed as the current attempt's next step, starts a new attempt. Each attempt gets its own result. An optional start and end event narrow the capture first.

Already settled in `docs/design-gaps.md` (*G5*):

- Events are ordered by device time with a stated tie-break: `compareEventOrder` (device time, then received time, then id).
- A sequence belongs to one app. There is no vendor field: GA4 only.
- Definitions are stored in the agent database.

Out of scope:
- The PDF or validation report.
- Other vendors.
- Anything waiting for Nexus Studio (Solution Designs, the catalog, type checks).
- Sequences across apps or across sessions.
- Freezing sequence results into a saved run: results are computed on read, like comparisons.
- Conditions other than *present* and *equals* (no regex, no numeric ranges).

Other constraints:
- **One database migration (10).** No new dependencies.
- `PROTOCOL_VERSION` stays 1: the REST additions and the new WebSocket message are additive.
- The rules format stays at version 2.
- **The UI rules still hold:**
  - Captured values render as text, never HTML.
  - Values are never coerced: conditions compare the logged `rawValue` text.
  - `rawValue` is always on screen where a value is shown.
  - Search and filters change only what is shown.

## 1. The sequence format (`packages/event-engine/src/sequences.ts`)

A sequence is a `nexus-mobile.sequence` document, format version 1. The schema is strict (unknown keys are refused) and bounded, as rule files are, because a sequence file can come from someone else:

```ts
{
  format: "nexus-mobile.sequence",
  formatVersion: 1,
  appIdentifier: string,            // AppIdentifierSchema
  name: string,                     // 1–120 chars, trimmed
  description?: string,             // ≤ 2000
  strict: boolean,
  ignoredEvents: string[],          // ≤ 100 names, no duplicates
  steps: Array<{                    // 1–50
    eventName: string,              // 1–100
    label?: string,                 // ≤ 120, shown instead of the name
    conditions?: Array<{            // ≤ 20, one per parameter
      parameter: string,            // name or short name
      equals?: string,              // ≤ 1000; omitted: the parameter must be present
      ignoreCase?: boolean,         // only with equals
    }>,
  }>,
}
```

- **Default ignore list** (`DEFAULT_IGNORED_EVENTS`, used for new sequences): `user_engagement`, `session_start`, `first_open`, `app_update`, `os_update`, `app_exception`, `firebase_campaign`. `screen_view` is **not** on it: it is usually a step.
- **Matching an event name:** the event's `eventName` or its `eventShortName` equals the step's name. This is the rule QA rules use (`evaluate.ts`). The ignore list matches the same way.
- **Matching a condition:** the parameter is found by `name` or `shortName`. With `equals`, its `rawValue` must equal the text exactly, or after lower-casing both when `ignoreCase` is set, as `allowedValues` does. Nothing is parsed or coerced, so `1` and `1.0` differ.
- `checkSequence(json)` returns `{ ok, value } | { ok: false, code, issues }`, like `checkRuleSet`.

## 2. Evaluation: `evaluateSequence(events, sequence, opts)`

Pure. The agent and the browser run the same function.

- **Options:** `{ from?: eventId; to?: eventId; open?: boolean }`. `open` is true while the capture is still running.

**Window:** sort `events` with `compareEventOrder`. Cut the list at `from` and `to`, both included.
- An unknown id is an error: `window_event_not_found`.
- A `from` after `to` is an error too: `window_reversed`.

**Walking the window.** Each event is checked in order. *Matches step k* means its name and every condition of step k match.

1. **No attempt is open:**
   - If the event matches step 1, start an attempt (step 1 *matched*).
   - Otherwise the event is *before the first attempt*. It is counted, not flagged.
2. **An attempt is open, waiting for step c:**
   1. If the event matches step c, step c is *matched*.
   2. Otherwise, if it matches step 1 and c > 1, close this attempt and start a new one. Rule 2.1 comes first, so a journey whose later step has step 1's name still works.
   3. Otherwise, if it matches a later step k > c (the first such k), steps c … k − 1 become *skipped* and step k is *matched*.
   4. Otherwise, if it matches an earlier step j < c:
      - If step j was *skipped*, step j becomes *out of order* with this event, and the event is marked *out of order*.
      - Otherwise the event is a *duplicate* of step j.
   5. Otherwise, if it is on the ignore list, it is *ignored*.
   6. Otherwise it is *unexpected* in strict mode, and *ignored (not a step)* in non-strict mode.
3. **Closing an attempt:**
   - Events after the attempt's last event tied to a step (matched or out of order) that were *unexpected* become *after the journey*. They are not flagged. Duplicates stay duplicates.
   - Steps never reached are *missing*. The exception is the last attempt when `open` is set: there they are *waiting*.
   - *Skipped* steps that never turned up are *missing*.

**Findings and status:**
- A finding is any of:
  - a *missing* step;
  - an *out of order* step;
  - an *unexpected* event (strict only);
  - a *duplicate* (strict only; in non-strict mode it is shown but is not a finding).
- An attempt's status:
  - *failed* if it has any finding;
  - otherwise *in progress* if any step is *waiting*;
  - otherwise *passed*.

**Result (`SequenceTestResultSchema`):**
- `windowEventCount`, `beforeFirstAttempt` and `attempts[]`.
- Each attempt has:
  - `index`, `status`, `startEventId`, `endEventId`;
  - `steps[]`: `{ step, status, eventId | null }`;
  - `events[]`: `{ eventId, eventName, mark, step | null }`, with every window event from the attempt's start to the event before the next attempt;
  - `findings`.
- A `summary` with `attempts`, `passed`, `failed` and `inProgress`.
- With no attempt at all, `stepCounts[]`: how many window events match each step. The UI can then say *Step 1 (`screen_view` Home) never appeared; step 2 appeared 3 times*.

**Size:** linear in the window. Measure it on 20,000 SYNTHETIC events × 50 steps.

## 3. Agent

**Migration 10, `sequences`:**
- Columns: `id TEXT PRIMARY KEY`, `app_identifier`, `name`, `json` (the validated document), `revision INTEGER`, `created_at` and `updated_at`.
- `UNIQUE(app_identifier, name)`.
- The JSON is validated again on every read, as rule sets are.
- *Delete all local data* removes sequences together with rule sets (its `includeRuleSets` choice, relabelled *Delete QA rules and sequences too*).

**Endpoints:** all under the existing token and Origin checks.

| Method and path | What it does | Errors |
| --- | --- | --- |
| `GET /api/sequences?app=` | Lists stored sequences, newest updated first: `{ id, revision, createdAt, updatedAt, sequence }` | — |
| `POST /api/sequences` | Body `{ sequence }`; answers 201 with the stored sequence | 400 invalid, 409 `name_taken` |
| `PUT /api/sequences/:id` | Body `{ sequence, baseRevision }` | 409 `sequence_changed` (stale revision), 409 `name_taken`, 400 `app_mismatch` (the app cannot change) |
| `DELETE /api/sequences/:id` | 204 | 404 |
| `GET /api/sequences/:id/test?session=&from=&to=` | `{ sequence, session, result }`. The session may be a saved run's or any stored session of the same app. `open` is true while that session is capturing. | 400 `different_apps`, 400 for the window errors, 404 |

**WebSocket:** a new message `sequences.changed` with `{ appIdentifier }`, sent once per request that changes something. Pages re-read.

## 4. Web: the Sequences page

**Nav:** a **Sequences** item (icon `order`) after *Saved runs*. Routes:
- `#/sequences`: the list.
- `#/sequences/new/<app>`: a new sequence.
- `#/sequences/<id>`: one sequence.
- `#/sequences/<id>/test/<sessionId>`: one sequence tested on a given capture.

**List:**
- Sequences grouped by app, each with its step count, *strict* or *order only*, and when it was updated.
- *New sequence* asks for the app, as the Rules page's app picker does (recent apps, apps with rules, typed).
- *Import* reads a `nexus-mobile.sequence` file and posts it.

**One sequence:** two columns from 1280 px, the builder left and the test right, as in the prototype; one column below 1280 px.

The **builder**:
- Fields: name, description, *Strict: flag other events between steps*, and the ignore list (chips, add and remove, *Reset to defaults*).
- Steps: ordered rows with the event name, an optional label and conditions (parameter, *present* or *equals* value, *ignore case*). Each row can move up or down, be removed or have a condition added.
- Event-name and parameter suggestions come from the tested capture's events, through a `datalist`.
- Actions:
  - *Save*: sends the base revision; a 409 says reload.
  - *Delete*, after a confirmation.
  - *Export*: the document as `<app>-<name>.sequence.json`.
  - *Duplicate*.
- Validation as you type, from `checkSequence`.

The **test**:
- **Capture:** the app's saved runs first (the baseline marked), then its other stored sessions, newest first. A session still capturing is marked *capturing*.
- **Narrowing:** optional *Start at* and *End at* event selects. *Refresh* re-reads the result.
- **Summary:** *3 attempts · 1 passed · 2 failed*, with a pill for the latest attempt.
- **Attempts:** each one is a card with:
  - its steps, marked *matched*, *out of order*, *missing* or *waiting*. Each tied event links to its place in the Session Timeline (`href.session(sessionId, eventId)`).
  - *Show all events*: the attempt's events with their marks. *Unexpected* and *duplicate* are highlighted in the error tone. *Ignored* and *after* are muted.
  - Failed attempts start expanded; passed ones start collapsed.
- **No attempt:** the `stepCounts` message.
- An unsaved builder can be tested: the test runs in the browser on the capture's events with the draft, so the steps can be tried before saving. The saved result comes from the agent endpoint.

**Entry points:**
- *Test a sequence* on the Session Timeline header and on each *Saved runs* row. It lists the app's sequences and opens `#/sequences/<id>/test/<sessionId>`, or *New sequence* when the app has none.

## 5. Web: Live tracking

- **A third tab on the Live stream card:** *Sequence* (and in the narrow layout's tabs). Its select lists the shown session's app's sequences. The choice is remembered per app in the UI preferences: `sequenceByApp`, at most 20 apps.
- **Evaluation:** in the browser, on the page's in-memory events of the shown session, with `open` set while that session is capturing. It runs again on new events, throttled to once every 250 ms. If the page has dropped events (the 5,000 cap), a note says the result covers the events still on the page, with a link to the Sequences test.
- **What the tab shows:**
  - The latest attempt's steps, ticking from *waiting* to *matched*, with findings in the error tone.
  - A line for earlier attempts: *2 earlier attempts: 1 passed, 1 failed*.
  - *Open in Sequences* (`#/sequences/<id>/test/<sessionId>`).
  - Choosing a step's event selects it in the Inspector.
- **Tab label:** progress as *2/5*, in the error tone when the latest attempt has a finding. It never switches tabs by itself.
- **With no sequence for the app:** the tab says so, with *New sequence* for that app.

## Docs

- **README:**
  - A *Sequences* section: the format, matching and conditions, attempts, strict mode and the ignore list, the page, Live tracking.
  - *Endpoints*: the rows above.
  - *Data, retention and deletion*: sequences are kept like rule sets.
  - The M17 status line.
- **`docs/roadmap.md`:** a *Done in Milestone 17* entry; take Sequences out of *Later, as needed*.
- **`docs/design-gaps.md`:** G5 *Sequences* is DONE; update *Still open* and the nav line in G8.
- Historical milestone prompts stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*):
- Ask before installing anything, enabling Firebase debug mode, or any `devicectl` launch.
- **Never** stop, restart or write to the user's agent (port 4173, `~/.nexus-mobile`), and never start a second agent on that data directory. Test agents use port 4180 or 4181, with `NEXUS_MOBILE_DATA_DIR` set to a scratch folder.
- Use real device data only for device checks. Test fixtures are the redacted ones, or synthetic and labelled *SYNTHETIC*; events a test changes are labelled *DERIVED*.
- Loopback only.
- Record the current test count before starting. All existing tests keep passing; list any test changed on purpose, and why.
- The browser pane is shared with the user. Before any capture starts, check the Change device drawer: *Force-stop and relaunch* unticked unless the step says otherwise.
- Do not commit until the user asks. Open a PR only when asked; merge only when asked.

## Tests and verification

**Unit (event-engine):**
- Format:
  - strict keys and the bounds;
  - a duplicate condition parameter or ignored name is refused;
  - `ignoreCase` without `equals` is refused;
  - a round trip gives the same JSON.
- Matching:
  - by name and short name;
  - `present`;
  - `equals`, exact and with `ignoreCase`;
  - no coercion (`1` vs `1.0`).
- Walking, one test per rule in section 2:
  - a clean pass;
  - a skipped then late step (out of order);
  - a skipped step that never comes (missing);
  - a duplicate in strict and in non-strict mode;
  - unexpected vs ignored vs after the journey;
  - step 1 repeated as a later step (rule 2.1 before 2.2);
  - several attempts;
  - `open` with waiting steps (in progress);
  - no attempt (`stepCounts`).
- The window:
  - `from` and `to`;
  - `window_event_not_found` and `window_reversed`;
  - ties in device time (the stated tie-break).
- The S21 journey from the redacted fixture (`fixtures/android/`) passes as captured. A DERIVED copy with two events swapped gives exactly one *out of order* step.
- The 20,000-event measurement.

**Unit (agent):**
- Migration 10 on a Milestone 16 database.
- The CRUD rules: `name_taken`, `sequence_changed`, `app_mismatch`, and the stored JSON validated on read.
- `test`:
  - on a saved run;
  - on an active session (`open`);
  - `different_apps`.
- `sequences.changed` is sent once per change.
- *Delete all local data* with and without `includeRuleSets`.

**Unit (web):**
- The route parser for the four routes.
- The builder model: edits, reorder, the ignore-list reset, the export file name.
- The capture list order.
- The Live tab's label and tone.
- `sequenceByApp` in the preferences (bounded, survives an invalid value).
- The throttled re-evaluation.

**Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web`. Report the bundle size against Milestone 16.

**Browser:** use the built UI and a test agent on 4180 with a scratch data dir, with sessions imported from the redacted fixtures. At 1280×720, 1440×900 and 1920×1080, in light, dark and Windows 98 (Standard), check:
- the list, a new sequence, edit, save, a stale save (two tabs), delete, export and import;
- a test with several attempts, each step mark and the event list;
- *Test a sequence* from the Timeline and from *Saved runs*;
- the Live tab with an imported session, and with a running SYNTHETIC capture if the test harness has one.

No console errors or CSP violations.

## Devices (with you)

**Real runs (read-only from your agent):**
- As in Milestones 13 and 16, export with `GET` only the S21 baseline `S21 2026.6.1 featured→watch A` and `iPhone 2027.0.0 cowz farming A`. Use the token from `~/.nexus-mobile/agent-token`; never write or log it.
- Import them into the test agent and save them as runs.
- With you, write one sequence per journey:
  - S21: featured → watch.
  - iPhone: Cowz World start → character select → plant.
  - Use conditions where `screen_view` repeats.
- Record each result.

**Live:** with you, make one short capture of one of the phones **on the test agent**: stream only, nothing changed on the phone. Track its sequence on the Live tab while walking the journey, then walk it once more out of order. Record what the tab showed at each step.

**Afterwards:** the exports contain raw device lines. Never commit them, and delete the scratch folder (exports and test database) when done.

## Deliverables

The work on `milestone-17-sequences`, the README, roadmap and design-gap updates, and a short report covering:
- what was built and the walking rules as implemented;
- test changes, the measurement and the bundle size;
- the real-run and live results;
- anything still open.

Commit only when asked.
