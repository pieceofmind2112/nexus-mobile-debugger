# Design prototype vs the current build

This register compares the design prototype (`Further-Mobile-Debugger.html`) with the build on `main` after Milestone 20. It started as the Milestone 7 blocker register (2026-12-03, written against Milestone 6). It was brought up to date on 2026-12-09.

The prototype is a **visual and interaction reference only**. All of its data is simulated: the device, app and build, the GA4 / Segment / Adobe payloads, the "Nexus demo catalog". None of it describes a real device log format. Its embedded fonts and PDF writer are reference code, not something the build copies.

**Status key**

* **DONE:** in the build, with the milestone that did it.
* **NEXUS STUDIO:** waits for the Nexus Studio integration.
* **LATER:** not scheduled; comes back when needed.

## Summary

| # | Prototype element | Status | Where it stands |
| --- | --- | --- | --- |
| G1 | Source badges and filters for GA4, Segment and Adobe | LATER | GA4 / Firebase Analytics only |
| G2 | Typed payloads ("Expected number, got string") | NEXUS STUDIO | Types only where the log states them |
| G3 | Client Catalog, "Nexus validation", *Add to client catalog* | NEXUS STUDIO | Becomes Solution Designs in Nexus Studio; per-app QA rules stay |
| G4 | Saved runs, saved events, catalog and sequences in browser storage | DONE for saved events and runs (M12) | Agent database, not the browser |
| G5 | Sequences; run comparison against a baseline | DONE (comparison M12, M13, M16; sequences M17, M19) | One app and one capture per test; a pass report (M20) shows sequences across captures by name |
| G6 | PDF validation report | DONE (M18, as a print page; M20 over 2–6 captures) | No computed verdict or pass rate; the reviewer signs off |
| G7 | Pause capture | DONE (M7, iOS checked in M10) | Nothing from the paused window is stored |
| G8 | Navigation | DONE (M7, M12, M17) | No Catalog tab |
| G9 | Light and dark themes | DONE (M7, M10) | Default light until Nexus Studio sets it; Windows 98 added (not in the prototype) |
| G10 | Inter font and icons | DONE (M7) | Fine for now; Nexus Studio may replace it |
| G11 | CSP | DONE (M7, M10) | No change beyond one hashed inline script |
| G12 | Hero card | DONE (M7, M15) | — |
| G13 | Branding | DONE (rename, M7) | "Nexus Mobile"; no workspace badge or avatar |
| G14 | Old `ga4md` identifiers | DONE (M8, M9) | — |
| G15 | Status vocabulary and "Need attention" | DONE (M7, M14) | Only QA findings count; "not in catalog" waits for Solution Designs |
| G16 | Prototype JSON export | Not adopted | The `nexus-mobile.session` exports with redaction stay |
| G17 | Payload JSON view | DONE (M7, M14) | Raw text and logged order, not re-typed JSON |

What is still open is listed under *Still open* at the end.

---

## G1. Vendors (Segment, Adobe Analytics): LATER

**Prototype:** a Source badge per event (GA4, Segment, Adobe), a Source group in Filters, an "Analytics source" field in Metadata, a source per Sequences step.

**Build:** captures Firebase Analytics only. Every event has `capture.source: "firebase_analytics_log"` (`packages/event-engine/src/schemas.ts`). The Android collector sets the `FA` / `FA-SVC` log tags, and the iOS collector filters on Firebase Analytics.

**Decided (2026-12-03):** "GA4 only for now".

**When it comes back:** a parser needs real device logs first. Capture an app that uses each SDK with its debug logging on, on Android and iOS, and commit redacted fixtures. The collectors' filters would also have to widen, and on iOS an unfiltered stream is about 9k lines/s (`docs/technical-spike.md` §3.2).

## G2. Typed payloads and type checks: NEXUS STUDIO

**Prototype:** a nested JSON payload with notes such as "Expected number, got string" on `items[0].price`, and a "Type / validation" column in the Table.

**Build:** a parameter has its exact `rawValue` text and a `type` that stays `unknown` unless the log states it (`typeSource: "upload_batch"`, the Android upload dump). iOS os_log and Android real-time lines state no types (`docs/technical-spike.md` §2.3, §3.2). No `items` array has been captured on either platform. The QA `type` check reports *not checkable* when the device did not state a type.

**Decided (2026-12-03):** the debugger should identify data types and check them against known specs, after the Nexus Studio integration.

**When it comes back:** the design must keep today's rule for values the log does not type: unknown stays unknown, and raw values are never coerced. A spec saying what a field *should* be is not the log saying what it *is*. Real `items` data is still needed.

## G3. Catalog and "Nexus validation": NEXUS STUDIO (Solution Designs)

**Prototype:** a Catalog tab of client specifications, "Nexus validation · N issues" in the Inspector, and *Add to client catalog*, which infers field types from the payload.

**Build:** per-app QA rule sets (`packages/event-engine/src/qa/rules.ts`, `evaluate.ts`), rules format version 2 since Milestone 13 (`comparison.volatileParameters`). The Inspector box is labelled "QA rules · N findings". *Start a rule from this event…* drafts a rule without types.

**Decided:**

* 2026-12-03: client specs are separate from the QA rules, with their own rules, after the Nexus Studio integration.
* 2026-12-09: the catalog will align to **Solution Designs in Nexus Studio**. Nothing is built for it now.

The QA rules stay as they are. Field types are never inferred from captured text (G2).

## G4. Where saved data lives: DONE for saved events and runs (Milestone 12)

**Prototype:** saved events, runs, catalog and sequences in `localStorage` ("Saved on this browser").

**Build:** saved events and saved runs are in the agent database (migration 9, tables `saved_events` and `saved_runs`). Retention keeps them, a manual delete names them, and *Delete all local data* removes them. A saved run is the stored session with its QA findings frozen. The browser keeps only UI preferences, never captured data.

**Still to place:** Solution Designs (G3), in the database, when they arrive. Sequence definitions (G5) are in the agent database since Milestone 17.

## G5. Sequences and run comparison

**Run comparison: DONE.**

* Milestone 12: a baseline run per app, comparison by name and occurrence, and volatile parameters skipped.
* Milestone 13: sequence alignment, per-app volatile parameters, a version banner and the Aligned view.
* Milestone 16: moved events, the pair Inspector, and *Compare with…* any two runs.

Unlike the prototype, identifiers that differ on every session are skipped unless included.

**Sequences (expected steps, strict mode): DONE (Milestone 17).**

* A step is an event name, matched by name or short name within one app (no vendor while G1 waits), with optional *present* or *equals* parameter conditions on the logged text.
* Events are ordered by `compareEventOrder` (device time, then received time, then id).
* Strict mode flags other events between the steps, except a per-sequence ignore list that starts with GA4's automatic events; with it off, only the order is checked.
* Attempts are found automatically: each step-1 match that is not the next step starts one. Optional start and end events narrow the capture.
* Definitions are stored in the agent database (migration 10). Results are computed on read, by the agent for a saved sequence and in the page for a draft or the Live tab.
* The comparison's alignment code is not reused: a sequence is walked step by step with a cursor, which is what finds attempts, skipped and late steps.

Unlike the prototype, a sequence is not tied to a session. Its results can go in a QA report (G6, Milestone 18).

## G6. PDF validation report: DONE (Milestone 18, as a print page)

**Prototype:** *Download report*, a PDF with a "Ready to Launch / Do Not Launch" recommendation, stat tiles and per-event cards, written by its own PDF writer with two whole Inter TTFs embedded (about 330 KB per file).

**Build:** a **QA report** page for one stored capture (`#/sessions/<id>/report`), printed by the browser: *Print / Save as PDF* opens the print dialog. Decided by the user on 2026-12-09:

* **A print page, not a PDF writer.** No new dependency and no embedded font, and every character the capture logged prints as it does on screen. The cost is that the output varies slightly between browsers.
* **The reviewer's sign-off, not a computed verdict.** The report shows counts and the verdict the reviewer picks (*Approved*, *Changes needed*, *Needs review*), labelled as theirs. There is no "Ready to Launch", no pass rate and no percentage: local logs cannot show what GA4 accepted.
* **One capture, with optional parts:** the QA findings always (a saved run's frozen ones, otherwise the app's current rules), and optionally sequence results, a comparison with another run and an appendix of every event's values.
* **Events grouped by name** instead of one card per event.

**Over several captures (Milestone 20):** a **pass report** (`#/reports/pass`) puts 2–6 stopped captures in one print report: a summary (captures, event coverage, recurring findings, sequences across captures by name), then each capture's report body, with one reviewer block and one redactor for the whole pass. Nothing is stored; the URL carries the selection.

The points kept from before: it applies the export redaction rules (on by default, every rule ticked) and names the rules it applied; a *local device logs only* disclaimer is always under the counts; *Not checkable* is counted on its own, never as passed. See the README's *QA report*.

## G7. Pause capture: DONE (Milestone 7; iOS checked in Milestone 10)

**Build:** *Pause capture* keeps the same session and stops the collector. *Resume capture* starts a new collector in that session (Android `adb logcat -T <device time>`; iOS streams only new records). Pauses are stored in `capture_pauses` (migration 7) and shown on the hero card, the activity chart and the Session Timeline. Durations leave paused time out.

**Decided (2026-12-09), now stated in the README:** **nothing from the paused window is stored: no raw log lines, no events, no rejected events.** Lines that reach the agent after the pause began are discarded. Only the `capture_paused` / `capture_resumed` diagnostics mark the gap.

## G8. Navigation: DONE (Milestones 7 and 12)

**Prototype:** Live debugger, Saved events, Saved runs, Sequences, Catalog.

**Build:** Live debugger, Sessions, Saved events, Saved runs, Sequences, Rules, Settings (`apps/web/src/app/App.tsx`). Below 1440 px (1600 px in Windows 98) the wordmark and the connection pill's words give way to the seven items.

* Devices is the *Change device* drawer on Live; the `devices` route opens it.
* Sequences is shown since Milestone 17 (G5), after Saved runs. Catalog is not shown (G3).
* Since Milestone 14, Live is two columns from 1024 px, and Needs attention is a tab on the stream card rather than a third column.

## G9. Themes: DONE (Milestones 7 and 10)

The prototype's light and dark themes come from semantic tokens in `apps/web/src/styles/index.css`, with light as the default. A saved dark theme applies before the first paint (Milestone 10).

The light theme's info blue is `#3567ab`, not the planned `#3d6fb6`, which failed WCAG AA on its soft background (`docs/roadmap.md`).

A third theme, **Windows 98**, with nine Appearance schemes, was added after Milestone 16. It is not in the prototype; it repaints the same tokens (`docs/roadmap.md`, *Done after Milestone 16*).

**Nexus Studio:** the default theme follows the Nexus Studio setting once integrated.

## G10. Font and icons: DONE (Milestone 7)

Inter (variable, Latin subset, 56 KB woff2) is bundled at `apps/web/src/assets/fonts/Inter-Variable-Latin.woff2`, with its SIL OFL 1.1 licence in `OFL.txt` next to it. Code and raw log lines use the system monospace font. Icons are inline SVG components; there is no icon library.

**Decided (2026-12-09):** the font is fine for now. It will be revisited when Nexus Mobile is rolled into Nexus Studio.

## G11. CSP: DONE (Milestones 7 and 10)

The UI CSP keeps `style-src 'self'`. `script-src 'self'` gained one hash, for the inline script that applies the saved theme before the first paint (`packages/capture-agent/src/server/csp.ts`). The font is served from the bundle, so no `font-src` or `data:` change was needed.

## G12. Hero card: DONE (Milestones 7 and 15)

The hero card has:

* the phone illustration;
* the status pill (live, paused, disconnected and the other states);
* device, OS, app and version, but only what the agent knows;
* Events, Need attention and Duration (without paused time);
* the 60 s activity chart, with a paused band.

Its code is `apps/web/src/features/live/Hero.tsx` and `model.ts`.

Milestone 15 made the card describe the shown session's device, with the selected device named below it. Since Milestone 14 the *Need attention* figure opens that tab.

## G13. Branding: DONE

"Nexus Mobile" in the UI, page title, README and launcher. There is no Further / Nexus Studio masthead, workspace badge or avatar.

## G14. Old identifiers: DONE (Milestones 8 and 9)

Everything that still used the old `ga4md` name was renamed to `nexus-mobile`: the command, the `NEXUS_MOBILE_*` variables, `~/.nexus-mobile`, the login item, the file formats, the WebSocket subprotocols and the `@nexus-mobile/*` packages. The compatibility shims were removed in Milestone 9 (`docs/roadmap.md`).

## G15. Status vocabulary and "Need attention": DONE

**Prototype:** Captured, Error, Warning and "Not in catalog". "Need attention" counts every issue, including events missing from the catalog.

**Build:** an event needs attention when it has a QA **failure** or a heuristic **warning** (`isFinding` in `apps/web/src/features/live/model.ts`). *Not checkable* and *pass* never count, and *not checkable* is never shown as passed or as an error. Events that no rule lists are not flagged.

**Decided (2026-12-09):** "not in catalog" comes with Solution Designs (G3), not now.

## G16. Prototype JSON export: not adopted

The prototype writes `further-<kind>-<date>.json`: no raw lines, no redaction, no format id.

The build keeps its own exports: the `nexus-mobile.session` and event formats with raw lines, QA findings, `pauses` and the redaction choices, plus JSON and CSV. Saved runs are compared and moved through these session exports.

## G17. Payload view: DONE (Milestones 7 and 14)

The Payload tab shows the raw log lines and the normalized event together, side by side or stacked (Milestone 14). It offers JSON, Table and Tree views that wrap and fold, *Copy raw lines*, and click-to-scroll between the raw and normalized sides.

Values are the raw text in **logged** order: Android `Bundle` hash order, iOS alphabetical. They are never re-typed as JSON literals.

---

## Still open

| Item | Waits for |
| --- | --- |
| Solution Designs: catalog, client rules, "not in catalog" issues (G3, G15) | Nexus Studio integration |
| Type identification against specs (G2) | Nexus Studio integration, plus real `items` data |
| Default theme from Nexus Studio (G9); Nexus Studio's own font, if any (G10) | Nexus Studio integration |
| Segment and Adobe (G1) | Real device logs from apps using those SDKs |

`docs/roadmap.md` keeps the same list with the milestone history.
