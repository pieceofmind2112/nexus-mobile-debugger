# Milestone 9: remove the `legacy-ga4md` shims

You are continuing work on **Nexus Mobile** (formerly GA4 Mobile Debugger), a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–8 are merged. Read `README.md`, `docs/roadmap.md` (the *Remove in M9* table) and `docs/milestone-8-prompt.md` first.

Milestone 8 renamed every `ga4md` identifier to `nexus-mobile` and kept the old names working for one release through shims, each marked `// legacy-ga4md:` and listed under *Remove in M9* in `docs/roadmap.md`. **Milestone 9 removes those shims.** After it, the code reads and writes only the new names.

**Before anything else:** check that `main` contains the Milestone 8 commit (`git merge-base --is-ancestor 3549bf4 origin/main`). If it does not, stop and tell me. Then start a new branch, `milestone-9-remove-shims`, from `main`, and save this brief as `docs/milestone-9-prompt.md` on it.

## Decisions already made (do not reopen them)

- **Removal only.** No behaviour change for anyone already on M8. No new features, no UI change except text that names an old identifier.
- **Upgrading from M7 or older now goes through M8.** M9 does not find, adopt, report or delete `~/.ga4-mobile-debugger`, and does not read old environment variables, old file formats, old storage keys or the old login item. Do **not** add a detector or warning for an M7 install: it would bring the old names back into the code. The README says what to do instead (below).
- **One exception, a database migration:** before the `ga4md.rules` reader goes, add a schema migration (the next version after 7) that rewrites any stored `ga4md.rules` format id to `nexus-mobile.rules`, in `rule_sets.json` and in any other stored JSON that embeds a rule set or a format id (check every table; say what you found in your plan). The migration is idempotent and a no-op when nothing matches. It is the only place the old id may still appear in code, marked with a plain comment explaining why (no `legacy-ga4md` marker).
- **Files exported by M7** (`ga4md.session`, `ga4md.event`, `ga4md.rules`) can no longer be imported. They get the existing errors (`not_a_session_export`, `not_a_rule_set`, and whatever the event-file path returns today); do not add a special message for the old ids.
- **No protocol version bump**, no new dependencies, no schema change other than the migration above.

## What to remove

Start from `git grep -n legacy-ga4md` and the *Remove in M9* table; report anything the grep finds that the table misses. In short:

| Shim | Where |
| --- | --- |
| `bin/ga4md` | delete the file |
| `GA4MD_NODE` fallback | `bin/nexus-mobile` |
| `GA4MD_*` fallback, `config.legacy_env` | `packages/event-engine/src/env.ts` (`LEGACY_ENV_PREFIX`, the fallback in `envValue`, `legacyEnvUses`, `legacyEnvNotice`, the old-name filter in `withCurrentEnvNames`) and every caller: `agent.ts`, `main.ts`, `scripts/nexus-mobile.ts`, `scripts/dev.ts`, `apps/web/vite.config.ts` |
| `~/.ga4-mobile-debugger` location | `packages/event-engine/src/data-dir.ts` (`LEGACY_DATA_DIR_NAME`, source `legacy_env` and `legacy_default`, `legacyDir`, `legacyLeftOver`) |
| Data directory adoption | `packages/capture-agent/src/runtime/data-dir.ts` (`adoptLegacyDataDir`, `Adoption`), `agent.ts` (`location`, `legacyEnv`), log codes `data_dir.adopted`, `data_dir.adopt_skipped`, `config.legacy_env` in `runtime/logger.ts` |
| Launcher: old data directory | `scripts/nexus-mobile.ts` (`dataDirNotes`, `adoptForLauncher`, `adoptionLine`, the second entry of `dataDirs` in `uninstall`) |
| `local.ga4md.agent` | `scripts/nexus-mobile.ts` (`LEGACY_LOGIN_LABEL`, `legacyPlistPath`, and their use in `loginItemInstall`, `loginItemRemove`, `loginItemState`, `uninstallPlan`) |
| Health name `ga4-mobile-debugger-agent` | `packages/event-engine/src/protocol.ts` (`LEGACY_AGENT_HEALTH_NAME`; `isAgentHealthName` becomes a plain comparison or goes away) |
| Subprotocols `ga4md.v1`, `ga4md.token.<t>` | `protocol.ts` (`LEGACY_WS_SUBPROTOCOL`, `LEGACY_WS_TOKEN_PROTOCOL_PREFIX`, the second pair in `pickWsProtocol`) |
| Meta tag `ga4md-agent-token` | `packages/event-engine/src/token-meta.ts` (`LEGACY_TOKEN_META_NAME`) |
| Formats `ga4md.session`, `ga4md.event` | `packages/event-engine/src/export-format.ts` (`LEGACY_*`, the transforming `format` schemas, `isSessionExportFormat`, `isEventExportFormat`) |
| Format `ga4md.rules` | `packages/event-engine/src/qa/rules.ts` (`LEGACY_RULES_FORMAT`, `isRulesFormat`, the `format` schema). **Migration first** (above). |
| `localStorage` `ga4md.prefs.v1`, `ga4md.layout.v1` | `apps/web/src/lib/storage-keys.ts` (`LEGACY_*`, `adoptLegacyKey`) and its callers in `lib/prefs.ts`, `components/SplitView.tsx` |

Where a helper only existed for a shim (`pickWsProtocol`'s pair matching, `isRulesFormat`, `adoptLegacyKey`, the `DataDirLocation` fields), simplify it back to the plain form rather than leaving a one-branch wrapper. Keep the parts M8 added that are not shims: the `envValue` helper as the single place env vars are read, `withCurrentEnvNames` if it still has a job (otherwise remove it), `locateDataDir`, `TOKEN_META_NAME`, `AGENT_HEALTH_NAME`, and the storage-key constants.

Do not change the contents of the data directory (`agent.sqlite`, `agent-token`, `agent.lock`, `logs/`, `backups/`) beyond the migration.

## Docs

- **README:**
  - remove the M8 compatibility notes: the status line's "old names keep working", the adoption note on `NEXUS_MOBILE_DATA_DIR` and the `GA4MD_*` paragraph under the env table, the `~/bin/ga4md` advice, and the Milestone 7 directory in *Uninstall*;
  - replace *Upgrading from Milestone 7 or earlier* with a short section: an M7 (or older) install must first run M8 once — check out the Milestone 8 merge commit (name it: find it with `git log --merges` on `main`), run `bin/nexus-mobile start` until it reports `data_dir.adopted`, stop it, run `bin/nexus-mobile login-item install` if a login item existed, then update to M9. Say plainly that M9 started on an M7 install creates a new, empty `~/.nexus-mobile` and leaves the old directory where it is, untouched; and that M7 exports cannot be imported by M9;
  - the M9 status line.
- **`docs/roadmap.md`:** replace *Remove in M9* with a short *Done in Milestone 9* note; keep the other sections as they are.
- **Historical docs stay unchanged:** `docs/technical-spike.md`, `docs/clean-machine-test.md` and the milestone prompts.

## Ground rules (unchanged, and they still apply)

- **Ask me before:**
  - installing any dependency (npm or Homebrew);
  - enabling Firebase debug mode on any device or app;
  - launching any app with devicectl;
  - installing anything outside the repo (LaunchAgents, files in `~/Library`, `~/bin` or `/usr/local`);
  - committing. **Commit only when I say so.**
- **Debug mode** sends `debug_mode` events to the **production** GA4 property, on both platforms. Never enable it on the App Store build (`com.cfahome.play`), on `com.chickfila.play`, or on any other app without asking me first. (It is currently on in `com.tactic.cfaplaypilot` from M5; leave it as it is.)
- **System settings:** never run `xcode-select -s` or `sudo`, and never change system or security settings. Use `DEVELOPER_DIR`.
- **Data dir:** my real data now lives in `~/.nexus-mobile` (moved there by the M8 agent; schema v7, no login item installed). `~/.ga4-mobile-debugger` no longer exists.
  - never delete, move, rename or migrate `~/.nexus-mobile`, and never start an agent on it: the M9 agent would run the new migration on my real database;
  - all migration, recovery, deletion and upgrade tests use a scratch `HOME` or an explicit `NEXUS_MOBILE_DATA_DIR` in scratch space;
  - if a check needs a running agent, start it with an explicit scratch data dir. After merge I will run M9 on my real data myself.
- **Login item:** tests use the existing fake launchctl and a fake home. **Do not install or remove a real LaunchAgent**, and do not touch `~/Library`, without asking me first.
- **Device data:**
  - use only real device output; don't invent log formats;
  - keep full raw device logs out of the repo; committed fixtures must go through `pnpm redact`;
  - exported sessions contain raw logs: never commit one unredacted;
  - application logs must not contain captured values.
- **GA4 acceptance:** do not claim that local logging, debug mode or a passing rule proves that the GA4 backend accepted an event.
- **Network:** no cloud services, Docker or message brokers. Loopback only; never bind `0.0.0.0`. No telemetry, update checks or web fonts from a CDN.
- **UI rules from M2–M8:** captured values render as text, never HTML; unknown types stay unknown; never coerce a raw value; show raw and normalized side by side.
- **Phone state:** keep the phone **unlocked** and trusted when capture starts. If it is locked or asks *Trust This Computer?*, ask me to handle it.
- **No regressions:**
  - Android and iOS capture, pause and resume, QA rules, export/import of M8 files, retention, recovery, the launcher and the login item must not regress;
  - the existing **572 tests** keep passing, except tests that check a shim: delete those, and turn the ones that checked "old name accepted" into "old name rejected" where that is now the behaviour (old subprotocol pair → 401, `ga4md.session` import → rejected, `GA4MD_PORT` alone → ignored). List every deleted or changed test in the PR, grouped by shim.

## Tests and verification

- **Unit tests** for:
  - the migration: a database with `ga4md.rules` rows (and any other stored old id you found) is rewritten; a second run changes nothing; a database with none is untouched; saved rules load and evaluate the same after it;
  - `envValue`: only `NEXUS_MOBILE_*` is read; a `GA4MD_*` variable alone has no effect and is not logged;
  - `locateDataDir`: `NEXUS_MOBILE_DATA_DIR`, else `~/.nexus-mobile`; a scratch home holding only `~/.ga4-mobile-debugger` gets a new `~/.nexus-mobile`, and the old directory is not read, moved, changed or deleted (compare inode, mtime and file list before and after an agent start);
  - the launcher: `status`, `stop`, `uninstall` and `login-item install|remove|status` mention and touch only the new label and directory (fake launchctl, fake home with an old plist present: it is left alone);
  - the WebSocket upgrade: the new pair works; the old pair and a mixed pair get 401;
  - import: `nexus-mobile.*` files import; `ga4md.*` files are rejected with the existing errors;
  - the web: prefs and layout read only the new keys; an old key is ignored and left in place.
- **The leftover scan becomes strict:** `git grep` for `ga4md`, `GA4MD_`, `ga4-mobile-debugger` and `legacy-ga4md` in `apps/`, `packages/`, `scripts/` and `bin/` finds nothing, except the migration and the tests that prove old names are rejected (build those strings so the scan can tell them apart, or allow-list exactly those files, and say which). Docs are not scanned.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web` pass; the web bundle is the same size as M8 or smaller.
- **End to end, with a scratch `HOME`:**
  1. from the Milestone 8 merge commit (`git archive` into scratch space), start the M8 agent with a scratch `HOME`; seed one session from a redacted fixture and save a rule set; force one stored row to the old `ga4md.rules` id so the migration has work to do; stop it;
  2. start the M9 agent with the same scratch `HOME`: the migration runs (`db.migrated`, backup in `backups/`), the session and rules are intact and load as `nexus-mobile.rules`, `nexus-mobile status` is clean, and an export contains no old name;
  3. a second scratch `HOME` holding only an old `~/.ga4-mobile-debugger`: the M9 agent creates an empty `~/.nexus-mobile` and leaves the old directory exactly as it was.
- **Galaxy S21:** a short capture of `com.chickfila.play` with **verbose logging only, no debug mode**, on a scratch data dir: start, pause, resume, stop. Confirm the log tags are restored.
- **Optional, if I'm available to use the app during the pause:** the iPhone 16 Pro stream-only pause test with `com.tactic.cfaplaypilot` *in use* during the pause (still open from M7, see the roadmap). Confirm that nothing logged inside the pause is stored after the resume.

## Deliverables

1. The removal on `milestone-9-remove-shims`, **uncommitted** until I say so.
2. README and `docs/roadmap.md` updates as above.
3. A short report:
   - every shim removed, and what simplified with it;
   - the migration, what it rewrites, and the result on the scratch database;
   - which tests were deleted or changed and why;
   - the strict leftover-scan result;
   - the end-to-end result for both scratch homes;
   - the device check;
   - anything still open, including the exact steps I should follow to run M9 on my real data after merge.

Before you start writing code, send me a short plan:
- the order of work (the migration before the `ga4md.rules` reader goes);
- the final removal list, with anything the new `git grep` found;
- what the migration rewrites, after checking every table for stored old ids;
- which helpers you will simplify or delete;
- how you will test without touching my real data.

Then wait for my approval.
