# Milestone 18: QA report

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–17 are merged (Milestone 17, Sequences: PR #29, `f90b610`).

Read first:
- `README.md`: *Saved events and saved runs*, *Sequences*, *QA rules*, *Export and import* (the redaction rules) and *Endpoints*.
- `docs/design-gaps.md`: *G6* and *Still open*.
- `docs/roadmap.md`: *Later, as needed*.
- `docs/milestone-17-prompt.md`.

Then read the code:
- `packages/event-engine/src/redact.ts` (`createRedactor`, `redactEvents`, `orderedRules`) and `packages/event-engine/src/qa/evaluate.ts` (`QaStatus`, `QA_STATUS_LABELS`, the result shape).
- `packages/capture-agent/src/services/saved.ts` (`frozenQa`, the comparison) and `src/server/app.ts` (`/api/sessions/:id/findings`, `/api/saved-runs/:id/compare`, `/api/sequences/:id/test`).
- `apps/web/src/features/export/` (`model.ts`, `ExportDialog.tsx`): the redaction choice and preview to reuse.
- `apps/web/src/features/sessions/SessionTimeline.tsx`, `apps/web/src/features/saved/` (the *Saved runs* rows, the Compare page), `apps/web/src/features/sequences/` (the test panel), `apps/web/src/app/route.ts`.
- The prototype's report in `~/Downloads/Further-Mobile-Debugger.html` (`reportModel`, `openReport`, `buildValidationPDF`, the `report-*` markup). Use it only to see what was intended: this brief overrides it, and its computed *Ready to Launch / Do Not Launch* verdict and *pass rate* are **not** built.

Work on the branch `milestone-18-report`, started from `main`, and keep this brief there as `docs/milestone-18-prompt.md`.

## The problem

At the end of a QA pass the findings sit in the tool: QA results on the Timeline, a comparison on the Compare page, sequence attempts on the Sequences page. There is no single document to hand to a developer or a client that says what was tested, on which build and device, what was found, and what the reviewer concluded. Today that means screenshots or a session JSON nobody outside the tool can read.

## Decisions (do not reopen them)

The user made these choices on 2026-12-09 (the recommended options):

- **A print page, not a PDF writer.** The report is a page in the app styled for print. *Print / Save as PDF* opens the browser's print dialog, where the user saves it as a PDF. No PDF library, no font embedding, and every character the capture logged prints as it does on screen.
- **One capture per report, with optional parts.** The report covers one stored capture: a saved run or any stored session. The QA findings are always in it. The sequence results and the comparison with another run are optional sections.
- **The reviewer's sign-off, never a computed verdict.** The top of the report shows computed counts, plus a verdict the reviewer picks and writes (*Approved*, *Changes needed*, *Needs review*, or none), labelled as the reviewer's. The tool never says *Ready to Launch*, *Do Not Launch* or a pass rate.
- **Events grouped by name, with an optional appendix.** The body has one row per event name. An optional appendix lists every event with its parameters and logged values. Redaction applies to the appendix, to the header and to the comparison's values.

Already settled in `docs/design-gaps.md` (*G6*):

- No new dependency.
- It applies the export redaction choices and records the rules it applied.
- It does not imply GA4 backend acceptance: a findings summary and a *local device logs only* disclaimer instead.
- *Not checkable* is counted separately, never as passed.

Out of scope:
- A PDF writer, embedded fonts, or any server-side rendering.
- Reports over several captures (a whole QA pass).
- Storing the report, the verdict or the notes in the agent. Nothing is saved: the report is built from what is stored, each time it is opened.
- Other vendors, and anything waiting for Nexus Studio (Solution Designs, "not in catalog", type checks against specs, Nexus Studio branding).
- Changes to the QA rules, the comparison or sequence walking. The report only presents their results.

Other constraints:
- **No database migration.** No new dependency. `PROTOCOL_VERSION` stays 1; the one new endpoint is additive. The rules format stays at version 2, the sequence format at version 1, and the session export format unchanged.
- **The UI rules still hold**, in print too:
  - Captured values render as text, never HTML.
  - Values are never coerced: the logged `rawValue` is printed.
  - `rawValue` is always shown where a value is shown.
- The CSP is unchanged. Printing uses `window.print()` only.

## 1. Agent: the run's frozen findings

A saved run's QA is frozen when it is saved (`saved_runs.qa_json`), but only its summary is served today.

| Method and path | What it does | Errors |
| --- | --- | --- |
| `GET /api/saved-runs/:id/findings` | `{ run, qa }`: `qa` is the frozen `SessionQa` (findings, summary, rule set and revision, `computedAt`), validated on read as the comparison does | 404 no such run; 500 `stored_run_invalid` |

Under the existing token and Origin checks. No other agent change.

**Which findings a report uses:**
- **A saved run:** its frozen findings. The report says *QA frozen when the run was saved (rules revision N, date)*. This keeps a report and the run's comparisons in step.
- **Any other session:** the app's current rules, from `/api/sessions/:id/findings`. The report says *QA with the app's current rules (revision N)*, or *default rules* when none are saved.
- **A session still capturing** cannot be reported: the entry points are disabled with *Stop the capture to make a report*, as *Save run…* is.

## 2. The report model (`apps/web/src/features/report/model.ts`)

`buildReport(input): ReportModel` is pure and tested. The page only renders it.

**Input:**
- the session (with device, app version and code, platform, start, end, status) and the run, if it is one;
- every stored event of the session, in `compareEventOrder` order;
- the QA (findings, summary, rules revision, frozen or current);
- the chosen sequence results (from `/api/sequences/:id/test`, whole capture, no `from` / `to`);
- the comparison, if chosen (from `/api/saved-runs/:id/compare`);
- the options: the sections, the redaction choice, the reviewer block.

**Summary (the stat row):**
- *Events captured*, *Event names*, *Events with findings*.
- *Fail*, *Warning*, *Not checkable*: counts of results, each on its own. *Not checkable* is never added to anything that reads as passed.
- No pass rate, no percentage, no launch wording anywhere.
- With sequences: *Sequences: 2 · attempts passed 3 · failed 1*. With a comparison: *Differences: 9 (against “Run A”)*.

**Events by name (the body):**
- One row per `eventName`: count, worst status, and its distinct findings.
- Worst status order: *fail* > *warning* > *not checkable* > *pass*. A name with no finding is *pass*, shown as *no findings*.
- A finding is listed once per distinct path and message, with how many events had it (*missing required parameter `item_id` ×3*). Findings contain no captured values, as today.
- Ordered worst first, then by name.

**Sequences section** (one block per chosen sequence, at most 5):
- Name, *strict* or *order only*, the step list, and the summary.
- Each attempt: its status and its steps marked *matched*, *out of order*, *missing* (never *waiting*: the capture has stopped), with the device time of each tied event.
- Findings in words: *Step 3 (`add_to_cart`) missing*, *12 unexpected events: `activity_start` ×4, `appstate` ×3, …*. Event names only, no values.
- With no attempt: the `stepCounts` sentence the Sequences page uses.

**Comparison section** (a saved run only, when its app has another run):
- *Against*: the baseline by default, or any other run of the app. Sequence matching, volatile parameters ignored, as the Compare page's defaults. The report states the match method, `volatileSkipped` and the volatile list's rules revision.
- The version banner when the two app versions differ.
- Counts by kind (missing, added, moved events; missing and added parameters; changed values and types; findings added and resolved).
- A differences table: kind, event and occurrence (*`screen_view` #3 · reference #2*), parameter, reference value → run value. At most 200 rows, then *and N more: open the Compare page*.

**Appendix** (optional, off by default):
- Every event in order: number, device time, name, then each parameter's name, short name, logged `rawValue` and type.
- At most 2,000 events. Above that, the appendix stops with *Appendix limited to the first 2,000 of N events. Use Export CSV for all of them.*

**Redaction:**
- The same rules and the same `createRedactor` as the export dialog, one redactor for the whole report, so a value is replaced the same way in every section.
- It applies to the header (the device serial, the app id where it is an identifier), the appendix, and the comparison's values. Event names, finding messages and sequence names are kept.
- **On by default with every rule ticked**, unlike the export dialog, because a report is made to be shared. Switching it off shows a warning in the setup panel.
- The report's footer says *Redacted: gmp_app_id, uuid, …* with the replacement count, or *Not redacted: contains identifiers as logged* in the error tone.

**Header:**
- Title: *Analytics QA report*, then the run's name or the session's label.
- App identifier, app version and code, platform, device model, OS version, capture start and end (local time, with the zone), duration, events captured.
- *Generated* (local time, with the zone) and *Nexus Mobile* with the agent version.
- The **reviewer block**: verdict (*Approved*, *Changes needed*, *Needs review*, or not set; when not set the block is left out), reviewer name (≤ 120), notes (≤ 2,000, plain text, line breaks kept). Labelled *Reviewer's verdict*, with the reviewer's name, so nobody reads it as computed.
- The **disclaimer**, always, under the stat row: *From local device logs only. This report does not show that Google Analytics received, accepted or processed these events.*

## 3. Web: the report page

**Route:** `#/sessions/<id>/report` (`href.report(sessionId)`), in the *Sessions* nav section. Optional route parameters preselect a part: `?sequence=<id>` and `?against=<runId>`.

**Entry points** (a *Report…* button):
- the Session Timeline header;
- each *Saved runs* row;
- the Compare page (preselects that reference with `against`);
- the Sequences test panel (preselects that sequence).
- All are disabled while the session captures.

**Layout on screen:** two columns from 1280 px, one below.
- **Setup panel** (left, not printed):
  - *Sections*: *Sequences* (the app's sequences as checkboxes, at most 5), *Comparison* (only for a saved run whose app has another run: a select of the other runs, the baseline first), *Appendix: every event with its values*.
  - *Redaction*: the export dialog's rule checkboxes and its preview counts, reused, not copied.
  - *Reviewer*: verdict, name, notes. The reviewer name is remembered in the UI preferences (`reportReviewer`, ≤ 120); the verdict and notes are page state only, and a note under them says they are not saved.
  - *Print / Save as PDF*.
- **The report** (right): exactly what prints, at A4 / Letter width, in the light theme.

**Loading:** the events are read page by page as the Timeline does. While anything loads, *Print* is disabled and the report says what it is waiting for. A failed read shows the error and keeps *Print* disabled: a partial report is never printed.

**Print:**
- `window.print()`. Before it, `document.title` is set to the suggested file name, `<app>-<run or session label>-qa-report-<YYYY-MM-DD>` made file-safe with `fileSafe`, and restored after, since browsers use the title as the PDF's default name.
- `@media print` hides the masthead, the nav, the setup panel and every button.
- **Always light**: print uses the light theme's tokens whatever theme is on screen, including Windows 98 and dark. Status colours keep a text label, so a black-and-white print still reads.
- `@page` margins of 16 mm. Page numbers through `@page` margin boxes where the browser supports them; without them nothing breaks.
- `break-inside: avoid` on the stat row, the reviewer block, each event-name row and each sequence attempt; section headings stay with their first row (`break-after: avoid`).
- Long values wrap (`overflow-wrap: anywhere`); nothing is cut off at the page edge.

## Docs

- **README:**
  - A *QA report* section: what is in it, which findings it uses (frozen or current), the redaction default, the reviewer block, *not checkable* counted separately, the disclaimer, and how to save it as a PDF.
  - *Endpoints*: the new row.
  - *Limitations*: the print output varies slightly between browsers.
  - The M18 status line.
- **`docs/roadmap.md`:** a *Done in Milestone 18* entry; take the PDF report out of *Later, as needed*.
- **`docs/design-gaps.md`:** G6 is DONE (as a print page, with the reasons), update *Still open*.
- Historical milestone prompts stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*):
- Ask before installing anything, enabling Firebase debug mode, or any `devicectl` launch.
- **Never** stop, restart or write to the user's agent (port 4173, `~/.nexus-mobile`), and never start a second agent on that data directory. Test agents use port 4180 or 4181, with `NEXUS_MOBILE_DATA_DIR` set to a scratch folder.
- Use real device data only for device checks. Test fixtures are the redacted ones, or synthetic and labelled *SYNTHETIC*; events a test changes are labelled *DERIVED*.
- Loopback only.
- Record the current test count before starting (935 in 73 files after Milestone 17). All existing tests keep passing; list any test changed on purpose, and why.
- The browser pane is shared with the user.
- Do not commit until the user asks. Open a PR only when asked; merge only when asked.

## Tests and verification

**Unit (agent):**
- `GET /api/saved-runs/:id/findings`: a run's frozen QA, unchanged after the app's rules change; 404; a corrupted `qa_json` gives 500 `stored_run_invalid`.

**Unit (web, `buildReport`):**
- Grouping by name, the worst-status order, distinct findings with their counts, the row order.
- *Not checkable* counted on its own; an event whose only results are *not checkable* is not *no findings*.
- No output string of the model contains *pass rate*, *Ready* or *Launch* (a guard test).
- Frozen vs current QA: the right source line and revision.
- Sequences: attempts and step marks, *missing* not *waiting*, the unexpected-events summary, `stepCounts` with no attempt.
- Comparison: counts by kind, the 200-row cap and its note, the version banner.
- Appendix: off by default, the 2,000-event cap and its note.
- Redaction: one redactor across sections (the same serial gives the same replacement in the header and the appendix), the rules listed in order, *Not redacted* when off, the stored data unchanged.
- The reviewer block: left out when no verdict, the bounds, line breaks kept, text never parsed as HTML.
- The file name.

**Unit (web, other):**
- The route parser for `#/sessions/<id>/report` with and without `sequence` and `against`.
- `reportReviewer` in the preferences (bounded, survives an invalid value).
- The entry points disabled while capturing.

**Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web`. Report the bundle size against Milestone 17 (index chunk 411.92 kB, 116.70 kB gzip).

**Browser:** use the built UI and a test agent on 4180 with a scratch data dir, with sessions imported from the redacted fixtures (one saved as a run and made the baseline, a second saved as a run, a SYNTHETIC or DERIVED session with *fail*, *warning* and *not checkable* results, and a sequence with a failed attempt). At 1280×720, 1440×900 and 1920×1080, in light, dark and Windows 98 (Standard), check:
- every entry point and its preselection;
- each section on and off, redaction on and off with its warning, the reviewer block;
- loading and a failed read (the agent stopped mid-load): *Print* stays disabled.

**Print:** emulate print media (DevTools *Rendering*, or headless Chrome `--print-to-pdf` against the test agent) in light, dark and Windows 98, and save one PDF each to the scratch folder. Check: light colours in all three, nothing from the app chrome, no cut-off value, no row split across pages, the suggested file name. Never commit these PDFs.

No console errors or CSP violations.

## Devices (with you)

No new capture is needed.

**Real runs (read-only from your agent):**
- As in Milestones 13, 16 and 17, export with `GET` only the S21 runs `S21 2026.6.1 featured→watch A` and B, and `iPhone 2027.0.0 cowz farming A`. Use the token from `~/.nexus-mobile/agent-token`; never write or log it.
- Import them into the test agent and save them as runs (A as the S21 baseline). Re-create the Milestone 17 sequences there from `docs/roadmap.md` (*S21 featured → watch* with its background events ignored, *iPhone Cowz World start → plant*).
- With you, make two reports and save each as a PDF to the scratch folder:
  - S21 run B: QA, the sequence, and the comparison with A, redacted, with the appendix.
  - iPhone run A: QA and the sequence, redacted, no appendix.
- Record for each: the page count, the stat row, what the redaction replaced, and anything that printed badly.

**Afterwards:** the exports and the PDFs contain real device data. Never commit them, and delete the scratch folder (exports, PDFs and test database) when done.

## Deliverables

The work on `milestone-18-report`, the README, roadmap and design-gap updates, and a short report covering:
- what was built, and the report's sections as implemented;
- test changes and the bundle size;
- the print checks per theme and the two real reports;
- anything still open.

Commit only when asked.
