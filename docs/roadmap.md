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

## Later, as needed

- Saved events (bookmarks), Saved runs and comparison with a regression baseline, Sequences (strict mode), the PDF report (it must apply the export redaction rules).
- Other vendors (Segment, Adobe Analytics): GA4 only for now. Parsers need real device logs from apps using those SDKs first.
