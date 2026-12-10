# Milestone 20: The QA pass report

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–19 are merged (M19, richer sequence checks: PR #31, `07060a7`).

Read first:
- `docs/milestone-18-prompt.md`: the one-capture QA report. This milestone builds on it, and everything it settled still holds unless this brief says otherwise.
- `docs/milestone-19-prompt.md`: sequence near misses and their redaction in the report.
- `README.md`: *QA report*, *Saved events and saved runs*, *Sequences*, *Export and import* (the redaction rules) and *Endpoints*.
- `docs/roadmap.md`: *Done in Milestone 18*, *Done in Milestone 19* (the device check's last bullet), *Later, as needed*.

Then read the code:
- `apps/web/src/features/report/`:
  - `model.ts`: `buildReport`, `sequenceBlock`, `eventsByName`, `printState`, `reportFileName`, `comparisonChoices`;
  - `ReportPage.tsx`: loading, the setup panel and print;
  - `ReportDocument.tsx`: the printed sections;
  - `ReportLink.tsx`: the entry-point button.
- `apps/web/src/app/route.ts` (the `report` route and `href.report`).
- `apps/web/src/features/saved/SavedRunsPage.tsx` and `apps/web/src/features/sessions/SessionHistory.tsx`: the two lists that get a selection.
- `apps/web/src/features/live/Workbench.tsx` (the stream card header and `StreamTabs`) for the layout fix.
- `packages/event-engine/src/redact.ts` (`createRedactor`).

Work on the branch `milestone-20-pass-report`, started from `main`, and keep this brief there as `docs/milestone-20-prompt.md`.

## The problem

A QA pass is rarely one capture. A release is usually checked on an Android phone and an iPhone, sometimes on two builds, and the M18 report covers one capture. To hand over a whole pass, the tester prints several reports and the reader has to put them side by side. Nothing shows the questions that span captures:
- Did the iPhone log the same events as the S21?
- Did the journey's sequence pass on both?
- Which finding shows up everywhere, and which on one device only?

## Decisions

The user chose this milestone on 2026-12-09, and chose to fold in the Live tab layout fix (section 0).

Choices made while writing this brief. The user has not reviewed them yet: **show them to the user before you start, and change the brief if they disagree.**

- **One pass report over 2–6 captures.** A capture is a saved run or a stopped stored session, as in M18. The captures may be from different apps (the Android and iOS apps have different identifiers) and different builds.
- **Nothing is stored. The URL carries the selection.** As in M18, the report is built from what is stored each time it is opened. The pass name, verdict and notes are page state. The reviewer name keeps using the remembered `reportReviewer`. There is no new table and no migration.
- **A summary first, then one section per capture.** The summary compares the captures. Each capture's section is the M18 report body for that capture, made by the same `buildReport`. The M18 single report does not change.
- **One reviewer block for the whole pass.** There is no per-capture verdict. The tool computes no verdict, pass rate or launch wording, as in M18.
- **One redactor for the whole report.** The same value gets the same replacement in every capture's section and in the summary.
- **Cross-capture tables compare event names, statuses and counts, never values.** Values stay in each capture's own section, its comparison and its appendix.

Out of scope:
- Storing passes, or a pass list page.
- Comparing values between captures of different apps (the run comparison stays within one app, as today).
- Freezing sequence results into a saved run.
- A PDF writer, server-side rendering, other vendors, and anything waiting for Nexus Studio.
- Changes to QA rules, comparison or sequence walking. The report only presents their results.

Other constraints:
- **No agent change, no database migration, no new dependency.** Every part a pass needs is already served: sessions, events, `/api/saved-runs/:id/findings`, `/api/sessions/:id/findings`, `/api/sequences/:id/test` and `/api/saved-runs/:id/compare`. If you find you need an endpoint, stop and ask.
- `PROTOCOL_VERSION` stays 1. The rules format stays at version 2, the sequence format at version 2, and the session export format is unchanged.
- **The UI rules still hold**, in print too:
  - Captured values render as text, never HTML.
  - Values are never coerced: the logged `rawValue` is printed.
  - `rawValue` is shown wherever a value is shown.
  - Redaction covers every value in the report, near misses included.
- The CSP is unchanged. Printing uses `window.print()` only.

## 0. Fix: the Live tab bar overlap

At about 1440 px, the *Sequence* tab's progress label (*6/7 (steps done in the latest attempt)*) runs under the *Freeze view* button in the stream card header (`Workbench.tsx`, `StreamTabs`). It was seen in the M19 device check and comes from M17.

- The tabs must never overlap the button at any width from 1024 px.
- The long explanation in brackets moves into the tab's `title` or a visually-hidden span, so screen readers still hear it.
- The visible label stays short (*Sequence 6/7*), and the tab truncates with an ellipsis before it overlaps.
- Check light, dark and Windows 98 at 1024, 1280, 1440 and 1920 px with a long sequence name selected.

## 1. The pass model (`apps/web/src/features/report/pass.ts`)

`buildPassReport(input): PassReportModel` is pure and tested. It calls `buildReport` once per capture, with the shared redactor, and adds the cross-capture parts. The page only renders it.

**Input:**
- the pass name (≤ 120 characters; default *QA pass*);
- the captures in order, each with what M18's `ReportInput` takes: the session and its run, its events, its QA (frozen or current), its chosen sequence results and its optional comparison;
- the options: the sections, the redaction choice and the reviewer block.

**Limits:**
- `MAX_PASS_CAPTURES = 6`, and at least 2. One capture is the M18 report.
- A capture listed twice is refused.
- Sequences: at most 5 per capture, as M18.
- Appendix: at most 2,000 events per capture and 6,000 in the whole report. Past that, the appendix stops with M18's note, naming the capture.

**Summary page:**
- **The pass header:**
  - the pass name;
  - the apps, builds and platforms covered (*com.chickfila.play 2026.6.1 (422) · Android · com.tactic.cfaplaypilot 2027.0.0 · iOS*);
  - the earliest start and latest end, local time with the zone;
  - *Generated*, and *Nexus Mobile* with the agent version;
  - the reviewer block and the disclaimer, as in M18.
- **The captures table:** one row per capture. Columns:
  - the label (run name or session label);
  - device model and OS;
  - app version and code;
  - events captured;
  - *Fail*, *Warning* and *Not checkable* counts, each on its own;
  - sequences (*attempts passed 2 · failed 1*);
  - differences, when a comparison is on (*9 against "Run A"*);
  - the QA source (*frozen, rules rev 3* or *current rules rev 4*).

  Each row links to that capture's section: an in-page anchor on screen, and the section's first page number in print where the browser supports it.
- **Event coverage:** one row per event name logged in any capture, and one column per capture. Each cell holds that capture's count and worst status, with a text label (*3 · fail*), or *not logged*.
  - Rows are ordered so the gaps come first: names missing from at least one capture, then names whose worst status differs between captures, then the rest, by name.
  - When the captures span more than one app identifier, a note says that event names are compared across apps as logged.
- **Recurring findings:** each distinct finding (path and message, as in M18's grouping) that occurs in two or more captures, with the number of captures and events. Findings that occur in one capture only are left to that capture's section, and the summary says how many there are.
- **Sequences across captures:** shown only when two or more captures are tested against a sequence with the same name. One row per sequence name, one column per capture: *passed*, *failed (step 3 missing)*, *no attempt*, or *not tested*.
  - The match is by name, because each app has its own copy of a sequence.
  - The table says it matches sequences by name.

**Each capture's section:** M18's report body for that capture:
- its own header (without the reviewer block or the disclaimer, which are on the summary);
- its stat row;
- events by name;
- its sequences;
- its comparison;
- its appendix.

It reuses `ReportDocument`'s section components, split out where needed, not copied.

**Redaction:** one `createRedactor` for the whole pass, applied as in M18 and M19. That covers the headers (device serials and app identifiers where they are identifiers), each comparison's values, near misses and every appendix.
- The summary's captures table shows device models, not serials.
- The footer lists the rules applied and the total replacements, once for the pass.

**Guard tests:** no output string of the model contains *pass rate*, *Ready* or *Launch*. (*QA pass* is the pass's name, not a rate; the test must allow it.)

## 2. Web: the pass report page

**Route:** `#/reports/pass?s=<id>,<id>…&name=<text>` (`href.passReport(sessionIds, opts)`), in the *Sessions* nav section.
- The session ids are kept in order. Duplicates and ids beyond 6 are dropped, with a notice.
- An optional `sequence=<id>` (repeatable) preselects sequences. Each preselected sequence goes on every capture whose app it belongs to.
- An unknown or still-capturing session shows its error in its row and blocks *Print*. The rest of the page still loads.

**Entry points:**
- **Saved runs:** a checkbox on each row and a *Pass report…* button that opens the page with the checked runs. Disabled with fewer than 2 checked, and with a title saying why.
- **Sessions (`SessionHistory`):** the same, for stored sessions. A capture still running cannot be checked (*Stop the capture to make a report*, M18's wording).
- **The M18 report page:** an *Add captures…* button opens the pass report with this capture first.

**Layout:** as M18. A setup panel on the left (not printed) and the report on the right, at A4 / Letter width in the light theme. Two columns from 1280 px, one below.

**The setup panel:**
- *Pass name*.
- *Captures*: the list in order, with ↑ ↓ to reorder, × to remove, and *Add capture…* (a picker over stored sessions, runs first, then the newest).
- Per capture, collapsed by default: its sequences (that app's sequences as checkboxes, at most 5), its comparison (saved runs only, M18's choices), and *Appendix*.
- *Redaction*: M18's block, reused. On by default with every rule ticked.
- *Reviewer*: M18's block, reused.
- *Print / Save as PDF*.

**Loading:**
- Each capture loads its parts as M18 does. The captures load at most 2 at a time, so a 6-capture pass does not flood the agent.
- *Print* is disabled until every part of every capture has loaded. The report says what it is waiting for, per capture (`printState` across all parts).
- A failed read keeps *Print* disabled: a partial pass is never printed.

**Print:**
- M18's print rules, plus each capture's section starts on a new page (`break-before: page`).
- The summary's tables repeat their header row across pages.
- The coverage table gets narrower columns as captures are added. Above 4 captures its event-name column wraps, and the cells stay one line.
- The suggested file name is `<pass name>-<YYYY-MM-DD>` made file-safe with `fileSafe` (`qa-pass-2026-12-10`).

## Docs

- **README:**
  - *QA report* gets a *Pass report* part: what it covers, the 2–6 limit, the summary tables, name-based sequence matching, the redaction default, and that nothing is stored.
  - The M20 status line.
- **`docs/roadmap.md`:**
  - A *Done in Milestone 20* entry.
  - The overlap note in M19's device check marked *Fixed in Milestone 20*.
  - Take reports over several captures out of any *later* list.
- **`docs/design-gaps.md`:** update *Still open* if it mentions multi-capture reports.
- Historical milestone prompts stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*):
- Ask before installing anything, enabling Firebase debug mode, or any `devicectl` launch.
- **Never** stop, restart or write to the user's agent (port 4173, `~/.nexus-mobile`), and never start a second agent on that data directory. Test agents use port 4180 or 4181, with `NEXUS_MOBILE_DATA_DIR` set to a scratch folder.
- Use real device data only for device checks. Test fixtures are the redacted ones, or synthetic and labelled *SYNTHETIC*; events a test changes are labelled *DERIVED*.
- Loopback only.
- Record the current test count and the bundle size (`pnpm build:web`, index chunk and gzip) on `main` before starting. All existing tests keep passing; list any test changed on purpose, and why. The M18 report tests must pass unchanged.
- The browser pane is shared with the user.
- Do not commit until the user asks. Open a PR only when asked; merge only when asked.

## Tests and verification

**Unit (web, `buildPassReport`):**
- The 2–6 limits and the refused duplicate.
- The captures table: counts per capture, *not checkable* on its own, the QA source line, differences only with a comparison on.
- Event coverage:
  - *not logged* cells;
  - the row order (gaps, then differing statuses, then the rest);
  - the cross-app note only when the app identifiers differ.
- Recurring findings:
  - grouped by path and message;
  - only those in 2 or more captures;
  - the count of findings that occur in one capture only.
- Sequences across captures: matched by name; *not tested* where a capture's app has no sequence of that name; left out when fewer than two captures share a name.
- Each capture's section equals what `buildReport` gives for that capture alone, with the same options.
- Redaction:
  - one redactor across captures (the same serial gets the same replacement in two captures' headers);
  - the summary shows no serial;
  - one footer for the pass;
  - stored data unchanged.
- The appendix caps: 2,000 per capture, 6,000 in total, and the notes that name the capture.
- The guard test (no *pass rate*, *Ready* or *Launch*, while *QA pass* is allowed).
- The file name.

**Unit (web, other):**
- The route parser:
  - order kept, duplicates dropped, the cap at 6;
  - `name`, repeated `sequence`;
  - fewer than 2 ids.
- The selection on *Saved runs* and *Sessions*: the button disabled below 2, a running capture not checkable.
- The Live tab label: short visible text, the full text in the accessible name.

**Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web`, with the bundle size against `main`.

**Browser:** use the built UI and a test agent on 4180 with a scratch data dir. Import sessions from the redacted fixtures:
- two S21 runs (one made the baseline);
- the iPhone fixture as a run;
- a SYNTHETIC or DERIVED session with *fail*, *warning* and *not checkable* results and an event name the others do not log;
- a sequence with the same name on both apps, failing on one.

At 1280×720, 1440×900 and 1920×1080, in light, dark and Windows 98 (Standard), check:
- every entry point and its preselection;
- reordering, adding and removing captures;
- each section on and off per capture;
- redaction on and off;
- a capture that fails to load (the agent stopped mid-load): *Print* stays disabled;
- 6 captures, with the coverage table still readable.

Then check the Live tab bar fix at the widths in section 0.

**Print:** headless Chrome (`Page.printToPDF`) against the test agent, from light, dark and Windows 98. Save the PDFs to the scratch folder. Check:
- light colours in all three, and no app chrome;
- each capture starting on a new page;
- table headers repeated across pages;
- no cut-off value and no row split across pages.

Never commit these PDFs. No console errors or CSP violations.

## Devices (with the user)

No new capture is needed.

**Real runs (read-only from the user's agent):**
- As in Milestones 13 and 16–18, export with `GET` only the runs `S21 2026.6.1 featured→watch A` and B, and `iPhone 2027.0.0 cowz farming A`. Use the token from `~/.nexus-mobile/agent-token`; never write or log it.
- Import them into the test agent and save them as runs (A as the S21 baseline). Re-create the Milestone 17 sequences there from `docs/roadmap.md`.
- With the user, make one pass report over the three runs:
  - the S21 sequence on both S21 runs;
  - B compared with A;
  - redacted, with no appendix.

  Save it as a PDF to the scratch folder.
- Record:
  - the page count;
  - the captures table;
  - the coverage gaps between the S21 and the iPhone;
  - the recurring findings;
  - what redaction replaced;
  - anything that printed badly.

**Afterwards:** the exports and the PDF contain real device data. Never commit them, and delete the scratch folder (exports, PDFs and test database) when done.

## Deliverables

The work on `milestone-20-pass-report`, the README, roadmap and design-gap updates, and a short report covering:
- what was built, and the pass report's sections as implemented;
- the Live tab bar fix;
- test changes and the bundle size;
- the print checks per theme and the real pass report;
- anything still open.

Commit only when asked.
