# Clean-machine test (Milestone 6)

Goal: install and run the debugger from zero in a macOS account that has never had it. Follow only the README's *Install and run (macOS)*, and note every place where it is wrong or unclear.

The test account is a new **Standard** user on this Mac. It has its own home folder, so it has no Node, no pnpm, no `~/.android` keys and no `~/.ga4-mobile-debugger`. Your real data dir is not touched. Homebrew (`/opt/homebrew`) and Xcode (`/Applications`) are shared with your account. The account can run those tools, but it cannot install or upgrade them.

You do every step yourself; nothing here needs `sudo`.

## A. In your own (admin) account

1. Create the account: System Settings › Users & Groups › **Add User…**, type **Standard**, any name (e.g. `ga4mdtest`).
2. Copy this checkout where the test account can read it. The Milestone 6 work is not committed yet, so `git clone` would not include it. From the checkout:

   ```bash
   tar --exclude node_modules --exclude apps/web/dist --exclude .git -czf /Users/Shared/ga4md-m6.tgz .
   ```

3. Stop your adb server, so the test account starts its own one with its own keys. Otherwise the test account would reuse yours and skip the USB authorization prompt:

   ```bash
   adb kill-server
   ```

4. If an agent is running in your account, stop it (`bin/ga4md stop`, or Ctrl-C). Port 4173 is shared by every account.

## B. In the test account (log in with fast user switching)

5. Node 25 (no admin needed):

   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
   exec zsh
   nvm install 25
   ```

6. The code and its dependencies:

   ```bash
   mkdir ~/ga4md && tar -xzf /Users/Shared/ga4md-m6.tgz -C ~/ga4md && cd ~/ga4md
   corepack enable pnpm
   pnpm install --frozen-lockfile
   ```

7. Preflight. Save the output for the report:

   ```bash
   bin/ga4md doctor
   ```

   Expected: adb and libimobiledevice are **WARN**, because a new account's `PATH` has no `/opt/homebrew/bin`. The fix lines should say exactly what to do. Then:

   ```bash
   echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile && exec zsh -l
   bin/ga4md doctor
   ```

   Note what the Xcode/devicectl line says. A new account may need Xcode's license or first-launch components, which a Standard user cannot install. If so, that line should explain it.

8. Start and open the UI (it builds the UI the first time):

   ```bash
   bin/ga4md start --open
   ```

9. **Android (S21):** plug it in and unlock it. It should ask *Allow USB debugging?* for this account's new key: accept. Then follow §11 with `com.chickfila.play`, **verbose only** (do not enable debug mode): start capture, see events in Live, open one, look at Raw ⇄ normalized, open *Export event JSON…* and tick the redaction rules (saving is optional), stop capture, and check the log tags were restored.
10. **iPhone:** plug it in, unlock it. If it asks *Trust This Computer?*, trust it. Start a **Stream only** capture for `com.tactic.cfaplaypilot`, open the app for a few seconds, then stop.
11. Data & settings: check the paths shown are in this account's home, set a retention limit, look at the preview, and do not run it unless you want to.
12. Ctrl-C the agent. Then try the background mode and the log viewer:

    ```bash
    bin/ga4md start --background
    bin/ga4md status
    bin/ga4md logs -n 20
    bin/ga4md stop
    ```

13. Optional, the login item (it writes only into this account's `~/Library/LaunchAgents`):

    ```bash
    bin/ga4md login-item install
    ```

    Log out and back in, then `bin/ga4md status` should say *Running*. Then `bin/ga4md login-item remove`.

14. Uninstall:

    ```bash
    bin/ga4md uninstall
    bin/ga4md uninstall --yes
    ```

    Check that it listed exactly what it removed and that `~/.ga4-mobile-debugger` is still there.

## C. Back in your account

15. Delete the test account: System Settings › Users & Groups › (i) › **Delete User…** › *Delete the home folder*. Remove `/Users/Shared/ga4md-m6.tgz`.
16. Run `adb devices` once to restart your own adb server.

## What to send back

* both `bin/ga4md doctor` outputs;
* for steps 8–14: passed, or what happened (exact message or screenshot);
* any README step that was missing, wrong or unclear.
