# Roadmap: deferred work

Decisions made while planning Milestone 7 (the redesign from the Nexus Studio design prototype) and Milestone 8 (the rename). Each deferred item says when it comes back.

## Done in Milestone 8: the `ga4md` identifiers are renamed

The command, environment variables, data directory, login item, health name, file formats, WebSocket subprotocols, meta tag, package names, browser storage keys and file names use `nexus-mobile` (`NEXUS_MOBILE_*`, `@nexus-mobile/*`).

## Done in Milestone 9: the compatibility shims are removed

The Milestone 8 shims that kept the old names working (each marked `legacy-ga4md`) are gone: `bin/ga4md`, the `GA4MD_*` variables, finding and adopting `~/.ga4-mobile-debugger`, the `local.ga4md.agent` login item, the old health name, subprotocols and meta tag, the `ga4md.*` file formats and the `ga4md.*` localStorage keys. Database migration 8 rewrites rule sets stored with the `ga4md.rules` id; it is the only place in the code that still names an old id. An install on Milestone 7 or older upgrades through Milestone 8 (README, *Upgrading from Milestone 7 or earlier*). The leftover-scan test in `packages/capture-agent/test/m9-old-names.test.ts` finds no other old name outside the docs.

Not changed, and staying: `docs/technical-spike.md`, the milestone prompts and `docs/clean-machine-test.md` (a Milestone 6 record) keep the old names as history.

## With the Nexus Studio integration

- **Client specs and Catalog:** separate client specs with their own rules (not the per-app QA rules), including "Add to client catalog".
- **Type identification:** identify each value's data type and check it against the known specs. This needs a design that keeps today's rule (unknown stays unknown, raw values are never coerced) for values the log does not type.
- **Storage:** saved runs, saved events, catalogs and sequences live in the database, not in browser storage.
- **Theme default:** follow the Nexus Studio setting. Until then the default is the design's light theme, with a dark toggle.

## Found during Milestone 7

- **iOS resume:** resume relies on `idevicesyslog` streaming only new records. The iPhone 16 Pro stream-only test (2026-12-04) received nothing during the pause and replayed none of the records from before it, but the app was idle while paused, so records logged *inside* a pause were not exercised on the device. Repeat with the app in use during the pause, and add a time guard like Android's `logcat -T` if records from the pause ever appear after a resume.
- **Live search** matches event names only (as in M6). Searching parameters, values and findings on the Live page, like the Session Timeline does, would need the same matcher over the loaded events.
- **Info colour:** the light theme's info blue is `#3567ab`, not the planned `#3d6fb6`, which failed WCAG AA as text on its soft background. Revisit if the Nexus Studio palette defines its own info colour.
- **Theme flash:** the theme is applied in `main.tsx` (no inline script, to keep the CSP unchanged), so a slow load can show the light background briefly before the dark theme. An inline script with a CSP hash would remove it; that needs a CSP change.

## Later, as needed

- Saved events (bookmarks), Saved runs and comparison with a regression baseline, Sequences (strict mode), the PDF report (it must apply the export redaction rules).
- Other vendors (Segment, Adobe Analytics): GA4 only for now. Parsers need real device logs from apps using those SDKs first.
