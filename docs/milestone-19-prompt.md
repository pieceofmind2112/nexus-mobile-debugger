# Milestone 19: Richer sequence checks

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–18 are merged (M18, the QA report: PR #30, `914aafa`).

Read first:
- `docs/milestone-17-prompt.md` (sequences: the format, the walking rules, the page, Live tracking).
- `docs/milestone-18-prompt.md` (the QA report's sequence block and its redactor).
- `README.md`: *Sequences*.

Then read the code:
- `packages/event-engine/src/sequences.ts` (format, `conditionHolds`, `evaluateSequence`).
- `packages/event-engine/src/qa/rules.ts` and `qa/evaluate.ts`: `compileNamePattern`, the pattern cache and the input cap, which the new *pattern* check copies.
- `packages/capture-agent/src/services/sequences.ts` (every read and write goes through `checkSequence`).
- `apps/web/src/features/sequences/` (`model.ts`, `SequencesPage.tsx`, `SequenceResult.tsx`), `apps/web/src/features/live/LiveSequence.tsx` and `apps/web/src/features/report/model.ts`.

Work on the branch `milestone-19-sequence-checks`, started from `main`, and keep this brief there as `docs/milestone-19-prompt.md`.

## The problem

A sequence step can only say "this parameter is present" or "its logged text equals this". Real journeys need more: `value` above zero, `currency` one of a few codes, `firebase_screen` starting with `menu_`, no `coupon` on a full-price purchase, and the same `item_id` from `view_item` through `purchase`. And when a step is *missing*, the result does not say why. Usually the event was logged with the right name but a wrong value. The tester then has to open the capture and hunt for it.

## Decisions (do not reopen them)

The user made these choices on 2026-12-09:

- **New checks:** *absent*, *not equal*, *contains*, *one of a list*, *pattern* (regular expression) and *number comparisons* (>, ≥, <, ≤, =, between). *present* and *equals* stay.
- **Cross-step:** a condition can require the same value as a parameter of an earlier step's event in the same attempt.
- **Near misses:** a step that is missing gets an explanation. The result lists the events with the step's name that failed a condition, which condition failed, and the logged value. The Sequences page, the Live tab and the QA report show them.

Choices made while writing this brief:

- **The sequence format goes to version 2.** It still reads version 1 files and stored rows, and upgrades them on read. It always writes version 2. No database migration: a stored v1 row stays v1 until it is saved again. So rolling back to M18 keeps every sequence that was not edited.
- **Value checks need the parameter.** Every check except *absent* fails when the parameter is not logged, *not equal* included. "Not logged, or logged with another value" is *absent* or *not equal*, and two conditions on one step cannot express "or". This keeps each condition's meaning obvious.
- **More than one condition per parameter** is allowed (e.g. *contains* `menu_` and *not equal* `menu_debug`). Only an identical condition twice is refused.
- **Numbers are compared as decimal text, exactly.** Nothing is converted to a float. So `2185519229979490812` (a logged `ga_screen_id`) compares correctly, and the logged `rawValue` is still what is shown.
- **Near misses also show on *waiting* steps** in the Live tab. There they answer "I did it, why didn't it tick?" while the capture is still running.

Out of scope:
- "Or" between conditions, and conditions on `items` contents.
- Reports over several captures, and freezing sequence or comparison results into a saved run.
- Changes to the walking rules, beyond what a step matches.
- Other vendors, and anything waiting for Nexus Studio.

Other constraints:
- **No database migration. No new dependency.** `PROTOCOL_VERSION` stays 1; the result gets additive fields. The rules format stays at version 2.
- **The UI rules still hold**, in print too:
  - Captured values render as text, never HTML.
  - Values are never coerced: checks read the logged `rawValue` text.
  - `rawValue` is shown wherever a value is shown.
  - Redaction applies to near-miss values in the report.

## 1. The format (`packages/event-engine/src/sequences.ts`)

`SEQUENCE_FORMAT_VERSION` becomes 2. In version 2 every condition has a `check`:

```ts
type Condition =
  | { parameter; check: "present" }
  | { parameter; check: "absent" }
  | { parameter; check: "equals" | "not_equals"; value: string; ignoreCase?: boolean }          // value ≤ 1000, may be ""
  | { parameter; check: "contains"; value: string; ignoreCase?: boolean }                       // value 1–1000
  | { parameter; check: "one_of"; values: string[]; ignoreCase?: boolean }                      // 1–100 values, ≤ 1000 each, no duplicates
  | { parameter; check: "pattern"; pattern: string; ignoreCase?: boolean }                      // 1–200, must compile
  | { parameter; check: "number"; op: "gt" | "gte" | "lt" | "lte" | "eq"; value: Decimal }
  | { parameter; check: "number"; op: "between"; min: Decimal; max: Decimal }                   // inclusive, min ≤ max
  | { parameter; check: "same_as_step"; step: number; stepParameter?: string; ignoreCase?: boolean };
// parameter: 1–100, the logged name or short name. Decimal: /^-?\d{1,30}(\.\d{1,30})?$/ as a string.
```

- The schema stays strict and bounded, and the limits stay (≤ 20 conditions per step).
- **Upgrading v1:** `{ parameter }` becomes `present`. `{ parameter, equals, ignoreCase? }` becomes `equals` with `value`. `checkSequence` returns version 2 for either input. An unknown version is still `unsupported_version`.
- **`same_as_step`:** `step` is 1-based and must be earlier than the step it is on ("must refer to an earlier step"). `stepParameter` defaults to `parameter`.
- **Patterns** compile as a whole-value match, `^(?:pattern)$`, with the `u` flag, plus `i` when `ignoreCase` is set. Bad patterns are refused with the engine's message, as rule files refuse them.
- Issue places read as today, e.g. "Step 3, condition 2, pattern: invalid regular expression: …".

## 2. Checking a condition

`checkCondition(event, condition, ctx) → { ok: true } | { ok: false; reason: string; loggedValue: string | null }`. Pure.

- `ctx.stepEvent(j)` gives the event matched to step j (0-based) in the current attempt, or null.
- The parameter is found by name or short name, the first one as today.
- `loggedValue` is the parameter's `rawValue`, or null when it is not logged.
- Case folding is `toLowerCase` on both sides, as today.

| Check | Holds when | Reason when not |
| --- | --- | --- |
| present | logged | `not logged` |
| absent | not logged | `logged` |
| equals | text equals `value` | `does not equal "v"` |
| not_equals | logged and text ≠ `value` | `equals "v"` |
| contains | text contains `value` | `does not contain "v"` |
| one_of | text equals one of `values` | `is not one of the N values` |
| pattern | the whole text matches | `does not match /p/`; over 1,000 characters: `longer than 1,000 characters; not tested` |
| number | the text is a plain decimal number and the comparison holds | `is not a plain number`; `is not > 5`, `is not between 1 and 10` |
| same_as_step | step j was matched in this attempt, its event logs `stepParameter`, and the texts are equal | `step 2 was not matched in this attempt`; `step 2 did not log item_id`; `does not equal step 2's item_id` (step 2's text in `comparedValue`) |

- *Not logged* gives `not logged` for every check except *absent*.
- **A plain decimal number** is `-?\d+(\.\d+)?` and at most 100 characters: no spaces, `+`, exponent, thousands separator or quotes. Comparison is exact. Compare sign, then integer digits with leading zeros dropped, then fraction digits padded. `-0` equals `0`.
- Patterns are cached as the QA rules cache them.

`stepMatches(event, step, ctx)` holds when the name matches and every condition holds.

## 3. Walking (`evaluateSequence`)

The rules from M17 are unchanged. "Matches step k" now passes the open attempt's matched events as `ctx`.

- With no attempt open, only step 1 is tested, and it cannot refer to another step.
- A step that refers to a step not matched yet (skipped, say) does not match.
- **`stepCounts`** (only when there is no attempt) count events that match a step's name and its conditions that do not refer to another step.

**Near misses**, added to the result:

- Each attempt step whose status is *missing* or *waiting* gets `nearMisses: { total, events: [{ eventId, eventName, failed: [{ condition, reason, loggedValue }] }] }`.
  - The candidates are the attempt's events with the step's name that are not tied to a step: not marked *step*, *out of order* or *duplicate*.
  - Each candidate is checked against the attempt's final matched events.
  - Only events failing at least one condition count. `events` holds the first 3 in order; `total` counts all.
  - A step with no conditions has no near misses.
- With no attempt, `stepNearMisses[k]` does the same over the whole window, for steps whose count is 0, using only conditions that do not refer to another step. Steps with a count above 0 get null.
- `condition` is the 0-based index in the step's conditions.
- Steps without near misses omit the field. The schema fields are optional, so an M18 result still parses.

**Size:** measure 20,000 SYNTHETIC events × 50 steps with every check kind, including patterns and cross-step conditions. Keep it within twice M17's time.

## 4. Agent

- Nothing changes but `checkSequence`. The agent stores and serves what it returns, so saved rows become v2 on the next save.
- A stored v1 row reads as v2. A stored row that fails validation stays 500 `stored_sequence_invalid`.
- Backup, restore and import of sequences go through the same check, so v1 files from M17 and M18 import.

## 5. Web

**Builder (`SequencesPage.tsx`, `model.ts`):**
- The check menu lists *is present*, *is absent*, *equals*, *does not equal*, *contains*, *is one of*, *matches pattern*, *number*, *same as step*. Each check shows only its own inputs:
  - *is one of*: a textarea, one value per line. Empty lines are dropped. Say so under the field.
  - *number*: an operator menu (`>`, `≥`, `<`, `≤`, `=`, *between*) and one or two text inputs.
  - *matches pattern*: one input. An invalid pattern shows the error beside it.
  - *same as step*: a menu of earlier steps (`2 · view_item`) and an optional parameter, with the placeholder *same name*.
  - *Any case* is shown for every text check.
- Switching checks keeps what can carry over (`equals` → `contains` keeps the text). Otherwise it starts empty.
- **Moving a step** renumbers the `same_as_step` references to it. A reference that now points at a later step shows the validation error, and Save stays disabled, as other errors do.
- **Removing a step** that another step refers to is disabled. Its tooltip says *Step 4 compares with this step*.
- `conditionText` covers every check: `item_id = step 1's item_id`, `value ≥ 10`, `value between 1 and 10`, `firebase_screen matches /menu_.*/`, `coupon absent`, `currency one of USD, EUR, GBP` (more than 3: `one of 5 values`), `name contains "promo" (any case)`. The report's own copy (`report/model.ts`) uses it instead.

**Results (`SequenceResult.tsx`, `LiveSequence.tsx`):**
- Under a missing or waiting step: *Near misses (N)*, then each event as a link to it with its time and name, and one line per failed condition: `item_id: does not equal step 1's item_id · logged xyz · step 1 logged abc`, with the logged texts shown as logged (monospace, not escaped). Show "and M more" when `total` is over 3.
- The no-attempt text gains the near misses of a step that never appeared.
- When a step has cross-step conditions, its count line says *(not counting comparisons with other steps)*.

**QA report (`features/report`):**
- The sequence block lists near misses under missing steps, at most 3 per step.
- Values go through the report's redactor by parameter name, as comparison values do.
- The step text uses `conditionText`.

## Docs

- `README.md`, *Sequences*: the checks with one example each, cross-step, near misses, and the v2 format note.
- `docs/roadmap.md`: a *Done in Milestone 19* section.

## Tests and verification

- **Engine:**
  - Every check, holding and failing, with each reason text.
  - Exact decimal comparison: big integers beyond 2^53, negatives, `-0`, fractions of different lengths, and text that is not plain.
  - Pattern compile errors and the input cap.
  - The v1 upgrade, and v2 validation messages (an earlier-step reference, `between` with min > max, duplicate values, an identical condition twice).
  - Cross-step matching, including a skipped referenced step.
  - Near misses: cap, total, candidates excluded, no-attempt variant, waiting.
  - The size measurement.
- **Agent:** a stored v1 row is served as v2, a v2 save and test, and a v1 import.
- **Web:**
  - Builder edits: check switching, renumbering on move, remove disabled.
  - `conditionText` for every check.
  - The result's near-miss rendering, with values as text.
  - Report near misses redacted.
- **Browser check:** build the UI and run a test agent on port 4180 with a scratch data dir and the redacted fixtures. Then:
  - Create a sequence that uses every check, and test it on a run.
  - Break a step to see its near misses on the page, in the Live tab (with a SYNTHETIC replay if needed) and in the printed report.
  - Check light, dark and Windows 98 at 1280 px.
- **Device check (with the user):** a live capture on the S21 or iPhone, with a cross-step condition and a deliberately wrong value, to see the near miss appear while waiting.

## Deliverables

One PR from `milestone-19-sequence-checks`, with this brief, the code, tests, README and roadmap updates. Do not merge it.
