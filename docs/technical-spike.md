# Technical spike: Firebase Analytics capture from physical devices

**Date:** 2026-12-03 · **Milestone:** 0 (feasibility), iOS section updated after the Milestone 1 follow-up the same day · **Parser versions:** Android `1.0.0`, iOS `0.2.0` (were `0.1.0-spike`)

## Verdict

| Platform | Classification | Summary |
|---|---|---|
| **Android** | **Proven** | Real events and all of their parameters were captured over USB from a **production Play Store build** using only the documented verbose-logging props. They are parsed and attributed to the right app package. No debug mode or app changes were needed. |
| **iOS** | **Proven, with debug mode as a hard requirement** | Real events and all of their parameters stream over USB with `idevicesyslog -m FirebaseAnalytics`, from a **TestFlight build** (multi-line records verified intact). **`Logging event` records only appear while the app is in Firebase debug mode**: with `-FIRDebugDisabled` the SDK prints no Debug-level records at all. `xcrun devicectl … process launch … -- -FIRDebugEnabled` works on the TestFlight build (needs Developer Mode and the `--` separator). `-FIRDebugDisabled` only applies to the launch it is passed to on this build (see §3.3). |

**Status:** Milestone 1 (Android capture agent) is built and was verified live on the Galaxy on 2026-12-03 (§2.7). **Recommended next step:** Milestone 2 (browser UI). Before Milestone 5 (iOS), use §3.3.

---

## 1. Environment tested

| Item | Value |
|---|---|
| Host | macOS 27.2.1 (26B131), Apple Silicon |
| Node / pnpm | v25.7.0 / 12.4.1 (Node runs `.ts` directly via type stripping) |
| adb | 1.0.41, platform-tools 37.0.3 (installed via `brew install --cask android-platform-tools`) |
| libimobiledevice | 1.4.0 (`brew install libimobiledevice`, provides `idevicesyslog`) |
| Xcode | 16.2 (16C5032a) at `/Applications/Xcode.app`. **`xcode-select` points at Command Line Tools**, so `xcrun devicectl` only works with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. |
| Android device | Samsung Galaxy S21 (SM-G991U1), Android 15 / SDK 35, has a Work Profile (user 10) |
| Android app | `com.chickfila.play` 2026.6.1 (versionCode 422), Play Store install, non-debuggable, Unity |
| Android measurement | App-bundled measurement `196007`; Google Play services `26.45.31` (measurement service `264531`) |
| iOS device | iPhone 16 Pro (iPhone17,1), iOS 27.2.1 (24B156). Developer Mode disabled for §3.1–3.2, **enabled** for §3.3 |
| iOS app | CFA Play TestFlight, bundle ID `com.tactic.cfaplaypilot`, version 2027.0.0 (build 423), Unity. Process name `CFAPlay(UnityFramework)`. The App Store CFA Play (`com.cfahome.play` 2026.6.1, build 422) is also installed and runs under the **same** process name |
| devicectl | 397.28 (Xcode 16.2), via `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` |
| iOS Firebase SDK | 12.12.0 (printed on every log line) |

Firebase docs re-checked on 2026-12-03 ([DebugView](https://firebase.google.com/docs/analytics/debugview), [Android events](https://firebase.google.com/docs/analytics/android/events)). Every Android command in the brief is correct as written, including the disable command `adb shell setprop debug.firebase.analytics.app .none.`. Debug mode persists until it is explicitly disabled; on iOS, see §3.3 for how `-FIRDebugDisabled` actually behaved on SDK 12.12.0. The docs show **no sample log output**, so every format below comes from the devices themselves.

---

## 2. Android findings

### 2.1 Commands used

```bash
adb shell setprop log.tag.FA VERBOSE
adb shell setprop log.tag.FA-SVC VERBOSE
adb logcat -v threadtime,year,zone,uid -s FA:V FA-SVC:V      # recommended
adb logcat -v time -s FA FA-SVC                              # documented; works but lossy
# after the spike:
adb shell setprop log.tag.FA '""'
adb shell setprop log.tag.FA-SVC '""'
```

**Debug mode was never enabled on Android.** The user chose verbose logging only, because the device has the production app and debug mode would send `debug_mode` events to the production GA4 property. Verbose logging alone was enough to capture every event. Afterwards, `debug.firebase.analytics.app`, `log.tag.FA` and `log.tag.FA-SVC` were all confirmed empty.

Use `-v threadtime,year,zone,uid` rather than the documented `-v time`. It adds the year, the UTC offset, the thread id (needed for attribution, §2.4) and the uid. `-v time` has no year, no zone and no tid.

### 2.2 Which records contain events

Event data is **not logged by the app process**. The app's process (tag `FA`) hands events to the **Google Play services measurement service** (`com.google.android.gms`, tag `FA-SVC`, a different pid). That service prints the event:

```text
2026-12-03 11:17:07.534 -0600 10248  3712  6447 V FA-SVC  : Populate EES config from database on cache miss. appId: com.chickfila.play
2026-12-03 11:17:07.534 -0600 10248  3712  6447 V FA-SVC  : Parsed config. version, gmp_app_id: 1792583837685701, 1:000000000001:android:0000000000000001
2026-12-03 11:17:07.534 -0600 10248  3712  6447 V FA-SVC  : EES not loaded for: com.chickfila.play
2026-12-03 11:17:07.536 -0600 10248  3712  6447 V FA-SVC  : Logging event: origin=app,name=cowz_world_start,params=Bundle[{number_of_players=1, userDeviceCategory=mobile, entry_point=utility nav, ga_event_origin(_o)=app, ga_screen_class(_sc)=UnityPlayerActivity, ga_screen_id(_si)=2185519229979490817, ga_screen(_sn)=build_only_holiday, timestamp=1/1/0001 12:00:00 AM +00:00, event_count=1, first_time_user=False, session_id=00000000-0000-4000-8000-000000000001}]
```

The useful record kinds:

| Record | Process | What it gives |
|---|---|---|
| `Logging event: origin=…,name=…,params=Bundle[{…}]` | gms (`FA-SVC`) | **The event, in real time.** One line per event. Reserved names appear as `display(_short)`, e.g. `screen_view(_vs)`, `ga_screen(_sn)`. |
| `Parsed config. version, gmp_app_id: V, G` | gms | Which Firebase app the next event belongs to (§2.4). |
| `App measurement enabled for app package, google app id: PKG, G` | app (`FA`) | Maps `gmp_app_id` → package name. |
| `Invalid public event name. Event will not be logged (FE): NAME` | app (`FA`, level E) | **Events the SDK rejected.** Found a real one: CFA Play logs `age-requested`, which is rejected for its hyphen and replaced by an `error(_err)` event. |
| `batch { … } // End-of-batch` | gms | Multi-line protobuf-text dump written **at upload time**, with **typed** values (`string_value`, `int_value`, …), `app_id` and `timestamp_millis` per event. |
| `Logging screen view with name, class: …` | app | Screen-view intent, before the event is processed. |

### 2.3 Parameter types: lost in real-time lines, available in upload dumps

* `Logging event:` lines print `Bundle.toString()` text. **Types are not recoverable:** `time=0`, `event_count=1`, `first_time_user=False` (a C# string from Unity, not a boolean) and `ga_screen_id=2185…` all look the same. The parser keeps the exact text and sets `type: "unknown"`.
* Values are **not quoted or escaped**. A value containing `, ` is ambiguous with the separator. The parser only splits on `, ` followed by a `key=` pattern and flags any value that still contains `, `. Empty values are kept (`component=`).
* **Parameter order is not the order the app used.** Android `Bundle` is a hash-ordered map, so this is a platform limit: the "preserve parameter order" requirement can't be met from logs. Show parameters in logged order, and don't present it as the app's call order.
* The **upload batch dump is typed**:
  ```text
  param {
    name: previous_app_version(_pv)
    string_value: 54.3.07-34 [0] [PR] 1022292552
  }
  ```
  With verbose logging only, uploads are **batched about every hour** (`Upload scheduled in approximately ms: 3575263`). The one dump captured belonged to the Play Store, not CFA Play. In debug mode, uploads are immediate, so typed data would arrive within seconds. The batch dump also contains `app_instance_id`, `firebase_instance_id`, `resettable_device_id` (the advertising ID) and consent fields, so it needs redaction before any export.

### 2.4 Attributing events to an app (correlation across lines)

`Logging event:` lines do **not** include the package name, and the gms service handles events for **every** app on the device. In this capture CFA Play, Play Store, YouTube, Google app and Play Movies all logged through it. Filtering by the app's pid would miss every event.

Rule observed on every event (per gms pid **and thread id**):

1. Optional `Populate EES config … appId: <package>`
2. `Parsed config. version, gmp_app_id: <version>, <gmp_app_id>`
3. Optional `EES not loaded for: <package>`
4. `Logging event: …`

Attribution uses steps 1–3, cross-checked against the `gmp_app_id → package` map learned from the app-side `App measurement enabled …` line. On this capture it gave **26/26 CFA Play events and 2/2 Play Store events attributed correctly**, with no conflicts. Some auto events (e.g. the first `app_update`) have no `EES` line, so the `gmp_app_id` map is required. The gms thread id changes over time (6447 → 30740), so context is tracked per (pid, tid).

**Streaming caveat:** the `App measurement enabled …` line is printed when the app starts. If capture starts after the app is already running, that line is missed, so the agent should **force-stop and relaunch the app when capture starts** (or rely on the `EES … appId:` lines, which appear on most events).

### 2.5 Nested `items` arrays

**Not answered.** The user confirmed CFA Play sends **no ecommerce events**, so no nested `items` was ever logged. The parser does not guess a format. It keeps any bracketed value raw and attaches a warning. A Java array printed as an identity string (`[Landroid.os.Bundle;@…`) is detected and flagged as "contents not logged". **Closing this needs a test app (or a debug build) that logs `purchase` with `items`.**

### 2.6 What changes across SDK versions

Only one combination was observed: app-side measurement `196007`, gms `264531`. The other apps in the capture used different bundled SDKs (`sdkVersion bundled with app, dynamiteVersion: 133005, 220` for one, `161000, 220` for CFA Play), and **all of them printed the same `Logging event:` format** through the shared gms service. That's encouraging, but it isn't evidence across Firebase SDK releases. The parser is versioned, and every unrecognised `Logging event` variant becomes a diagnostic.

### 2.7 Learned while running the Milestone 1 agent (2026-12-03)

* **Work profile:** the device runs a second Play services process for the work profile (uid `1010248`, user 10). The `-v uid` column tells them apart (numeric uid ÷ 100000 = Android user; `u0_a2` = user 0). In the M0 fixture, one of the two Play Store events came from user 10. The agent keeps only events from the user it launched the app as (user 0) and records the others as `other_profile_event` diagnostics.
* **`logcat -T <epoch>.<ms>` works on this device** and is added to the collector command: the start time on start, the last stored line's time on resume. Without it, logcat replays its ring buffer into a new session. Lines at exactly the resume millisecond are printed again and are de-duplicated by raw text.
* **A real USB unplug** makes `adb logcat` exit with code 255. On reconnect, `adb devices` shows a new `transport_id`, and the agent resumed from the last line with 2 duplicates dropped. Lines the device logged while unplugged are recovered from its ring buffer.
* **A relaunch while the phone is locked** gets the activity paused within ~36 ms (`Screen exposed for less than 1000 ms. Event not sent.`), and the app's startup events (`startup`, `appstate`, …) were not logged. Relaunch with the screen on.
* **Upload batch dumps were not observed for CFA Play.** An upload was scheduled for 12:15:24 (`Upload scheduled in approximately ms: 306114`) but had not run by 12:29, about 14 minutes later, with the phone idle. Without debug mode, typed values may take much longer than the scheduled time. The type-upgrade logic (match on app, name and `timestamp_millis` within ±2 s) is therefore **unverified on a real matching pair**; the ±2 s tolerance is an assumption.

---

## 3. iOS findings

### 3.1 What worked

```bash
brew install libimobiledevice
idevicesyslog --no-colors            # streams the device syslog over USB
idevicesyslog pidlist                # shows CFAPlay and its pid
```

* Works **without Developer Mode and without Xcode**. It uses the lockdown `syslog_relay` service, which only needs the device to be paired and trusted.
* `<Debug>`-level Firebase messages **did** come through. Every Firebase record has a stable header:

```text
Dec  3 11:26:19.021656 CFAPlay(UnityFramework)[38763] <Debug>: 12.12.0 - [FirebaseAnalytics][I-ACS023051] Logging event: origin, name, params: app, cowz_world_start, {
    build = 423;
    entry_point = utility nav;
    event_count = 1;
    first_time_user = False;
    ga_event_origin (_o) = app;
    ga_screen (_sn) = build_only_winter;
    ...
}
```

| Code | Meaning |
|---|---|
| `I-ACS023051` | **Logging event** (origin, name, params) |
| `I-ACS023073` | Debug mode is enabled; event marked debug + real-time |
| `I-ACS023072` | Event logged, with final params incl. `ga_debug(_dbg)` and `ga_realtime(_r)` |
| `I-ACS031029` | Logging screen view (name, class) |
| `I-ACS023087` | User property set |
| `I-ACS023039` / `I-ACS023044` | Batch sent / upload response (204) |

* **The TestFlight build was already in Firebase debug mode** (`I-ACS023073` on every event, `_dbg = 1`). This spike did not change it. Its events were already reaching the production property's DebugView before the spike. (§3.3: on this build, `-FIRDebugDisabled` turns it off only for the launch it is passed to.)
* 16 events were captured and parsed (10 distinct names), plus the SDK's `Event logged` record linked to each one.

### 3.2 iOS format and its limitations

* Multi-line records: one header line, then 4-space-indented `key = value;` lines, then `}`. Messages arrive contiguously in the relay, so continuation lines follow their header directly.
* **Types are not recoverable** (`cost = 0`, `time = 827.366455078125`, `first_time_user = False`). Values are unquoted and unescaped, so a value containing `;` or a newline would be ambiguous.
* **Keys are printed sorted alphabetically**, which is NSDictionary behaviour, not the app's order.
* Empty values print as `component = ;`.
* No nested `items` was observed (same reason as Android).
* The full syslog is **very noisy**: about 2.1M lines in ~4 minutes, roughly 9k lines/s (1.7M lines in the ~3-minute §3.3 Q4 test). Filter with `-m FirebaseAnalytics` (§3.3, Q4), **not** with `-p`.
* CFA Play passes a **`user_id` parameter** (a UUID) on most events. It is redacted in fixtures, and it should be on the default redaction list.
* Each `idevicesyslog` connection stamps records itself: the same record seen by two concurrent connections differs in the microseconds of its header time (e.g. `.039849` vs `.039841`). Don't use the timestamp as a cross-connection identity.
* Rejections are visible on iOS too, at Error level and **even without debug mode**: `[FirebaseAnalytics][I-ACS013002] Event name must contain only letters, numbers, or underscores: age-requested`.

### 3.3 iOS open items: answered (Milestone 1 follow-up, 2026-12-03)

Developer Mode was enabled on the iPhone for these tests. Every `xcrun` call was prefixed with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. Xcode 16.2 / devicectl 397.28 **did work** with iOS 27.2.1: `device info details` reports `developerModeStatus: enabled`, `ddiServicesAvailable: true`, `tunnelState: connected`. Raw syslogs stayed in a temporary folder; only redacted extracts are in `fixtures/ios/`.

**Q1. Does `devicectl device info apps` list the app? How does it map to `CFAPlay`?** Yes.

```bash
xcrun devicectl device info apps --device D407ED50-…          # lists CFA Play only among 4 "developer" apps
xcrun devicectl device info apps --device D407ED50-… --include-all-apps   # 139 apps, both CFA Plays
xcrun devicectl device info processes --device D407ED50-…     # pid -> executable path
```

| Name | Bundle ID | Version (build) | `builtByDeveloper` (as devicectl reports it) | Bundle path |
|---|---|---|---|---|
| CFA Play | `com.tactic.cfaplaypilot` | 2027.0.0 (423) | true | `…/381F6D77-…/CFAPlay.app/` |
| CFA Play | `com.cfahome.play` | 2026.6.1 (422) | false | `…/F38EA894-…/CFAPlay.app/` |

The default listing only shows the TestFlight build; the App Store build needs `--include-all-apps`. **Both apps' executable is `CFAPlay`**, so both log as `CFAPlay(UnityFramework)[pid]`, and at one point both were running (pids 845 and 867). **The process name does not identify the app.** The reliable mapping is pid → `executable` URL from `device info processes` → the app container in `device info apps` → bundle ID. `devicectl device process launch` also returns the new pid and executable path in its JSON output, which identifies the launched process directly.

**Q2. Does `process launch --terminate-existing … -FIRDebugEnabled` work for a TestFlight (distribution) build? And `-FIRDebugDisabled`?**

* As written in the Milestone 0 version of this section, it **fails before reaching the device**: devicectl parses `-FIRDebugEnabled` as its own options and exits with `Error: Missing value for '-l <path>'`.
* With a `--` separator it **works**: `xcrun devicectl device process launch --terminate-existing --device <id> com.tactic.cfaplaypilot -- -FIRDebugEnabled` → rc 0, `Launched application with com.tactic.cfaplaypilot bundle identifier.` devicectl passes the `--` through, so the app's argv is `["--", "-FIRDebugEnabled"]`. The SDK still honours the flag: within ~1 s the new pid logs `[I-ACS023009] Debug logging enabled`, and each event gets `[I-ACS023073] Debug mode is enabled. Marking event as debug and real-time.`
* `-- -FIRDebugDisabled` **also launches**, and that launch has debug mode off (`I-ACS023008 To enable debug logging set … -FIRAnalyticsDebugEnabled`, no Debug-level records). **But it does not persist on this build** (Firebase iOS SDK 12.12.0): the next plain launch (no arguments) is back in debug mode. The app's preferences (read with `devicectl device copy from --domain-type appDataContainer`) show why, as far as the stored keys go:

  | After | `/google/measurement/debug_mode` | `/google/firebase/debug_mode` | Debug mode on that launch |
  |---|---|---|---|
  | `-FIRDebugDisabled` launch | removed | **True** | off |
  | plain launch | True | True | **on** |
  | `-FIRDebugEnabled` launch (restore) | True | True | on |

  The Analytics key is cleared, but the FirebaseCore key stays True and the next plain launch turns Analytics debug mode back on. Whether that is SDK behaviour or something this app does was not determined. Either way, **the agent cannot rely on `-FIRDebugDisabled` to turn debug mode off persistently**; it can only promise "off for this launch".
* Also tried, once: `-- -FIRDebugDisabled -FIRAnalyticsDebugEnabled` (the SDK's own hint for "debug logging" without debug mode). It produced **no** Debug-level records. Debug logging without debug mode is therefore not available, at least in that combination.

**Q3. Without debug mode, do `[I-ACS023051] Logging event` records still reach idevicesyslog?** **No.** On the `-FIRDebugDisabled` launches (pids 972 and 986) the app ran its startup flow (the Error-level `age-requested` rejection was printed), but the SDK printed **only Notice and Error records**: zero `I-ACS023051`, zero `I-ACS023072`, zero Debug-level records of any kind. The plain launches before and after printed the full startup sequence (`startup`, `screen_view`, `activity_start`, `error`). **iOS capture therefore depends on debug mode**, unlike Android, where verbose log tags alone are enough. On a production build that means `debug_mode` events go to the production GA4 property.

*Debug state:* the app was in debug mode before the test. Per the user's choice it was **restored**: it was relaunched with `-FIRDebugEnabled`, and both persisted keys were verified True, as was `Debug mode is enabled` on the next events. **The TestFlight app was left in Firebase debug mode.**

**Q4. Does `idevicesyslog -p CFAPlay -m FirebaseAnalytics` keep continuation lines?** It keeps **nothing**: with `-p CFAPlay` (alone or combined with `-m`), idevicesyslog 1.4.0 printed **no records from the app at all**, in four separate runs, including one with no other relay client connected and one while the user played Cowz World. `-m FirebaseAnalytics` alone does keep them: during that hands-on test it produced 47 `Logging event` records and 188 multi-line records whose header and all 2,250 continuation lines are identical to the unfiltered capture (timestamps aside, see §3.2), with no other records leaking in. A spot test of `-p "CFAPlay(UnityFramework)"` returned lines from other libraries of an exiting CFAPlay process, but none from the relaunched one; `-p` behaviour was not investigated further.

**Recommended iOS capture command (for Milestone 5):**

```bash
idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics
```

Attribute records to an app by **pid**, using `devicectl` (pid → executable → bundle ID), never by process name.

**Guided setup for the first iOS release:** (1) Developer Mode on; (2) the agent launches the app with `devicectl … -- -FIRDebugEnabled`, which enables debug mode persistently (verified); (3) capture with `-m FirebaseAnalytics`; (4) tell the user plainly that this sends `debug_mode` events to the app's GA4 property, and that the agent can turn it off only per launch (`-- -FIRDebugDisabled`), not permanently, on SDK 12.12.0. Without Developer Mode, the agent can still stream, but only from an app that is already in debug mode.

### 3.4 Learned while running the Milestone 5 agent (2026-12-03)

Same iPhone 16 Pro (iOS 27.2.1), libimobiledevice 1.4.0, Xcode 16.2 / devicectl 397.28 through `DEVELOPER_DIR` (`xcode-select` still points at the Command Line Tools and was not changed).

* **idevicesyslog prints its own status lines on stdout.** At start: `[connected:<udid>]`. When the cable is pulled: `[disconnected:<udid>]`, and with `-x` it then exits with code 0 (no stderr). After the iPhone was plugged back in, a new `idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics -x` printed `[connected:<udid>]` again and streamed new records. Nothing logged while unplugged was delivered. The agent stores these lines as `relay_status`, not as device records.
* **devicectl launch JSON:** `devicectl --json-output … device process launch --terminate-existing --device <id> com.tactic.cfaplaypilot -- -FIRDebugEnabled` reports the new pid at `result.process.processIdentifier`, with the `executable` file URL under `result` too (here the TestFlight container `…/381F6D77-…/CFAPlay.app/CFAPlay`). The launched pid (1577) printed I-ACS023007, then I-ACS023008 (the "to disable … -noFIRAnalyticsDebugEnabled" hint) and I-ACS023009 `Debug logging enabled`, and its first events (`startup`, `screen_view`, `activity_start`) arrived with I-ACS023073 within about 2 s.
* **The iPhone's clock is readable over lockdown without Xcode:** `ideviceinfo -k TimeIntervalSince1970` (seconds, with a fraction) and `-k TimeZoneOffsetFromUTC` (`-21600.000000` = UTC−6). Syslog header times matched it (15:09 local = 21:09 UTC).
* **Both CFA Plays were running at once again** (pid 845 in the App Store container `F38EA894-…`, pid 1005 in the TestFlight container `381F6D77-…`). `device info processes` → `device info apps` resolved pid 1005 to `com.tactic.cfaplaypilot`.
* *Debug state:* before anything was launched, a stream-only capture showed the TestFlight app (pid 1005) still in debug mode (I-ACS023073 on every event). With the user's approval it was relaunched **once** with `-FIRDebugEnabled` (pid 1577). **The TestFlight app is still in Firebase debug mode.** The App Store build was not launched.

### 3.5 Learned while hardening the agent (Milestone 6, 2026-12-03)

Galaxy S21 (Android 15, `com.chickfila.play`, verbose logging only) and the same iPhone 16 Pro, with the agent started by `bin/ga4md start --background` on a scratch data dir.

* **SIGKILL does not reach the agent's collectors.** After `kill -9` of the agent mid-capture, its `adb -s <serial> logcat …` child kept running, reparented to launchd. It would only exit with SIGPIPE the next time it wrote a line, which can take a while on an idle phone. The log tags stayed `VERBOSE`. The agent now records each collector's pid (migration 6). The next start sends that pid SIGTERM, but only if its command line still is `adb … -s <serial> logcat` (or `idevicesyslog -u <udid>`). Verified on the S21: the orphaned logcat (pid 91763) was stopped about 10 ms after start (`recovery.collector_stopped`), and both tags were back to empty about 0.3 s later (`recovery.cleanup_done`, checked with `getprop`).
* **Port 4190 cannot be used.** It is on the Fetch standard's blocked-port list (sieve), and Node's `fetch` fails with `bad port`, as browsers do. An agent there would start, but the UI could never reach it. The agent and `ga4md doctor` now refuse every port on that list (`invalid_port`).
* *Debug state (from the log, stream-only, nothing launched):* the TestFlight app (pid 1577, SDK 12.12.0) still marks its events debug + real-time (I-ACS023073), so **it is still in Firebase debug mode**. On the S21, `debug.firebase.analytics.app` was empty before and after; debug mode was not turned on.

## 4. Answers to the spike questions

| Question | Android | iOS |
|---|---|---|
| Which records contain event names and params? | `FA-SVC` `Logging event:` (real time); upload `batch {}` dumps (typed) | `[FirebaseAnalytics][I-ACS023051] Logging event:` (+ `I-ACS023072` final params) |
| Are nested `items` parseable? | **Unknown.** No ecommerce events in the test app | **Unknown.** Same |
| Are types recoverable? | **No** from real-time lines; **yes** from upload dumps (immediate only in debug mode) | **No** |
| Can events be correlated across lines? | Yes. Per (gms pid, tid) context lines, plus the `gmp_app_id → package` map. 28/28 correct on the fixture | Yes. The header and continuation block are contiguous; `I-ACS023072` links by pid + event name. App identity needs pid → bundle via `devicectl` (two apps share `CFAPlay`) |
| What changes across SDK versions? | One combination observed; multiple bundled SDKs shared the same format via gms | One version (12.12.0) observed |
| Viable iOS capture tooling? | n/a | `idevicesyslog -m FirebaseAnalytics` (libimobiledevice 1.4.0): **proven**, continuation lines intact. `-p CFAPlay`: **does not work**. `devicectl … process launch … -- -FIRDebugEnabled`: **works on TestFlight** with Developer Mode. Debug mode is **required** for events to appear |

---

## 5. Fixtures and spike code

All fixtures are real captures, redacted with [`scripts/redact-fixture.ts`](../scripts/redact-fixture.ts). It does deterministic, shape-preserving replacement of `gmp_app_id`s, UUIDs (advertising ID, `user_id`, app session IDs), `ga_session_id`, instance IDs, cert hash and consent fields. Only `FA`/`FA-SVC` lines (Android) and `[Firebase…]` records (iOS) were kept. The full device logs stayed in a temporary folder and are not part of the repository.

| File | Contents |
|---|---|
| `fixtures/android/cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log` | 582 lines, **recommended format**. 26 CFA Play events, 2 Play Store events, 1 upload batch, 1 rejected event |
| `fixtures/android/cfa-play-2026.6.1_fa_time.log` | The same session in the documented `-v time` format |
| `fixtures/ios/cfa-play-testflight-build423_firebase_idevicesyslog.log` | 1031 lines, 16 events with continuation blocks |
| `fixtures/ios/cfa-play-testflight-build423_idevicesyslog-m-FirebaseAnalytics.log` | §3.3 Q4: output of `-m FirebaseAnalytics` while the app was used. 47 events, 1 rejection |
| `fixtures/ios/cfa-play-testflight-build423_debug-disabled-then-plain-launch.log` | §3.3 Q2/Q3: a `-FIRDebugDisabled` launch (no events, 1 rejection) then a plain launch (debug mode back on) |
| `fixtures/android/cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log` | Milestone 1: raw records of a live agent session. 22 CFA Play events, 1 rejection |
| `packages/event-engine/src/android/` | Android parser (was `spike/android/`), now incremental: 3 logcat formats, attribution, Bundle splitter, batch dumps, rejections, diagnostics |
| `packages/event-engine/src/ios/syslog-parser.ts` | iOS parser (was `spike/ios/`): header + continuation blocks, debug-mode detection, `Event logged` linkage, and since 0.2.0 `I-ACS013002` rejections and per-launch debug-logging state |
| `packages/*/test/*.test.ts` | Vitest; the 17 spike tests are unchanged apart from imports |

The `spike/` folder was removed in Milestone 1 after its code moved into `packages/` (it is in the baseline commit).

---

## 6. Implications for the product

1. **Status must say "logged by SDK", never "received by GA4".** On Android, verbose logging shows acceptance by the on-device service. Upload success lines (`Network upload successful with code … 204`) are a separate, later signal, and that signal is per batch, not per event.
2. **Show rejected events.** The Android `Invalid public event name` lines are high-value QA findings and a strong reason to use the tool. A real bug was found within the first minute.
3. **Default to verbose-only on Android.** It already gives real-time events. Make debug mode an explicit opt-in: it gives faster uploads and typed batch dumps, but on a production build it sends `debug_mode` events to the production property, and those still appear in the BigQuery export.
4. **Types are `unknown` by default.** Show the raw text, never coerce it. On Android, upgrade to typed values when a matching batch-dump event arrives (match on app, event name and `timestamp_millis` ≈ log time).
5. **Parameter order is not the app's order** on either platform. Show parameters sorted by name.
6. **Redaction defaults:** `user_id`, `*session_id*`, advertising/instance IDs and consent fields.
7. **A data-quality issue the QA rules should catch:** both platforms send `timestamp = 1/1/0001 12:00:00 AM +00:00`, a default `DateTime` value. A generic "suspicious default value" rule would catch it.

## 7. Recommended Milestone 1 scope (Android capture agent)

* pnpm workspace with `packages/event-engine` (types, Zod schemas, the parser moved from the spike, Vitest) and `packages/capture-agent` (adb discovery and auth states, logcat collector, SQLite).
* Collector: `adb -s <serial> logcat -v threadtime,year,zone,uid -s FA:V FA-SVC:V` as an argument array. Set `log.tag.*` on start and restore it on stop. Force-stop and relaunch the target app on start, so the `gmp_app_id → package` line is captured.
* Persist every raw line first, then parse into events, rejections and diagnostics linked by raw record id.
* Debug-mode enable/disable as explicit actions, clearly labelled with what they do to the GA4 property.
* Before or alongside M1: get a **test app that logs `purchase` with `items`**, to close the nested-data question.
