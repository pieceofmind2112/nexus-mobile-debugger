# Milestone 13: Better run comparison

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–12 are merged (Milestone 12 is PR #17, `fa67b5f`). Read `README.md` (*Saved events and saved runs*, *QA rules*, *Endpoints*, *Data, retention and deletion*), `docs/roadmap.md` (*Done in Milestone 12*, *Found in the Milestone 12 device checks*, *Later, as needed*) and `docs/milestone-12-prompt.md` first, then `packages/event-engine/src/compare.ts`, `packages/event-engine/test/m12-compare.test.ts`, `packages/capture-agent/src/services/saved.ts` and `apps/web/src/features/saved/`.

Milestone 12's comparison was checked on the Galaxy S21 and the iPhone 16 Pro on 2026-12-08. It works, but three things made its results hard to trust:

1. **One extra event shifts every later pair.** Events are matched by name and occurrence (1st `screen_view` with the 1st, 2nd with the 2nd). On the S21 the baseline's slower start logged one extra, unnamed `screen_view`; the comparison showed parameter changes on `screen_view` #2–#4 and a missing #5, 10 rows where one missing event was the truth.
2. **App values that change on every run show as changes.** The fixed volatile list misses the iPhone app's own `session_id` (a UUID per app session), `time` (load timings on `cdn_files_parsed` and `watch_load`) and `build`.
3. **A new app version is not named.** The iPhone app updated itself from 2027.0.0 (423) to 2027.1.0 (425) between two captures. The comparison showed `build` 423 → 425 on every matched event and said nothing about the version change.

Also: a matched row links only to the run's event, not to its partner in the baseline (the README says it links to both).

**Before anything else:** check that `main` contains PR #17 (`git merge-base --is-ancestor fa67b5f origin/main`) and whether the roadmap update on `claude/next-milestone-brief-356883` (the Milestone 12 device checks and findings) is merged. If it is not, ask the user before going on: this milestone's roadmap changes go on top of it. Work on the branch `milestone-13-run-comparison`, started from `main`, and keep this brief there as `docs/milestone-13-prompt.md`.

## Decisions already made (do not reopen them)

- **Sequence alignment is the default.** Events are paired by a diff of the two runs' event sequences (a longest common subsequence on event names, in device-time order), so an extra or missing event is one row and the events after it stay paired. Milestone 12's occurrence matching stays available as an option (`match=occurrence`) and gives exactly the Milestone 12 result.
- **Ties are broken by parameters, then by time.** When several pairings match the same number of events, the one whose pairs share more parameter values wins, then the one whose pairs are closer in time since each run's first event. This is what puts the S21's unnamed `screen_view` on the *missing* side instead of shifting the named ones.
- **Per-app volatile parameters live in the app's QA rule set**: a new optional `comparison.volatileParameters` list in the `nexus-mobile.rules` file, **format version 2**. They add to the built-in list, which stays. Version 1 files and stored rule sets are still read.
- **The volatile list is not frozen.** Comparisons are computed when read and never stored. A comparison uses the app's current list, and the result says which list and which rules revision it used. Frozen QA findings stay frozen, as in Milestone 12.
- **Different app versions:** a banner on the comparison names both versions, and value changes that follow the version (`build` 423 → 425 when the version codes are 423 and 425) are marked as such. An **Aligned** view on the comparison page shows both runs' events in two columns, paired as the alignment paired them.
- **Both links on every matched row:** the run's event and the baseline's event, each in its own timeline.
- **No database migration** (the schema stays at 9), **no new dependencies** (write the alignment yourself), **no WebSocket protocol bump** (`PROTOCOL_VERSION` stays 1). The session export's format number does not change; its `qa` section can now carry a version 2 rule set.
- **Out of scope:** Sequences (strict mode), the PDF report, a two-session Timeline, comparing two runs where neither is the baseline (the API already allows any two runs of one app; the UI still offers *Compare with baseline* only), other vendors, and the other Milestone 12 findings (phantom capture, 404s at capture start, Change device drawer, Live hero card, nav counts across tabs, "1 rejected events"). List those as follow-ups.
- **UI rules from M2–M12 still hold:** captured values render as text, never HTML; unknown types stay unknown; raw values are never coerced; raw and normalized stay side by side; search and filters change only what is shown.

## 1. Alignment (`event-engine/src/compare.ts`, pure and shared)

Input as in Milestone 12: both runs' events sorted with `compareEventOrder`, their frozen findings, plus the volatile list (built-in and the app's) and both sessions' app versions.

- **`match: "sequence"`** (default): a dynamic-programming alignment of the baseline (rows) against the run (columns). Two events can pair only if their event names are equal. Among all alignments, choose lexicographically:
  1. the most pairs;
  2. then the highest total parameter similarity: for each pair, the number of non-volatile parameters with the same name and the same `rawValue` (exact text, as stored);
  3. then the smallest total |offset difference|, where an event's offset is its time since its run's first event (as Milestone 12's ordering already computes);
  4. then a fixed rule so the result is deterministic (on a full tie, prefer a pair, then leaving the baseline's event unpaired).
- **Size cap:** when `baselineEvents × runEvents` is over 4,000,000 (for example 2,000 × 2,000), fall back to a plain LCS on names (Myers' O((N+M)D) diff, no tie-breaking by parameters), and say so in the result (`alignment.method: "names_only"`). Measure the time of a comparison at the cap in a test and report it; it must stay well under a second on this Mac.
- **`match: "occurrence"`:** today's code path, unchanged.
- The pairs found by either method feed the existing difference rules unchanged: missing/added event, missing/added parameter, changed value, changed type, finding added/resolved, volatile skipping.
- **Volatile:** a parameter is volatile if its name or short name is in the built-in list or in the app's `comparison.volatileParameters` (exact, case-sensitive). Volatile parameters are left out of the similarity score as well as skipped as in Milestone 12.
- **Version-linked changes:** when the two sessions' `app_version` or `app_version_code` differ, a *changed value* whose before text equals the baseline's version name (or code) and whose after text equals the run's version name (or code, the same field) is marked `versionLinked: true`. It is still listed (not skipped) and counted separately.
- **Order of the list:** in sequence mode, by position in the alignment, so a missing event appears where it fell in the sequence; then kind, then parameter. Occurrence mode keeps Milestone 12's order.

**Result additions** (`RunComparisonSchema`, all additive):

- `match: "sequence" | "occurrence"`, `alignment: { method: "sequence" | "names_only" | "occurrence" }`.
- `aligned`: one entry per alignment row: `{ position, eventName, baselineEventId | null, runEventId | null, baselineOccurrence | null, runOccurrence | null, baselineOffsetMs | null, runOffsetMs | null, differences }` (differences: how many listed rows that pair has under the current options). Event names only: no parameter value.
- `versions: { baseline: { version, versionCode }, run: { version, versionCode }, differ }` (each nullable, as the session stores them).
- `volatileParameters: { builtIn: string[], app: string[], ruleSetRevision: number | null }`.
- `versionLinked`: the number of version-linked rows.
- Each `RunDifference` adds `baselineOccurrence` and `runOccurrence` (nullable), `position` (its alignment row, null in occurrence mode) and `versionLinked`. `key` and `occurrence` keep their Milestone 12 meaning: the run's occurrence for matched and added events, the baseline's for missing events.

## 2. Rules format version 2

- `nexus-mobile.rules` `formatVersion: 2` = version 1 plus an optional, strict section:

  ```jsonc
  "comparison": {
    "volatileParameters": ["session_id", "time", "build"]   // names or short names, at most 100, unique, each as the rules' parameter names
  }
  ```

- `checkRuleSet` accepts versions 1 and 2. A version 1 rule set is upgraded in memory (formatVersion 2, no `comparison`). Everything written from now on is version 2: defaults, saves, the rules file export, the `qa` section of a session export, and a saved run's frozen QA.
- Stored rule sets are **not** rewritten by a migration; a version 1 row is read as above and becomes version 2 at its next save. Its revision does not change on read.
- `SessionQaSchema` (`export-format.ts`): `rulesFormatVersion` 1 or 2. Saved runs from Milestone 12 (frozen QA with version 1 rules) keep validating on every read. Session exports written before Milestone 13 still import.
- QA evaluation ignores the `comparison` section: findings do not change.
- **Rules page:** the side panel lists the comparison's volatile parameters (built-in and the app's) with a short note on what they do. The editor validates the new section like the others.
- Not backwards: a Milestone 12 agent refuses a version 2 rules file or a session export that carries one. Say so in the README's *Upgrade*.

## 3. Agent API

- `GET /api/saved-runs/:id/compare?against=<runId>&volatile=ignore|include&match=sequence|occurrence` (default `sequence`). Same errors as Milestone 12, plus 400 for an unknown `match`. The service reads the app's current rule set (stored or default) for the volatile list, and the two sessions' versions.
- `GET/PUT /api/rules/:app`: unchanged shapes; they read and return version 2 rule sets (a stored version 1 set is returned upgraded, with its stored revision).
- No new log codes. The application log still records no captured value, event name or run name.

## 4. Web UI (`#/runs/<run>/compare/<baseline>`)

- **Version banner** (above the differences) when `versions.differ`: "Different app versions: baseline 2027.0.0 (423), this run 2027.1.0 (425)." and, when there are any, "N changes follow the version (marked *version*)." A missing version says *unknown*. Version-linked rows carry a small *version* note under their kind, like *volatile*, and the counts line says how many. A **Hide changes that follow the version** toggle (shown only when there are some) changes what is shown, not the result.
- **Matching option:** a *Match events by* control: **Sequence** (default) / **Occurrence**, next to *Include volatile parameters*. The explanatory note describes the chosen method (and the size cap fallback when `alignment.method` is `names_only`) and lists the volatile parameters, built-in and the app's, with the rules revision and a link to the app's Rules page.
- **Two links per row:** the Event cell shows the key and, for a matched pair whose occurrences differ, "baseline #3". Each row has a **Run** and a **Baseline** link (whichever events exist) to the event in that run's timeline.
- **Treat as volatile:** on a *changed value* or *changed type* row of a parameter that is not volatile, an action **Treat as volatile…** opens the app's Rules page with the parameter added to the draft's `comparison.volatileParameters`, nothing saved until **Save** (the same pattern as *Start a rule from this event…*). After saving, going back recomputes the comparison.
- **Views:** **Differences** (the Milestone 12 table) and **Aligned**: two columns, baseline and run, one line per alignment row: event name, occurrence and offset (`+12.4 s`) on each side, a gap on the side that has no event, and a marker in the middle (`=` no differences, `≠ 3` differences, `−` missing, `+` added). Each side links to its event. A **Only rows with differences** filter. Keep it usable at 2,000 rows (measure it; window the list if it is slow).
- The route keeps its shape; the view, match method and toggles are page state (not in the URL), as the volatile toggle is today.

## 5. Backward compatibility

- **Runs saved in Milestone 12** compare with the new rules at once: nothing about a comparison is stored, and their frozen QA (version 1 rules) still validates. Their *finding added/resolved* rows can change only because pairs change, not because findings change.
- `match=occurrence` returns, for the same runs and options, exactly the Milestone 12 differences, in the same order, with the new fields added. The Milestone 12 comparison tests keep passing with `match: "occurrence"` set explicitly; change nothing else in them, and list each changed test.
- A client that does not send `match` now gets sequence alignment. The web UI is the only client and ships with the agent.

## Docs

- **README:** in *Saved events and saved runs*, how sequence alignment pairs events (with the tie-breaks and the size cap), the *Occurrence* option, per-app volatile parameters and where to set them, the version banner and version-linked changes, the Aligned view, both links per row (fixing the current wording). In *QA rules*, the format version 2 and the `comparison` section. *Endpoints*: the `match` parameter and the new result fields. *Upgrade*: rules files and session exports written now need Milestone 13 to be read. The M13 status line.
- **`docs/roadmap.md`:** *Done in Milestone 13*; take the run comparison item out of *Later, as needed* (leave a two-session Timeline there if it is still wanted); in *Found in the Milestone 12 device checks*, mark the comparison finding as done and leave the others.
- Historical docs stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*):

- Ask before installing anything, enabling Firebase debug mode, or any `devicectl` launch.
- **Never** stop, restart or write to the user's agent (port 4173, `~/.nexus-mobile`), and never start a second agent on that data directory. Test agents use port 4180 or 4181 with `NEXUS_MOBILE_DATA_DIR` set to a scratch folder.
- Real device data only for device checks. Test fixtures are the redacted ones, or synthetic and labelled *SYNTHETIC* (events changed by a test: *DERIVED*, as in `m12-compare.test.ts`). Loopback only.
- Record the current test count before starting; all existing tests keep passing. List every changed test and why.
- Do not commit until the user asks. Open a PR only when asked; merge only when asked.

## Tests and verification

- **Unit (event-engine):**
  - the S21 shift case rebuilt from the redacted fixtures (DERIVED: one unnamed `screen_view` and two `user_engagement` inserted near the start of the baseline): sequence mode gives exactly those 3 missing events and no parameter changes on the later `screen_view`s; occurrence mode reproduces the shifted rows;
  - one event added in the middle, one removed, a swapped pair, a repeated block (`screen_view, user_engagement` × 3 with one block missing), empty runs on either side;
  - tie-breaks: parameter similarity picks the right `screen_view`; then the offset; then the fixed rule (deterministic over repeated runs and input order);
  - the size cap falls back to `names_only` and still gives a maximal pairing; the time at the cap;
  - per-app volatile parameters: skipped and counted like the built-in ones, by name and by short name, left out of the similarity score; `include` lists them;
  - version-linked marking (name and code, mixed, one side unknown, values that only look alike are not marked);
  - `match: "occurrence"` equals the Milestone 12 output on every existing fixture pair;
  - `aligned` rows: every event of both runs appears exactly once, in order, with the right counts.
- **Unit (rules and export):** version 1 and version 2 rule files and stored rows; the `comparison` section's validation (unknown key, duplicates, too many, empty name); an M12 frozen QA (version 1 rules) still validates; an M12 session export with `qa` still imports; a new export round-trips.
- **Agent:** the compare endpoint with `match`, with an app rule set that has a volatile list, with no stored rules, and with two sessions of different app versions; 400 on a bad `match`.
- **Web:** the model functions (banner text, aligned rows, filters, the link targets of both sides, the draft change of *Treat as volatile…*), route parsing unchanged.
- **Checks:** `pnpm typecheck`, `pnpm lint` (oxlint `--deny-warnings`), `pnpm test`, `pnpm build:web`; report the bundle size against Milestone 12.
- **Browser** (built UI, test agent on port 4180 with a scratch data dir, sessions imported from the redacted fixtures): compare in both match modes, the Aligned view, both links, *Treat as volatile…* → Save → back, the version banner (DERIVED sessions with other versions). No console errors or CSP violations.
- **Real runs (approved by the user, read-only):** with the user's agent left as it is, read only with `GET` requests (the token from `~/.nexus-mobile/agent-token`, never written or logged):
  - export (`GET /api/sessions/:id/export`) the sessions of `S21 2026.6.1 featured→watch A` (baseline, `com.chickfila.play`) and the S21's second capture (26 events, started 2026-12-08 12:50 local), and of `iPhone 2027.0.0 cowz farming A` (baseline, `com.tactic.cfaplaypilot`) and the iPhone's 18-event menu-navigation capture (13:21 local);
  - save the exports in the scratch folder only, import them into the test agent, save them as runs there, make the baselines, and compare in both modes. On the S21 the expected result is 3 missing events at the start (the unnamed `screen_view` and two `user_engagement`) instead of the shifted `screen_view` rows; record the counts against the Milestone 12 numbers (17 differences, 26 matched, 30 volatile skipped). On the iPhone, add `session_id` and `time` to the app's volatile list in the test agent and record what is left;
  - the exports contain raw device lines: never commit them, and delete the scratch folder (exports and test database) when done.
  - The iPhone's 2027.1.0 capture was deleted in Milestone 12, so these real runs are all one app version per app. If the user wants a real version check, they make a new short iPhone capture (stream only, nothing changed on the phone) on their agent; ask first.

## Deliverables

The work on `milestone-13-run-comparison`, the README and roadmap updates, and a short report: what was built, the alignment rules and the cap, the rules format change, test changes, bundle size, the real-run results against Milestone 12, follow-ups (the other Milestone 12 findings), anything still open. Commit only when asked.
