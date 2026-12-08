# Milestone 14: Payload readability and a two-column Live page

You are continuing work on **Nexus Mobile**, a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–13 are merged (Milestone 13 is PR #19, `0224bb5`). Read `README.md`, `docs/roadmap.md` and `docs/milestone-13-prompt.md` first, then `apps/web/src/features/live/Workbench.tsx`, `apps/web/src/features/live/Hero.tsx` and `apps/web/src/features/inspector/`.

Work on the branch `milestone-14-payload-readability`, started from `main`, and keep this brief there as `docs/milestone-14-prompt.md`.

## The problem

On the Live page at 1440 px and wider, the workbench is three columns: Event stream, Event inspector and Needs attention (`apps/web/src/features/live/Workbench.tsx`). The Inspector gets about 40% of the width, and its Payload tab splits that again into **Raw log lines** and **Normalized (stored event)**. Each side ends up about 280 px wide, which makes both hard to read:

- **Raw log lines** wrap with `break-all`, so words split in the middle ("Log / ging", "Activitie / s"). Each line is its own card with a badge and a record number, so a 7-line event takes the whole height for very little text. The log prefix (date, process, pid, SDK version, tag) takes as much attention as the event name and parameters.
- **Normalized JSON** does not wrap (`whitespace-pre`) in a box that scrolls both ways, so long values are cut off at the right edge (`ga_screen_id`'s value). Every parameter takes 6 lines (`name`, `rawValue`, `type`, `typeSource`, `shortName`, braces), so only 4 or 5 parameters fit in the box. The box keeps its scroll position when another event is selected, so it can open in the middle of the new event.
- **Needs attention** holds a full-height column even when it is empty ("No QA findings"), which is the usual case. The hero card already shows the same count ("Need attention 0").

The goal: give the payload the room, and make raw and normalized readable at a glance without losing anything the Inspector shows today.

## Decisions (do not reopen them)

- **Live becomes two columns from 1024 px:** Event stream and Event inspector. The third column goes away.
- **Needs attention moves into the stream card** as a second tab: **Stream** | **Needs attention (n)**. The list itself (`AttentionCard`'s content, newest first, choose one to inspect it) does not change. The hero card's *Need attention* figure becomes a button that opens that tab. When the count goes from 0 to more than 0, the tab's count is highlighted (error or warning tone, as the worst finding); the tab does not switch on its own. The 1024–1439 px *Needs attention* toggle button is removed (the tab replaces it). Below 1024 px the existing Stream / Inspector / Needs attention tabs stay as they are.
- **Raw and normalized stay together** in the Payload tab, both visible without switching tabs, but **no longer always side by side**. This revises the M2–M13 UI rule "raw and normalized stay side by side". A **Side by side / Stacked** toggle in the Payload header chooses; the default is side by side when each side gets at least 34rem (the Table view: when each side gets its four-column table, as `table-layout.ts` decides), stacked otherwise. Stacked shows raw above normalized.
- **What is stored, copied and exported does not change.** The JSON view still shows the stored event exactly as stored, and *Copy JSON* still copies it. Readability changes are in presentation only.
- **UI rules that still hold:** captured values render as text, never HTML; unknown types stay unknown; raw values are never coerced; `rawValue` is always on screen; search and filters change only what is shown.
- **Out of scope:** the Session Timeline's and Saved events' split layouts (they already give the Inspector a resizable side panel; they get the Payload changes below but no layout change), the Metadata tab, the hero card's other content, new views of the normalized event beyond those listed, any agent or database change.
- **No new dependencies.** No agent API, WebSocket or export format change.

## 1. Live layout (`Workbench.tsx`)

- **From 1024 px:** two columns, stream `minmax(340px, 1fr)` and inspector `minmax(560px, 1.8fr)` (tune so the inspector gets about 60–65% at 1440 px and its Payload goes side by side in the JSON view at 1366 px and wider).
- **Stream card tabs:** *Stream* and *Needs attention* with its count, in the card's header where *Event stream 3* is now. The search, filters, *Freeze view* and the QA summary line belong to *Stream* only. The chosen tab is kept while moving around the app (like the filters, a module store), and reset to *Stream* on reload.
- **Keyboard:** ↑ ↓ move through whichever list the tab shows; selecting an attention item selects the event in the Inspector as today.
- **Hero:** the *Need attention* figure is a button (`aria-controls` the stream card's tab panel) that opens the *Needs attention* tab and moves focus to it. Its look does not change apart from a hover state.
- The inspector column keeps its sticky behaviour and its own scroll (`max-h-[calc(100vh-88px)]`).

## 2. Payload tab (`apps/web/src/features/inspector/Inspector.tsx`)

Applies everywhere the Inspector is shown (Live, Session Timeline, Saved events, the event page).

### Header

- *Raw ⇄ normalized* label, the **Side by side / Stacked** toggle, then the existing *JSON / Table / Tree* control.
- The layout toggle and the normalized view (`viewStore`) are remembered across reloads in the UI preferences (`apps/web/src/lib/prefs.ts`), not only while the page is open.

### Raw log lines (`RawSide`)

- **One log block, not a card per line:** a single bordered monospace block, one row per raw record, with the record number (`#3488`) in a dimmed left gutter. The role is shown by a small marker in the gutter (with the role's note as its title), not a badge on every line; lines that are not the event's own line (context, upload batch…) are dimmed. The role legend is shown once under the block.
- **Wrap at word boundaries:** `white-space: pre-wrap` with `overflow-wrap: anywhere` and `word-break: normal` instead of `break-all`, so a word is split only when it is longer than the whole line. Wrapped continuation text is indented past the gutter.
- **Quiet prefix:** on the event line, the log prefix up to and including `Logging event: origin, name, params:` (Android: up to the tag and `Logging event:`) is shown in the muted colour, and the event name in the line in semibold. The text itself is unchanged (copying selects the full line). A **Show full prefix / Hide prefix** toggle collapses the prefix to an ellipsis with the full text as its title; default: shown. If a prefix cannot be recognised, the line is shown in full, as today.
- **Parameter highlights** (hover pairs the raw text with the normalized row) keep working, and also on click: clicking a highlighted parameter scrolls the normalized side to its row and focuses it, and clicking a parameter in the JSON or Table view scrolls the raw block to its text.
- **Copy raw lines** button in the block's header: the lines as logged, one per line.
- Height: the block is not capped when stacked; side by side it shares the same max height as the normalized side and scrolls on its own.

### Normalized: JSON view (`CodeView`)

- **Wrap long lines** by default (soft wrap, continuation indented to the line's own indent, no line number on continuation rows); a **Wrap** toggle in the code header turns it off and back to the horizontal scroll. Remembered with the other preferences.
- **Fold:** each parameter object, and the `device`, `app`, `timestamps` and `source` objects, can be folded from the line-number gutter. Default: everything open (the JSON is exact; folding only hides lines). Lines with a QA finding or a search match are never folded by default.
- **Starts at the top** when another event is selected; keeps its position when the same event is updated (typed upgrade).
- **Height:** uses the inspector's free height (`max-h` from the panel, not a fixed `clamp(240px, 40vh, 460px)`), at least 240 px.

### Normalized: Table view (`ParamTable`)

- Same word-boundary wrapping as the raw block for *Raw value* and parameter names (no `break-all`).
- The parameter's short name (`_sc`, `_si`) shown under its name in the muted colour, if it is not already there.
- Height: as the JSON view (no fixed `max-h-[466px]`).

### Tree view

No change except the height, as the JSON view.

## Docs

- **README:** describe the two-column Live page, Needs attention as a tab, the Payload layout toggle, raw block, prefix toggle, JSON wrap and fold; update the screenshots list if it names the three columns.
- **`docs/roadmap.md`:** a *Done in Milestone 14* entry; note the revised UI rule (raw and normalized together, side by side or stacked).
- Historical milestone prompts stay unchanged.

## Ground rules

As in `docs/milestone-12-prompt.md` (*Ground rules*): ask before installing anything, never touch `~/.nexus-mobile` or the agent on port 4173 (test agents use other ports and a scratch `NEXUS_MOBILE_DATA_DIR`), real device data only, synthetic test events labelled *SYNTHETIC*, loopback only. Record the current test count before starting; all existing tests keep passing; list every changed test and why.

## Tests and verification

- **Unit:** the raw-line prefix split for Android and iOS lines (including a line with no recognisable prefix, shown in full, and a prefix containing a parameter-like `=`); the JSON wrap and fold model (folded ranges never hide a line with a finding or a search match; folding never changes the text *Copy JSON* copies); the layout default (side by side vs stacked from the panel width, per view); the Needs attention tab (count, tone, the hero button opens it, no automatic switch); prefs read and write for the new settings.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build:web`; report the bundle size against Milestone 13.
- **Browser** (built UI, agent on a scratch data dir and another port, sessions imported from the redacted fixtures, one Android and one iOS): at **1280×720, 1366×768, 1440×900 and 1920×1080**, light and dark:
  - Live shows two columns; the Inspector's width at each size; Payload side by side or stacked as the rule says, in each of JSON, Table and Tree.
  - No word is split inside a raw line or a Table value unless it is longer than the line; no JSON value is cut off with wrap on.
  - How many parameters fit without scrolling in the JSON view, before and after, at each size.
  - Click-to-scroll between raw and normalized both ways; hover pairing unchanged.
  - Needs attention tab with 0 and with several findings (fixture with a rule failure and a possible duplicate), opened from the hero figure; ↑ ↓ in both tabs.
  - Session Timeline, Saved events and the event page: the Payload changes work in the resizable side panel down to its 320 px minimum (stacked there).
  - Below 1024 px: the Stream / Inspector / Needs attention tabs unchanged.
  - No console errors or CSP violations.
- **Devices** (with you): one short capture on the iPhone 16 Pro and one on the Galaxy S21 (no debug mode, no relaunch), read in the new Payload view; screenshots at 1440×900 before and after.

## Deliverables

The work on `milestone-14-payload-readability`, README and roadmap updates, before/after screenshots at 1440×900, and a short report: what changed, the measurements above, test changes, bundle size, device checks, anything still open. Commit only when asked.
