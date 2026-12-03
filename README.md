# GA4 Mobile Debugger

Local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices.

**Status:** Milestone 1 (Android capture agent) is complete and verified on a real device. Milestone 0 findings, including the iOS answers: [docs/technical-spike.md](docs/technical-spike.md). The browser UI is Milestone 2.

## Layout

```text
packages/event-engine   shared types + Zod schemas, Android (incremental) and iOS parsers, Vitest tests
packages/capture-agent  adb client, logcat collector, SQLite (node:sqlite) with migrations, Fastify API
fixtures/               redacted real device captures (never commit raw captures)
scripts/redact-fixture.ts
```

## Setup

Requires Node ≥ 25 (it runs `.ts` directly and has `node:sqlite` built in), pnpm, and `adb` (`brew install --cask android-platform-tools`). For iOS: `idevicesyslog` (`brew install libimobiledevice`).

```bash
pnpm install
pnpm test        # Vitest
pnpm typecheck   # tsc --noEmit for every package
```

## Run the Android capture agent

```bash
pnpm agent
```

It listens on `http://127.0.0.1:4173` only. On start it writes a per-launch API token to `~/.ga4-mobile-debugger/agent-token` (mode 0600). The database is `~/.ga4-mobile-debugger/agent.sqlite`. Env overrides: `GA4MD_DATA_DIR`, `GA4MD_PORT`, `GA4MD_ADB`, `GA4MD_ALLOWED_ORIGINS`.

```bash
T=$(cat ~/.ga4-mobile-debugger/agent-token)
curl -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/devices
curl -X POST -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"packageName":"com.example.app"}' http://127.0.0.1:4173/api/devices/<serial>/capture/start
curl -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/capture/status
curl -H "Authorization: Bearer $T" "http://127.0.0.1:4173/api/sessions/<session>/events"
curl -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/events/<event>          # event + raw evidence lines
curl -X POST -H "Authorization: Bearer $T" http://127.0.0.1:4173/api/devices/<serial>/capture/stop
```

What a capture does:

1. Sets `log.tag.FA` and `log.tag.FA-SVC` to `VERBOSE` (and checks them).
2. Starts `adb -s <serial> logcat -v threadtime,year,zone,uid -T <device time> -s FA:V FA-SVC:V`.
3. Force-stops and relaunches the app as Android user 0, so its `App measurement enabled …` line is captured. Pass `"relaunch": false` to skip this. **Keep the phone unlocked**: a relaunch on a locked screen gets paused at once and the app's startup events are not logged.

On stop, or on agent shutdown (Ctrl-C), it restores both tags with `setprop log.tag.FA '""'` and checks them with `getprop`. If the device is unplugged at that moment, the restore is retried automatically when it reconnects; `/api/capture/status` lists any pending restores.

Events are logged by the Google Play services process (`FA-SVC`), which handles every app on the device. The agent attributes them per (pid, thread) as described in the spike doc §2.4, and keeps only the selected package's events from the personal profile. Every raw line is stored, linked to the events, rejected events (`Invalid public event name …`) and diagnostics it produced. Parameter values are the exact logged text, typed `unknown`.

### Endpoints

| Method | Endpoint | |
|---|---|---|
| GET | `/api/health` | no token needed |
| GET | `/api/devices` | `status`: `adb_missing` / `no_device` / `ok`; each device `connected` / `unauthorized` / `offline` / `unknown` |
| POST | `/api/devices/:id/capture/start` | `{ packageName, relaunch? }`; 409 if a capture already runs on the device |
| POST | `/api/devices/:id/capture/stop` | reports the tag restore and whether debug mode is still on |
| GET | `/api/capture/status` | lifecycle state, counts, restarts, collector stderr, pending restores |
| GET | `/api/devices/:id/debug-mode` | current `debug.firebase.analytics.app` value |
| POST | `/api/devices/:id/debug-mode/enable` | `{ packageName, acknowledgeProductionImpact: true }` |
| POST | `/api/devices/:id/debug-mode/disable` | `setprop debug.firebase.analytics.app .none.` |
| GET | `/api/sessions`, `/api/sessions/:id` | |
| GET | `/api/sessions/:id/events`, `/rejected-events`, `/diagnostics`, `/raw-records` | |
| GET | `/api/events/:id` | normalized event + raw evidence |
| DELETE | `/api/sessions/:id` | 409 while the capture runs |

Security: loopback only, `Host` must be the loopback address, a foreign `Origin` is refused, every route except health needs the token, and bodies must be JSON. Only fixed command templates reach adb, as argument arrays; package names are validated before they reach `adb shell`.

### Firebase debug mode (Android): explicit opt-in only

Not needed for capture: verbose logging alone shows every event in real time. Debug mode makes uploads immediate and so produces typed upload dumps quickly. **On a production build it sends `debug_mode` events to the production GA4 property, and those events still land in the BigQuery export.** It persists until disabled.

```bash
adb shell setprop debug.firebase.analytics.app <package>
adb shell setprop debug.firebase.analytics.app .none.   # disable
```

### Troubleshooting

| Symptom | Fix |
|---|---|
| `adb_missing` | Install platform-tools or set `GA4MD_ADB`. |
| device `unauthorized` | Unlock the phone and accept "Allow USB debugging?". |
| `pm` SecurityException | The agent always passes `--user 0` (devices with a work profile need it). |
| capture state `device_disconnected` | Reconnect the cable. The collector resumes where it stopped, without duplicates. |
| `failed` with `collector_failed` | logcat exited repeatedly; see `stderrTail` in `/api/capture/status`. Tags are restored anyway. |
| tags left VERBOSE (agent killed with SIGKILL) | Restored automatically on the next agent start when the device is connected, or run `adb shell setprop log.tag.FA '""'` and the same for `log.tag.FA-SVC`. |

## iOS: capture by hand (agent support is Milestone 5)

**Events only appear while the app is in Firebase debug mode** (spike doc §3.3). With Developer Mode on:

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer   # if xcode-select points at the CLT
xcrun devicectl device info apps --device <id> --include-all-apps
xcrun devicectl device process launch --terminate-existing --device <id> <bundle-id> -- -FIRDebugEnabled   # note the --
idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics      # do NOT use -p <process>: it printed nothing
```

`-- -FIRDebugDisabled` turns debug mode off for that launch only (Firebase iOS SDK 12.12.0). Look for `[FirebaseAnalytics][I-ACS023051] Logging event:` records. Different apps can share a process name; attribute records by pid.

## Fixtures

Captured device logs must be redacted before committing:

```bash
pnpm redact <raw.log> fixtures/<platform>/<name>.log
pnpm parse:android fixtures/android/<file>.log [package] [--json]
```
