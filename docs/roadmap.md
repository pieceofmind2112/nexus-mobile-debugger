# Roadmap: deferred work

Decisions made while planning Milestone 7 (the redesign from the Nexus Studio design prototype) and Milestone 8 (the rename). Each deferred item says when it comes back.

## Done in Milestone 8: the `ga4md` identifiers are renamed

The command, environment variables, data directory, login item, health name, file formats, WebSocket subprotocols, meta tag, package names, browser storage keys and file names now use `nexus-mobile` (`NEXUS_MOBILE_*`, `@nexus-mobile/*`). The old names keep working for one release through the shims below. See the README's *Upgrading from Milestone 7 or earlier*.

## Remove in M9

Each shim is marked `legacy-ga4md` in the code (`git grep legacy-ga4md`). Removing them means that an install not yet upgraded to M8 can no longer upgrade in place, and that M7 files and pages are no longer read. The leftover-scan test in `packages/capture-agent/test/m8-rename.test.ts` should then find no old name outside the docs.

| Shim | Where | What it keeps working |
| --- | --- | --- |
| `bin/ga4md` | `bin/ga4md` | the old command: one deprecation line, then `bin/nexus-mobile` with the same arguments and exit code |
| `GA4MD_NODE` fallback | `bin/nexus-mobile` | the old Node.js variable for the launcher's shell wrapper |
| `GA4MD_*` fallback and `config.legacy_env` | `packages/event-engine/src/env.ts` (`LEGACY_ENV_PREFIX`, `envValue`, `legacyEnvUses`, `legacyEnvNotice`, `withCurrentEnvNames`); reported by `agent.ts`, `scripts/nexus-mobile.ts`, `scripts/dev.ts`, `apps/web/vite.config.ts` | every old variable name, read when the new one is unset |
| `~/.ga4-mobile-debugger` location | `packages/event-engine/src/data-dir.ts` (`LEGACY_DATA_DIR_NAME`, source `legacy_default`, `legacyLeftOver`) | finding the old directory before it is adopted, and reporting one left over |
| Data directory adoption | `packages/capture-agent/src/runtime/data-dir.ts` (`adoptLegacyDataDir`), `agent.ts` (`location`, `legacyEnv`), log codes `data_dir.adopted`, `data_dir.adopt_skipped`, `config.legacy_env` in `runtime/logger.ts` | moving the old directory with one rename at start |
| Launcher: old data directory | `scripts/nexus-mobile.ts` (`dataDirNotes`, `adoptForLauncher`, `adoptionLine`, the second entry of `dataDirs` in `uninstall`) | status notes, adoption before `start --background` and `login-item install`, uninstall listing both directories |
| `local.ga4md.agent` | `scripts/nexus-mobile.ts` (`LEGACY_LOGIN_LABEL`, `legacyPlistPath`; in `loginItemInstall`, `loginItemRemove`, `loginItemState`, `uninstallPlan`) | replacing, reporting and removing the old login item |
| Health name `ga4-mobile-debugger-agent` | `packages/event-engine/src/protocol.ts` (`LEGACY_AGENT_HEALTH_NAME`, `isAgentHealthName`); used by `health()` in `scripts/nexus-mobile.ts` | `status`, `stop` and `start` recognising an old agent |
| Subprotocols `ga4md.v1`, `ga4md.token.<t>` | `packages/event-engine/src/protocol.ts` (`LEGACY_WS_SUBPROTOCOL`, `LEGACY_WS_TOKEN_PROTOCOL_PREFIX`, the second pair in `pickWsProtocol`) | a page loaded before the upgrade reconnecting |
| Meta tag `ga4md-agent-token` | `packages/event-engine/src/token-meta.ts` (`LEGACY_TOKEN_META_NAME`) | a cached page finding its token, and a UI built before M8 getting one |
| Formats `ga4md.session`, `ga4md.event` | `packages/event-engine/src/export-format.ts` (`LEGACY_SESSION_EXPORT_FORMAT`, `LEGACY_EVENT_EXPORT_FORMAT`, the two `format` schemas, `isSessionExportFormat`, `isEventExportFormat`) | importing M7 exports |
| Format `ga4md.rules` | `packages/event-engine/src/qa/rules.ts` (`LEGACY_RULES_FORMAT`, `isRulesFormat`, the `format` schema) | rule sets saved in the database by M7, and M7 rule files. **Before removing it,** rewrite stored rows that still say `ga4md.rules` (a migration), or saved rules stop loading. |
| `localStorage` `ga4md.prefs.v1`, `ga4md.layout.v1` | `apps/web/src/lib/storage-keys.ts` (`LEGACY_PREFS_KEY`, `LEGACY_LAYOUT_KEY`, `adoptLegacyKey`); called from `lib/prefs.ts` and `components/SplitView.tsx` | the theme, package and panel widths across the upgrade |

Not shims, and staying: `docs/technical-spike.md`, the milestone prompts and `docs/clean-machine-test.md` (a Milestone 6 record) keep the old names as history.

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
