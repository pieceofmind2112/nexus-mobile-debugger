# Milestone 12: Saved events and Saved runs (with a regression baseline)

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–11 and the lost-console fix (PR #16) are merged. Read `README.md`, `docs/roadmap.md` and `docs/milestone-11-prompt.md` first.

Milestone 12 builds two features from the design prototype (`Further-Mobile-Debugger.html`: the *Saved events* and *Saved runs* tabs, the Inspector's bookmark, *Save run* and *Compare*):

1. **Saved events:** bookmark any stored event and find it again later.
2. **Saved runs:** give a stored capture session a name, keep it, pick one run per app as the **baseline**, and **compare** another run with it.

**Before anything else:** check that `main` contains PR #16 (`git merge-base --is-ancestor 6ea384f origin/main`). Work on the branch `milestone-12-saved-events-runs`, started from `main`, and keep this brief there as `docs/milestone-12-prompt.md`.

## Decisions already made (do not reopen them)

- **Storage: the agent's database**, not browser storage. Migration 9 adds the tables below. This pulls the roadmap's Nexus Studio *Storage* item forward for saved events and saved runs **only**. Catalogs, sequences, client specs and type identification still wait for Nexus Studio.
- **A saved run is a named stored session**, not a copy. Nothing captured is duplicated. When a run is saved, its **QA findings are frozen** with the rules of that moment (the same shape as the session export's `qa` section), so a later rule change does not change an old comparison.
- **Retention keeps saved items.** Retention never deletes a session that is a saved run or holds a saved event; the preview lists it as *kept: saved*. Deleting such a session yourself still works, after a confirmation that names what is saved in it. *Delete all local data* removes everything, saved items included.
- **Compare** matches events by **event name and occurrence order** (the 1st `screen_view` with the 1st, the 2nd with the 2nd, in device-time order), as the prototype does. **Volatile parameters** are ignored by default when only their value changed; they are still reported when added or missing. A toggle includes them.
- **Out of scope:** Sequences, the PDF report, other vendors, client catalogs, notes on saved events, exporting saved events as one file, the theme default and the info colour.
- **No new dependencies.** No WebSocket protocol bump (`PROTOCOL_VERSION` stays 1, and no new WebSocket message type). The session export format does not change: saved state is not exported, and an import is never saved.
- **UI rules from M2–M11 still hold:** captured values render as text, never HTML; unknown types stay unknown; raw values are never coerced; raw and normalized stay side by side; search and filters change only what is shown.

## 1. Database (migration 9, "saved events and runs")

```sql
CREATE TABLE saved_events (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  saved_at TEXT NOT NULL
);
CREATE TABLE saved_runs (
  id                 TEXT PRIMARY KEY,                   -- run_<uuid>
  capture_session_id TEXT NOT NULL UNIQUE REFERENCES capture_sessions(id) ON DELETE CASCADE,
  app_identifier     TEXT NOT NULL,                      -- copied from the session, for the baseline index
  name               TEXT NOT NULL,                      -- 1..120 characters, trimmed
  saved_at           TEXT NOT NULL,
  is_baseline        INTEGER NOT NULL DEFAULT 0,
  qa_json            TEXT NOT NULL                       -- SessionQa (export-format.ts), validated on every read
);
CREATE UNIQUE INDEX saved_runs_one_baseline ON saved_runs(app_identifier) WHERE is_baseline = 1;
ALTER TABLE retention_runs ADD COLUMN skipped_saved INTEGER NOT NULL DEFAULT 0;
```

- Deleting a session (any path) removes its saved events and its run through the foreign keys.
- Upgrading from schema 8 makes the usual pre-migration backup.

## 2. Agent API

All under the existing token check, validated with shared zod schemas in `event-engine`.

- **Saved events**
  - `GET /api/saved-events?limit&offset`: newest saved first, 50 per page, with `total`. Each entry: `savedAt`, the stored `event`, and its session's summary fields (id, device, platform, app, version, start, status).
  - `GET /api/saved-events/ids`: every saved event id (the UI marks rows and the Inspector's bookmark with it).
  - `PUT /api/saved-events/:eventId`: save (idempotent; returns `savedAt`). 404 if the event does not exist.
  - `DELETE /api/saved-events/:eventId`: unsave. 204, or 404 if it was not saved.
  - `GET /api/events/:id` also returns `savedAt` (null when not saved).
- **Saved runs**
  - `GET /api/saved-runs`: every run, newest saved first: `id`, `name`, `savedAt`, `isBaseline`, the session summary, and the frozen QA's `ruleSetRevision`, `computedAt` and `summary`.
  - `POST /api/saved-runs { sessionId, name }`: 201 with the run. Refused with 409 `session_active` while the session is capturing (stop it first: a run is a finished capture), 409 `already_saved` if the session is already a run, 404 if there is no such session. Freezes QA with the app's current rules.
  - `PATCH /api/saved-runs/:id { name?, baseline? }`: rename; `baseline: true` makes it its app's baseline (and clears the previous one, in one transaction); `false` clears it.
  - `DELETE /api/saved-runs/:id`: 204. The session stays.
  - `GET /api/saved-runs/:id/compare?against=<runId>&volatile=include|ignore` (default `ignore`): the comparison below. 400 `different_apps` if the two runs are for different apps.
- **Deletion:** `DELETE /api/sessions/:id` and `POST /api/sessions/delete` refuse a session that is a run or holds saved events with 409 `session_saved` (details: run name, saved event count per session) unless the request says `includeSaved: true` (query parameter for the single delete, body field for the bulk one). Still all or nothing.
- **Retention:** `planRetention` takes `saved` per session and treats a saved session like an active one: kept, counted towards the count and size limits, and listed in a new `skippedSaved` array (optional in the schema, so an older page still parses it). Runs record `skippedSaved`; `retention.run` logs it.
- **Log codes** (no captured values): `saved.event_changed` (`saved`: true/false), `saved.run_changed` (`action`: created | renamed | baseline_set | baseline_cleared | deleted).

## 3. Comparison (`event-engine/src/compare.ts`, pure and shared)

Input: both runs' events in device-time order (ties by received time, then id) and their frozen QA findings. Output: counts by kind and a list of differences, each with the match key (`screen_view #2`), both event ids when they exist, and before/after text.

- **Event differences:** *missing event* (in the baseline, not in the run), *added event* (in the run, not in the baseline).
- **Parameter differences** for each matched pair, by parameter name, compared on `rawValue` and `type` exactly as stored (never coerced): *added parameter*, *missing parameter*, *changed value*, *changed type* (e.g. `unknown` → `integer`, which happens when an upload batch typed one capture but not the other).
- **Volatile parameters** (by name or short name): `ga_session_id` (`_sid`), `ga_session_number` (`_sno`), `engagement_time_msec` (`_et`), `ga_screen_id` (`_si`), `ga_previous_id` (`_pi`). With `volatile=ignore` a value or type change of these is not reported, and the result says how many were skipped.
- **Findings differences:** for a matched pair, the frozen findings (status + check + target + message) that are only in one of them: *finding added*, *finding resolved*.
- Order of the list: by the run's device time of the matched event (missing events by the baseline's), then kind.
- The UI shows captured values as text only. The comparison itself never leaves the machine.

## 4. Web UI

- **Masthead:** two new nav items after Sessions, as in the prototype: **Saved events** (bookmark icon, with the count) and **Saved runs** (with the count).
- **Event Inspector** (Live, Timeline, event page): a bookmark button in the header, *Save event* / *Remove saved event* (`aria-pressed`). A saved event shows the bookmark on its row in the Live stream and the Timeline.
- **Saved events page** (`#/saved`): the list, newest saved first, with event name, app, device, device time, session link and saved time; selecting one opens the Inspector beside it (the Timeline's split view); **Remove**. Empty state: "No saved events yet. Use the bookmark in the event inspector to keep an event."
- **Save run:**
  - on the **Timeline** and on each **Sessions** row of a finished session: *Save run…* opens a dialog with the name (default `<app> · <start time>`), then shows *Saved run* with a link;
  - on the **Live** page, for the device's most recent session once its capture has stopped; while capturing the button is disabled with "Stop the capture to save it as a run".
- **Saved runs page** (`#/runs`): each run with name, app, version, device, start, duration, events, frozen QA summary and rule revision, saved time; **Open** (its Timeline), **Use as baseline** / *Baseline* badge (per app), **Compare with baseline** (disabled without a baseline for that app, or for the baseline itself), **Rename**, **Remove run** (keeps the session).
- **Comparison view** (`#/runs/<id>/compare`): heading "<run> vs <baseline>", counts by kind, the *Include volatile parameters* toggle, a filter by kind, and a table: match key (links to the event in its Timeline), kind, parameter, baseline, run. An empty result says "No differences found". A note says how events are matched and which parameters are volatile.
- **Sessions page and Timeline:** a *Saved run* badge and the count of saved events on rows and in the summary. Deleting a saved session shows what is saved in it before the confirmation, and sends `includeSaved`.
- **Data & settings:** the retention preview shows *kept: saved* sessions like *kept: capturing*.

## Docs

- **README:** a *Saved events and saved runs* section (what is stored, retention and deletion, how compare matches events, the volatile list); the new endpoints; the new log codes; the schema version (9) in *Data, retention and deletion* and *Upgrade*; the M12 status line.
- **`docs/roadmap.md`:** *Done in Milestone 12*; move saved events and saved runs out of *Later, as needed*, and say in *With the Nexus Studio integration* that their storage is done (catalogs and sequences still wait).
- Historical docs stay unchanged.

## Ground rules

As in `docs/milestone-11-prompt.md` (*Ground rules*): ask before installing anything, never touch `~/.nexus-mobile` or the agent on port 4173 (test agents use other ports and a scratch `NEXUS_MOBILE_DATA_DIR`), no debug mode or devicectl launches without asking, real device data only, synthetic test events labelled *SYNTHETIC*, loopback only. The existing **648 tests** keep passing; list every changed test and why.

## Tests and verification

- **Unit:** migration 9 on a v8 database (backup made, data kept); saved events and runs repository and API (save, unsave, idempotency, 404/409 cases, baseline uniqueness per app, cascade on session delete); `planRetention` with saved sessions; delete refused without `includeSaved`; frozen QA unchanged after a rule change; `compareRuns` (occurrence matching, each difference kind, volatile ignore/include, findings added/resolved, never coerces); route parsing for the new pages.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build:web`; report the bundle size against M11.
- **Browser** (built UI, agent on a scratch data dir and another port): two sessions imported from the redacted fixtures; save events, save both as runs, set a baseline, compare (with and without volatile parameters), rename, remove; retention preview shows *kept: saved*; delete a saved session with the confirmation. No console errors or CSP violations.
- **Devices** (with you): one short capture each on the Galaxy S21 and the iPhone 16 Pro (as in M11, no debug mode, no relaunch), saved as runs and compared with an earlier run of the same app.

## Deliverables

The work on `milestone-12-saved-events-runs`, README and roadmap updates, and a short report: what was built, the comparison rules, test changes, bundle size, device checks, anything still open. Commit only when asked.
