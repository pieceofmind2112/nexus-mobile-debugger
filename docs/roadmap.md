# Roadmap: deferred work

Decisions made while planning Milestone 7 (the redesign from the Nexus Studio design prototype). These items are **not** in Milestone 7. Each says when it comes back.

## Next milestone after M7: rename the remaining `ga4md` identifiers

The product's display name is **Nexus Mobile** (UI, page title, README, launcher help). The identifiers below still use the old name on purpose, because renaming them breaks existing installs, scripts and saved files. Each one needs a migration or a compatibility alias:

| Identifier | Where | What a rename needs |
| --- | --- | --- |
| `ga4md` command, `bin/ga4md`, `scripts/ga4md.ts` | launcher | new name plus a `ga4md` alias for a release; README and docs updates |
| `GA4MD_*` environment variables | agent, launcher, Vite config | read the new names first, fall back to the old ones |
| `~/.ga4-mobile-debugger` | data dir (`runtime/data-dir.ts`) | move or adopt the old dir on first start, never delete user data; keep the 0700/0600 permissions |
| `local.ga4md.agent` | LaunchAgent label | `login-item install` must remove the old plist and install the new one |
| `ga4-mobile-debugger-agent` | `/api/health` name, checked by `ga4md status` | accept both names during the transition |
| `ga4md.session`, `ga4md.event`, `ga4md.rules` | export format ids | keep importing the old ids |
| `ga4md.v1`, `ga4md.token.<t>` | WebSocket subprotocols | a protocol version bump; the UI and agent ship together |
| `ga4md-agent-token` | meta tag | rename in the agent and UI together |
| `@ga4md/*`, `ga4-mobile-debugger` | package names | workspace rename and import updates; no runtime effect |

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
