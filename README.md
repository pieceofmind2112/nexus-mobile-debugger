# GA4 Mobile Debugger

Local-first debugger for Google Analytics for Firebase events from physical Android and iOS devices.

**Status:** Milestone 0 (feasibility spike) complete. See [docs/technical-spike.md](docs/technical-spike.md).

## Spike quick start

Requires Node ≥ 23.6 (runs `.ts` directly), plus `adb` (`brew install --cask android-platform-tools`) and, for iOS, `idevicesyslog` (`brew install libimobiledevice`).

```bash
npm run test:spike
npm run spike:android -- fixtures/android/cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log com.chickfila.play
```

## Android: capture Firebase logs by hand

```bash
adb shell setprop log.tag.FA VERBOSE
adb shell setprop log.tag.FA-SVC VERBOSE
adb logcat -v threadtime,year,zone,uid -s FA:V FA-SVC:V
```

Optional debug mode (sends `debug_mode` events to the app's GA4 property; persists until disabled):

```bash
adb shell setprop debug.firebase.analytics.app <package>
adb shell setprop debug.firebase.analytics.app .none.   # disable
```

Reset verbose logging: `adb shell setprop log.tag.FA '""'` and `adb shell setprop log.tag.FA-SVC '""'` (or reboot).

## iOS: capture Firebase logs by hand

The app must be in Firebase debug mode (launch argument `-FIRDebugEnabled` in the Xcode scheme; persists until `-FIRDebugDisabled`).

```bash
idevicesyslog --no-colors -p <ProcessName>
```

Look for `[FirebaseAnalytics][I-ACS023051] Logging event:` records.

## Fixtures

Captured device logs must be redacted before committing:

```bash
npm run redact -- <raw.log> fixtures/<platform>/<name>.log
```
