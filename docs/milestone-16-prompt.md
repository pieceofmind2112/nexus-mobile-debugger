# Milestone 16: Run comparison follow-ups

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–15 are merged (Milestone 15 is PR #24, `e02f1d9`).

Read first:
- `README.md`: *Saved events and saved runs* and *Endpoints*.
- `docs/roadmap.md`: *Done in Milestone 13* and *Later, as needed*.
- `docs/milestone-13-prompt.md`.

Then read the code:
- `packages/event-engine/src/compare.ts` and `packages/event-engine/test/m13-*.test.ts`.
- `packages/capture-agent/src/services/saved.ts`.
- `apps/web/src/features/saved/` (`ComparePage.tsx`, `SavedRunsPage.tsx`, `model.ts`).
- `apps/web/src/features/inspector/Inspector.tsx`.

Work on the branch `milestone-16-run-comparison`, started from `main`, and keep this brief there as `docs/milestone-16-prompt.md`.

## The problem

Milestone 13's sequence alignment fixed the shifted pairs, but the roadmap's *Later, as needed* still lists three gaps in run comparison, and one check is still missing:

1. **A moved event shows as two rows.** On the Galaxy S21, `watch_progress` was logged after two skip taps in one run and before them in the other. Alignment can't pair an event that moved past others, so the comparison shows one *missing* and one *added* `watch_progress` and never compares their parameters.
2. **No way to look at a pair.** A matched row links to each event in its own timeline, one at a time. To see why `watch_load` differs, you open two tabs and compare by eye.
3. **Only *Compare with baseline* in the UI.** The API compares any two runs of one app (`?against=`), but *Saved runs* offers only the baseline. Comparing two runs before choosing a baseline, or two later runs, means typing the URL.
4. **The version banner was never checked on a real new version.** Milestone 13 checked it on a DERIVED copy of a run. The iPhone app is now on 2027.1.0 (425), and the cowz farming baseline is on 2027.0.0 (423).

## Decisions (do not reopen them)

- **Moved events are paired as moved** (the user chose this on 2026-12-09), in sequence mode only. After the alignment, a *missing* and an *added* event with the same name are paired as one **moved** pair when they match closely enough. The rule is in section 1. A moved pair is compared parameter by parameter like a matched pair. Occurrence mode does not change and still gives exactly the Milestone 12 result.
- **The "two-session Timeline" is a pair Inspector on the Compare page** (the user chose this on 2026-12-09), not a new page. In the **Aligned** view, choosing a row opens a side panel with both events together: the baseline's and the run's, with the parameters that differ highlighted. No new route, no second Session Timeline.
- **Any two runs of one app can be compared from the UI.** The other run is called the **reference**; it is the app's baseline when the page is opened from *Compare with baseline*. The API keeps its shape: `?against=` is the reference, and the response key stays `baseline`.
- **Out of scope:**
  - Sequences (strict mode) and the PDF report.
  - Other vendors.
  - Anything waiting for Nexus Studio.
  - Comparing runs of different apps.
  - Storing comparisons (they are still computed on read).
  - Changes to the Session Timeline page itself.
- **No database migration** (the schema stays at 9) and **no new dependencies**. `PROTOCOL_VERSION` stays 1; the comparison result gets additive fields only. The rules format stays at version 2.
- **The UI rules still hold:**
  - Captured values render as text, never HTML.
  - Unknown types stay unknown, and raw values are never coerced.
  - `rawValue` is always on screen.
  - Raw and normalized stay together in the Payload tab (side by side or stacked, as Milestone 14 made them).
  - Search and filters change only what is shown.

## 1. Moved events (`packages/event-engine/src/compare.ts`)

**When it runs:** in sequence mode, after `alignBySequence` (or the `names_only` fallback) and before the differences are built. It never runs with `match: "occurrence"`.

**Candidates:** every pair of an unpaired baseline event and an unpaired run event with the same event name.

**Similarity:**
- Take the union of both events' **non-volatile** parameter names (by name, as the rest of the comparison does). *Equal* means a parameter with the same name and the same `rawValue` text on both sides.
- A candidate qualifies when **equal × 2 ≥ union size and the union is not empty**.
- A candidate also qualifies when its name has **exactly one** unpaired event on each side, whatever its parameters. A unique leftover is always the same event moved.

**Choosing pairs:** greedily, with no event used twice. Take candidates by:
1. most equal parameters;
2. then the smallest |offset difference| (offsets as in Milestone 13: time since each run's first event);
3. then the baseline event's order, then the run event's order (deterministic).

**In the result (all additive):**
- A new difference kind **`moved_event`** (label *moved event*), placed after *added event* in `DIFF_KINDS` and `KIND_ORDER`. `before` is the baseline's key (`watch_progress #2`) and `after` is the run's key. A moved pair's parameter, type and finding differences follow its `moved_event` row, as for a matched pair.
- `movedEvents`: the number of moved pairs. `matchedEvents` does not count them.
- An `aligned` row for a moved pair sits **at the run event's position** and has both ids and offsets, with `moved: true` and `movedFrom`: the position the baseline event would have had. That position is the row after the baseline's previous paired neighbour, the same rule the Aligned view uses to draw an unpaired event. Rows that are not moved have `moved: false` and `movedFrom: null`. Every event of both runs still appears in `aligned` exactly once.
- `RunDifference.position` for a moved pair is its row in `aligned`.

**Counts line and filters:** *moved event* becomes a kind like the others, so the kind filter, `countsText` and the Differences table pick it up.

## 2. Pair Inspector (`apps/web/src/features/saved/`)

**Opening it:**
- In the **Aligned** view, a row is selectable: click it, or use ↑ ↓ and Enter, as the Timeline list does. Selecting a row opens the **pair Inspector** in a side panel (`SplitView`, its own layout name `compare`, resizable as on the Timeline).
- In the **Differences** view, a row's event cell has an action *Inspect pair*. It switches to Aligned with that row selected.
- The selected row is page state and is not put in the URL.

**Header:**
- The event name, `baseline #2 → run #3` (or `moved from row 7`), and the *Run* and *Baseline* (or *Reference*) links to each event in its own timeline.
- An unpaired row (missing or added) shows its one event in the full Inspector, with a note that the other run has no partner.

**Parameter comparison (always shown first):**
- A table with one row per parameter name in either event and the columns *Parameter* | *Baseline* | *Run*. Each value is the `rawValue` text as stored, with its type under it when the two types differ.
- Rows whose value or type differs are highlighted in the tone of the matching difference kind. *volatile* and *version* notes appear as in the Differences table. A parameter only one side has shows *—* on the other side.
- Volatile rows stay in the table even when *Include volatile parameters* is off. They are muted and marked *volatile*, so the table shows the events as they are.
- Under the table, the pair's *finding added / resolved* rows.
- A *Only differing parameters* toggle filters the table.
- The table wraps at word boundaries, like Milestone 14's Table view.

**Both Inspectors:**
- Below the table, the existing `Inspector` for each event: side by side when the panel gives each one at least 400 px, otherwise a *Baseline / Run* switch that shows one.
- Each Inspector is the same component as on the Timeline, so its Payload and Metadata tabs work unchanged.

**Keyboard:** ↑ ↓ move the selection in the Aligned list while the panel is open, and Escape closes the panel.

**Size:** keep the Aligned list usable at 2,000 rows with the panel open. Measure it (Milestone 13 measured the list alone).

## 3. Compare any two runs

- **Saved runs** (`SavedRunsPage.tsx`): next to *Compare with baseline*, add a **Compare with…** menu on every run of an app with two or more runs. It lists the app's other runs, the baseline first and marked *baseline*, then newest first. Choosing one opens `href.compare(run, other)`. `compareBlocked` keeps its baseline wording for *Compare with baseline* only.
- **Compare page** (`ComparePage.tsx`):
  - When the reference is the app's baseline, the page is as today.
  - Otherwise the title reads *“Run B” vs “Run A”*, the intro reads *Reference: Run A (saved …), not this app's baseline*, and *Baseline* becomes *Reference* in the version banner, the Differences table's link, the Aligned view's column heading and the pair Inspector.
  - A **Swap** link opens `href.compare(reference, run)`.
  - The route keeps its shape.
- **Agent:** no change. `GET /api/saved-runs/:id/compare?against=` already accepts any run of the same app, and the README's *Endpoints* row says so in words.

## 4. Backward compatibility

- `match=occurrence` returns exactly what it returned in Milestone 15, with `movedEvents: 0` and `moved: false` / `movedFrom: null` on every aligned row.
- In sequence mode, a comparison that has no qualifying candidate (every Milestone 13 test fixture that has no same-name missing and added pair) gives the Milestone 13 result plus the new zero fields.
- Where Milestone 13 tests expected a missing and an added event with the same name, change them deliberately to the moved pair. List each changed test and why.
- Saved runs from Milestones 12–15 compare at once: nothing is stored.

## Docs

- **README:**
  - *Saved events and saved runs*: moved events (the rule and when it applies), the pair Inspector, *Compare with…* and the reference wording, *Swap*.
  - *Endpoints*: `against` is any run of the same app; `moved_event`, `movedEvents`, and `moved` / `movedFrom` on `aligned`.
  - The M16 status line.
- **`docs/roadmap.md`:**
  - A *Done in Milestone 16* entry.
  - Take the run comparison item out of *Later, as needed*.
  - Record the real version check (section *Devices*) under it.
- Historical milestone prompts stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*):
- Ask before installing anything, enabling Firebase debug mode, or any `devicectl` launch.
- **Never** stop, restart or write to the user's agent (port 4173, `~/.nexus-mobile`), and never start a second agent on that data directory. Test agents use port 4180 or 4181, with `NEXUS_MOBILE_DATA_DIR` set to a scratch folder.
- Use real device data only for device checks. Test fixtures are the redacted ones, or synthetic and labelled *SYNTHETIC*; events a test changes are labelled *DERIVED*.
- Loopback only.
- Record the current test count before starting. All existing tests keep passing, except those changed on purpose (section 4); list every changed test and why.
- The browser pane is shared with the user. Before any capture starts, check the Change device drawer: *Force-stop and relaunch* unticked unless the step says otherwise.
- Do not commit until the user asks. Open a PR only when asked; merge only when asked.

## Tests and verification

**Unit (event-engine):**
- The S21 `watch_progress` case. Rebuild it from the events of the redacted S21 fixture (`fixtures/android/`), with one event moved past two others in the run (DERIVED). Expected: one `moved_event` row and its parameter differences, no missing or added event of that name, and `movedEvents: 1`.
- Similarity: equal × 2 ≥ union qualifies and less does not. Volatile parameters are left out of the union.
- The unique-leftover rule: one unpaired event on each side pairs even with no equal parameters; two on each side don't, unless similar.
- Greedy order: most equal parameters, then offset, then order. The result is deterministic over repeated runs and input order.
- No pairing across names.
- The `names_only` fallback is followed by moved pairing.
- `aligned`: every event exactly once, and `movedFrom` is right.
- Occurrence mode: unchanged on every existing fixture pair.

**Unit (web):**
- The pair Inspector's parameter table model: union of names, highlights, volatile and version notes, *Only differing parameters*.
- The *Compare with…* list order.
- Reference wording (baseline or not) and the *Swap* target.
- Keyboard selection in the Aligned view.

**Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build:web`. Report the bundle size against Milestone 15.

**Browser:** built UI, a test agent on 4180 with a scratch data dir, sessions imported from the redacted fixtures. At 1280×720, 1440×900 and 1920×1080, light and dark, check:
- the moved row in both views;
- the pair Inspector for a matched, a moved, a missing and an added row;
- side-by-side Inspectors versus the switch at each size;
- ↑ ↓ and Escape;
- *Compare with…* a run that is not the baseline, the reference wording, and *Swap*;
- the 2,000-row Aligned list with the panel open (time to open and to move the selection).

No console errors or CSP violations.

## Devices (with you)

**Real runs (read-only from your agent):**
- As in Milestone 13, export with `GET` only the S21 baseline `S21 2026.6.1 featured→watch A` and the S21's second capture (26 events, 2026-12-08 12:50 local). Use the token from `~/.nexus-mobile/agent-token`; never write or log it.
- Import them into the test agent, save them as runs, and compare. Expected: `watch_progress` is one *moved event* where Milestone 13 had one missing and one added. Record the counts against Milestone 13's (9 differences, 25 matched, 31 volatile skipped).

**Real version check:**
- Export the iPhone baseline `iPhone 2027.0.0 cowz farming A` (`com.tactic.cfaplaypilot` 2027.0.0 (423)) the same way and import it into the test agent.
- With you, make one short iPhone 16 Pro capture **on the test agent**: stream only, nothing changed on the phone, the same path as the baseline (Cowz World start → character select → plant). Check its session reads 2027.1.0 (425) or later.
- Save it as a run, compare it with the imported baseline, and record:
  - the version banner text;
  - the *version*-marked rows (`build` and any other);
  - *Hide changes that follow the version*;
  - the pair Inspector on one version-linked row.

**Afterwards:** the exports contain raw device lines. Never commit them, and delete the scratch folder (exports and test database) when done.

## Deliverables

The work on `milestone-16-run-comparison`, the README and roadmap updates, and a short report covering:
- what was built and the moved-pair rule;
- test changes and the bundle size;
- the real-run and real-version results against Milestone 13;
- anything still open.

Commit only when asked.
