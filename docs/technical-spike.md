# Technical spike: Firebase Analytics capture from physical devices

**Date:** 2026-12-03 · **Milestone:** 0 (feasibility) · **Parser versions:** Android `0.1.0-spike`, iOS `0.1.0-spike`

## Verdict

| Platform | Classification | Summary |
|---|---|---|
| **Android** | **Proven** | Real events and all of their parameters were captured over USB from a **production Play Store build** using only the documented verbose-logging props. They are parsed and attributed to the right app package. No debug mode or app changes were needed. |
| **iOS** | **Proven for apps already in Firebase debug mode; needs manual setup otherwise** | Real events and all of their parameters were streamed over USB from a **TestFlight build** with `idevicesyslog`. This needed no Xcode and no Developer Mode. The app was *already* in Firebase debug mode. Turning debug mode on for an installed app from the agent, by launching it with `-FIRDebugEnabled`, is **not yet verified** (see [iOS open items](#ios-open-items)). |

**Recommended next step:** Milestone 1, the Android capture agent. Build on the logcat format and attribution rule below, and start from the parser and fixtures in this spike.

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
| iOS device | iPhone 16 Pro (iPhone17,1), iOS 27.2.1 (24B156), **Developer Mode disabled** |
| iOS app | CFA Play, TestFlight build 423, Unity. Process name `CFAPlay(UnityFramework)` |
| iOS Firebase SDK | 12.12.0 (printed on every log line) |

Firebase docs re-checked on 2026-12-03 ([DebugView](https://firebase.google.com/docs/analytics/debugview), [Android events](https://firebase.google.com/docs/analytics/android/events)). Every command in the brief is correct as written, including the disable command `adb shell setprop debug.firebase.analytics.app .none.`. Debug mode persists until it is explicitly disabled, on both platforms. The docs show **no sample log output**, so every format below comes from the devices themselves.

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

* **The TestFlight build was already in Firebase debug mode** (`I-ACS023073` on every event, `_dbg = 1`). Debug mode persists until `-FIRDebugDisabled`, so it was likely enabled on an earlier launch. This spike did not change it. Its events were already reaching the production property's DebugView before the spike.
* 16 events were captured and parsed (10 distinct names), plus the SDK's `Event logged` record linked to each one.

### 3.2 iOS format and its limitations

* Multi-line records: one header line, then 4-space-indented `key = value;` lines, then `}`. Messages arrive contiguously in the relay, so continuation lines follow their header directly.
* **Types are not recoverable** (`cost = 0`, `time = 827.366455078125`, `first_time_user = False`). Values are unquoted and unescaped, so a value containing `;` or a newline would be ambiguous.
* **Keys are printed sorted alphabetically**, which is NSDictionary behaviour, not the app's order.
* Empty values print as `component = ;`.
* No nested `items` was observed (same reason as Android).
* The full syslog is **very noisy**: about 2.1M lines in ~4 minutes, roughly 9k lines/s. The agent must filter. `idevicesyslog -p CFAPlay -m FirebaseAnalytics` connected fine, but it was **not verified** that `-m` keeps continuation lines, because the app was idle during that test. The process name (`CFAPlay`) is not the bundle ID and must be mapped.
* CFA Play passes a **`user_id` parameter** (a UUID) on most events. It is redacted in fixtures, and it should be on the default redaction list.

### 3.3 iOS open items

1. **Enabling debug mode for an installed app without Xcode.** The candidate command is `xcrun devicectl device process launch --terminate-existing --device <id> <bundle-id> -FIRDebugEnabled`. It is **blocked here** because Developer Mode is disabled on the iPhone, and that blocks `devicectl device info apps` and `process launch`. It's also unknown whether `devicectl` will launch a **TestFlight (distribution-signed)** app with arguments. To test it: enable Developer Mode (Settings → Privacy & Security, needs a restart), then try the launch command.
2. **Whether `Logging event` lines appear without debug mode.** On iOS, `-FIRDebugEnabled` also raises the Firebase logger level, so a build *not* in debug mode may print nothing at Debug level. This can't be tested without changing the app's debug-mode state, which needs item 1.
3. **Xcode 16.2 is older than iOS 27.2.1.** `devicectl` sees the phone, but features that need a newer developer disk image may fail. `xcode-select` also needs to point at Xcode, or the agent should set `DEVELOPER_DIR`.
4. **Bundle ID ↔ process name** mapping (`CFAPlay`) needs `devicectl device info apps` (Developer Mode) or `ideviceinstaller`.

**Guided manual setup for the first iOS release, as a fallback:** the user adds `-FIRDebugEnabled` to the Xcode scheme or uses a build that's already in debug mode, and the agent streams via `idevicesyslog` and parses `I-ACS023051` records.

---

## 4. Answers to the spike questions

| Question | Android | iOS |
|---|---|---|
| Which records contain event names and params? | `FA-SVC` `Logging event:` (real time); upload `batch {}` dumps (typed) | `[FirebaseAnalytics][I-ACS023051] Logging event:` (+ `I-ACS023072` final params) |
| Are nested `items` parseable? | **Unknown.** No ecommerce events in the test app | **Unknown.** Same |
| Are types recoverable? | **No** from real-time lines; **yes** from upload dumps (immediate only in debug mode) | **No** |
| Can events be correlated across lines? | Yes. Per (gms pid, tid) context lines, plus the `gmp_app_id → package` map. 28/28 correct on the fixture | Yes. The header and continuation block are contiguous; `I-ACS023072` links by pid + event name |
| What changes across SDK versions? | One combination observed; multiple bundled SDKs shared the same format via gms | One version (12.12.0) observed |
| Viable iOS capture tooling? | n/a | `idevicesyslog` (libimobiledevice) over USB: **proven**. `devicectl` launch-with-args: **blocked pending Developer Mode** |

---

## 5. Fixtures and spike code

All fixtures are real captures, redacted with [`scripts/redact-fixture.ts`](../scripts/redact-fixture.ts). It does deterministic, shape-preserving replacement of `gmp_app_id`s, UUIDs (advertising ID, `user_id`, app session IDs), `ga_session_id`, instance IDs, cert hash and consent fields. Only `FA`/`FA-SVC` lines (Android) and `[Firebase…]` records (iOS) were kept. The full device logs stayed in a temporary folder and are not part of the repository.

| File | Contents |
|---|---|
| `fixtures/android/cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log` | 582 lines, **recommended format**. 26 CFA Play events, 2 Play Store events, 1 upload batch, 1 rejected event |
| `fixtures/android/cfa-play-2026.6.1_fa_time.log` | The same session in the documented `-v time` format |
| `fixtures/ios/cfa-play-testflight-build423_firebase_idevicesyslog.log` | 1031 lines, 16 events with continuation blocks |
| `spike/android/parse-firebase-logcat.ts` | Android parser: 3 logcat formats, attribution, Bundle splitter, batch dumps, rejections, diagnostics |
| `spike/ios/parse-firebase-syslog.ts` | iOS parser: header + continuation blocks, debug-mode detection, `Event logged` linkage |
| `spike/**/*.test.ts` | 17 tests (`node --test "spike/**/*.test.ts"`), all passing |

The parsers are spike code: dependency-free and not type-checked by `tsc` yet. They will move into `packages/event-engine` and `packages/capture-agent` in Milestone 1, with Vitest and a `tsc --noEmit` check.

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
