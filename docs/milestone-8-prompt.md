# Milestone 8: retire the `ga4md` identifiers

You are continuing work on **Nexus Mobile** (formerly GA4 Mobile Debugger), a local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices. Repo: `pieceofmind2112/nexus-mobile-debugger`. Milestones 0–7 are merged. Read `README.md`, `docs/roadmap.md` (the rename table under *Next milestone after M7*) and `docs/technical-spike.md` first.

The product is already called Nexus Mobile in the UI and docs. Milestone 8 renames the **identifiers** that still use the old name: the command, environment variables, data directory, LaunchAgent, health name, file formats, WebSocket subprotocols, meta tag, package names, browser storage keys and file names.

**Do this without breaking an existing install.** Someone who upgrades must keep their sessions, rules, settings, login item and scripts. Files and pages from the old version must still work.

Start a new branch, `milestone-8-rename`, from `main`.

## Decisions already made (do not reopen them)

- **New names:**
  - `nexus-mobile`: the command, ids and file prefixes;
  - `NEXUS_MOBILE_`: the environment variables;
  - `@nexus-mobile/*`: the packages.
- **Behaviour does not change.** This milestone is renames, compatibility shims and docs only. No UI change except the names the user can see (file names, help text).
- **Old names keep working for one release, M8**, each through a shim that is easy to find and remove later. Mark every shim with a `// legacy-ga4md:` comment, and list them in `docs/roadmap.md` under a new *Remove in M9* heading.
- **New files are written only with the new names.** Old names are read, accepted or migrated, never written.
- **No protocol version bump:** the WebSocket message format does not change. Only the subprotocol names do, and the agent accepts both.

## What to rename

Inventory taken from `main` at the M7 merge. Before you start, `git grep` again for `ga4md`, `GA4MD_` and `ga4-mobile-debugger` to check nothing is missing; report anything new in your plan.

| Old | New | Compatibility for M8 |
|---|---|---|
| `bin/ga4md`, `scripts/ga4md.ts`, usage text `ga4md …` | `bin/nexus-mobile`, `scripts/nexus-mobile.ts` | Keep `bin/ga4md` as a thin wrapper that prints one deprecation line to stderr and runs `bin/nexus-mobile` with the same arguments and exit code. |
| `GA4MD_*`: `PORT`, `DATA_DIR`, `DEVELOPER_DIR`, `IDEVICE_DIR`, `ADB`, `NODE`, `LOG_CONSOLE`, `LOG_LEVEL`, `ALLOWED_ORIGINS`, `WEB_DIST` | `NEXUS_MOBILE_*` | Read the new name first, then the old one, in **one** helper used everywhere: agent, launcher, `bin/` scripts, `vite.config.ts`, `scripts/dev.ts`. If only the old one is set, log `config.legacy_env` once (the variable name, never its value). The security test that forbids `GA4MD_HOST` must forbid `NEXUS_MOBILE_HOST` too. |
| `~/.ga4-mobile-debugger` (`runtime/data-dir.ts`, `vite.config.ts`) | `~/.nexus-mobile` | See *Data directory* below. |
| `local.ga4md.agent` (plist label and file) | `local.nexus-mobile.agent` | `login-item install` removes the old plist (bootout first) and installs the new one; `status` and `remove` handle both. See *Login item* below. |
| `/api/health` name `ga4-mobile-debugger-agent` | `nexus-mobile-agent` | `status`, `stop` and the start-time "already running" check accept both, so a new launcher can stop an old agent and the reverse. |
| export formats `ga4md.session`, `ga4md.event`, `ga4md.rules` | `nexus-mobile.session`, `.event`, `.rules` | Import, `rulesFromFile` and the QA file reader accept both. Exports write the new id. `formatVersion` numbers are unchanged. The README must say that files exported by M8 cannot be imported by M7 or older. |
| subprotocols `ga4md.v1` and `ga4md.token.<t>` | `nexus-mobile.v1` and `nexus-mobile.token.<t>` | The agent accepts either pair and answers with the protocol name the client offered. The UI offers only the new pair. Tests cover a client offering the old pair. |
| meta tag `ga4md-agent-token` (`index.html`, `vite.config.ts` plugin, the agent's injection, `lib/token.ts`) | `nexus-mobile-agent-token` | The UI and agent ship together, so no shim is needed. `fetchAgentToken` may still read the old name, for a page cached across the upgrade. |
| `localStorage` `ga4md.prefs.v1` and `ga4md.layout.v1` | `nexus-mobile.prefs.v1` and `nexus-mobile.layout.v1` | On first read, if the new key is missing and the old one is present, copy it, then remove the old key. A bad old value is ignored, as today. The theme and package name survive the upgrade. |
| download names `ga4md-session-…`, `ga4md-event-…`, `ga4md-events-….csv`, `ga4md-rules-….json` (web and the agent's `content-disposition`) | `nexus-mobile-…` | None needed. |
| temp dirs `ga4md-devicectl-…` (`adapters/ios/tools.ts`); test scratch prefixes `ga4md-m6-…`, `ga4md-idevice-…`, `ga4md-web-…` | `nexus-mobile-…` | None needed. |
| packages `ga4-mobile-debugger`, `@ga4md/event-engine`, `@ga4md/capture-agent`, `@ga4md/web` | `nexus-mobile-debugger`, `@nexus-mobile/…` | Update every import, `pnpm --filter`, the tsconfig paths and `pnpm-lock.yaml` with `pnpm install --offline` (or `--frozen-lockfile=false` with no new packages). **No new dependencies.** |

Do **not** rename the contents of the user's data directory (`agent.sqlite`, `agent-token`, `agent.lock`, `logs/`, `backups/`), the database schema, or the redaction rule names. They carry no old product name.

## Data directory

This is the only part that touches user data. Get it right before anything else.

- **Resolution order:**
  1. `NEXUS_MOBILE_DATA_DIR`;
  2. `GA4MD_DATA_DIR`;
  3. `~/.nexus-mobile`, if it exists;
  4. otherwise, if `~/.ga4-mobile-debugger` exists, **adopt it** (below);
  5. otherwise create `~/.nexus-mobile`.
- **Adopting the old directory**, at agent start, before the database opens:
  - only when the old dir is a real directory owned by the user (the existing `data_dir_unsafe` checks) **and** its `agent.lock` is not held by a live agent;
  - adopt with a single `rename()` on the same filesystem. Never copy-and-delete, and never delete anything;
  - if the rename fails, or a live agent holds the old lock, **keep using the old directory** for this run, log `data_dir.adopt_skipped` with the reason, and say so in `nexus-mobile status`;
  - on success, log `data_dir.adopted` (old and new paths), and keep the 0700/0600 permissions;
  - do not leave a symlink behind: the agent refuses a symlinked data dir.
- **Launcher:** `status`, `logs` and `uninstall` find whichever directory is in use. `uninstall --delete-data` still asks for the confirmation phrase and names the exact path. It never deletes both directories at once without listing both.
- **Never run this against my real data directory.** Test adoption only with a fake `HOME` (or explicit data-dir variables) in scratch space. After merge I will run the new agent on my real data myself.

## Login item

- `login-item install` with an old `local.ga4md.agent` plist present: bootout the old label, remove the old plist, write the new plist, bootstrap the new label. Report all four steps.
- The new plist's environment uses the `NEXUS_MOBILE_*` names.
- Tests use the existing fake launchctl and a fake home. **Do not install or remove a real LaunchAgent**, and do not touch `~/Library`, without asking me first.

## Docs

- **README:**
  - every command, variable, path and file name uses the new names;
  - a short *Upgrading from M7 or earlier* section: what is adopted or migrated automatically, which old names still work in M8 and when they stop, and what to run (`nexus-mobile login-item install`) if a login item exists;
  - the M8 status line.
- **`docs/roadmap.md`:**
  - remove the rename table, or mark it done;
  - add *Remove in M9*, listing every `legacy-ga4md` shim.
- **`docs/technical-spike.md` and the older milestone prompts are historical:** leave them unchanged.

## Ground rules (unchanged, and they still apply)

- **Ask me before:**
  - installing any dependency (npm or Homebrew);
  - enabling Firebase debug mode on any device or app;
  - launching any app with devicectl;
  - installing anything outside the repo (LaunchAgents, files in `~/Library`, `~/bin` or `/usr/local`);
  - committing. **Commit only when I say so.**
- **Debug mode** sends `debug_mode` events to the **production** GA4 property, on both platforms. Never enable it on the App Store build (`com.cfahome.play`), on `com.chickfila.play`, or on any other app without asking me first. (It is currently on in `com.tactic.cfaplaypilot` from M5; leave it as it is.)
- **System settings:** never run `xcode-select -s` or `sudo`, and never change system or security settings. Use `DEVELOPER_DIR`.
- **Data dir:**
  - never delete, move, rename or migrate my real data dir (`~/.ga4-mobile-debugger`), and never start an agent that could adopt it;
  - all adoption, migration, recovery and deletion tests use a scratch `HOME` or explicit data-dir variables in scratch space;
  - if a check needs a running agent, start it with an explicit scratch data dir.
- **Device data:**
  - use only real device output; don't invent log formats;
  - keep full raw device logs out of the repo; committed fixtures must go through `pnpm redact`;
  - exported sessions contain raw logs: never commit one unredacted;
  - application logs must not contain captured values.
- **GA4 acceptance:** do not claim that local logging, debug mode or a passing rule proves that the GA4 backend accepted an event.
- **Network:** no cloud services, Docker or message brokers. Loopback only; never bind `0.0.0.0`. No telemetry, update checks or web fonts from a CDN.
- **UI rules from M2–M7:** captured values render as text, never HTML; unknown types stay unknown; never coerce a raw value; show raw and normalized side by side.
- **Phone state:** keep the phone **unlocked** and trusted when capture starts. If it is locked or asks *Trust This Computer?*, ask me to handle it.
- **No regressions:**
  - Android and iOS capture, pause and resume, QA rules, export/import, retention, recovery, the launcher and the login item must not regress;
  - the existing **505 tests** keep passing;
  - change a test only when what it checks was deliberately renamed (an id, a path, a file name), and list those tests in the PR, grouped by rename.

## Tests and verification

- **Unit tests** for:
  - the env helper: new name wins; old name used and logged once; neither set;
  - data-dir resolution and adoption:
    - new dir present;
    - old dir only, adopted by `rename()`;
    - old dir locked by a live agent, skipped;
    - rename failure, skipped;
    - old dir that is a symlink or owned by someone else, refused;
    - both present: the new one is used and the old one is left alone and reported by `status`;
  - the health-name checks in `status`, `stop` and the already-running check, for both names;
  - import of `ga4md.*` and `nexus-mobile.*` files (session, event, rules), with exports writing the new ids;
  - the WebSocket upgrade with the old and the new subprotocol pair, plus a wrong token for each;
  - the `localStorage` migration of prefs and layout;
  - `login-item install` replacing an old plist, with the fake launchctl and a fake home;
  - `bin/ga4md` forwarding arguments and exit code, and printing the deprecation line.
- **A leftover scan as a test:** `git grep` for `ga4md`, `GA4MD_` and `ga4-mobile-debugger` in `apps/`, `packages/`, `scripts/` and `bin/` matches only lines in or next to a `legacy-ga4md` shim, or in tests that check a shim.
- **Checks:** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:web` pass, and the web bundle size is unchanged within a few hundred bytes of M7.
- **End to end, with a scratch `HOME`:**
  1. start the M7 agent from `main` to create an old-style data dir with one session (seed it from a redacted fixture);
  2. stop it;
  3. start the M8 agent with the same scratch `HOME`. Confirm the dir was adopted, the session and rules are intact, `nexus-mobile status` reports it, and `bin/ga4md status` still works.
- **Galaxy S21:** a short capture of `com.chickfila.play` with **verbose logging only, no debug mode**, on a scratch data dir: start, pause, resume, stop. Confirm the log tags are restored.
- **Optional, if I'm available to use the app during the pause:** the iPhone 16 Pro stream-only pause test with `com.tactic.cfaplaypilot` *in use* during the pause, which the M7 roadmap leaves open. Confirm that nothing logged inside the pause is stored after the resume.

## Deliverables

1. The rename on `milestone-8-rename`, **uncommitted** until I say so.
2. README and `docs/roadmap.md` updates as above.
3. A short report:
   - every rename and its shim;
   - which tests changed and why;
   - the leftover-scan result;
   - the end-to-end adoption result;
   - the device check;
   - anything still open, including the exact steps I should follow to move my real data dir and login item after merge.

Before you start writing code, send me a short plan:
- the order of work (data dir and env helper first);
- the final rename table, with anything the new `git grep` found;
- the shims and where each lives;
- how you will test adoption without touching my real data.

Then wait for my approval.
