# Android app

Moz Rewards on Google Play is a Trusted Web Activity: a small Android app that opens our own site full screen in the phone's browser. There is no second codebase; a web release reaches the app at once. It is rebuilt only when its name, icon, colours, address or Android target changes.

| | Staging app | Production app |
|---|---|---|
| Package | `com.mozrewards.app.staging` | `com.mozrewards.app` |
| Opens | `staging.mozrewards.com` (asks for the staging password) | `app.mozrewards.com` |
| Goes to | Our own phones: the signed APK, or Play's internal track | Play: internal → closed → production |

Package names can't be changed after the first upload. They are written in `src/lib/android-app.ts` and the two `twa-manifest.json` files (a test compares them).

**State (31 Dec 2026):** staging 1.0.0 was built, signed as an APK and checked on two phones on 16 Dec (H-123, H-124). Never done yet: a signed bundle (`.aab`), and a build with the changes `scripts/twa.ts` got on 31 Dec.

## What is here

- `staging/`, `production/` — Bubblewrap settings. `repo:` addresses are files of this repository.
- `icons/` and `listing/*.png` — drawn by `pnpm tsx scripts/twa-graphics.ts`.
- `listing/` — the Play listing: texts, graphics, screenshots, data-safety draft.
- `tools/`: Bubblewrap and its packages, locked. `scripts/twa.ts` installs them into `.tools/` with `npm ci`. For a newer version: change `package.json`, then `npm install --package-lock-only --ignore-scripts` in that folder.
- `build/`, `.tools/`, `*.keystore` — git-ignored. A signing key never goes into git, chat or an env file.

## Once per laptop

1. JDK 17 (Ubuntu: `sudo apt install openjdk-17-jdk-headless`).
2. The Android command-line tools (developer.android.com, "Command line tools only"; compare the checksum on that page), unpacked so that `sdkmanager` is at `~/android-sdk/cmdline-tools/latest/bin/sdkmanager`.
3. `export ANDROID_HOME="$HOME/android-sdk"` in the shell's profile: the commands below use it.
4. `"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$ANDROID_HOME" "platform-tools" "platforms;android-36" "build-tools;36.1.0"`. **A person reads and accepts the SDK licence** it shows.
5. Bubblewrap 1.28.1 looks for `tools/` in the SDK folder: `ln -s cmdline-tools/latest "$ANDROID_HOME/tools"`.
6. `twa/.tools/node_modules/.bin/bubblewrap doctor` finds both (it asks for their folders the first time and keeps them in `~/.bubblewrap/config.json`). `.tools` is there after the first `twa.ts generate`.

## Once ever: the upload key

**A person runs both commands in their own terminal** (a window Claude didn't open), in `twa/`, and types the password at the prompt. Claude never starts a command that asks for this password:

```
keytool -genkeypair -v -keystore moz-rewards-upload.keystore -alias upload -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Moz Rewards"
keytool -list -v -keystore moz-rewards-upload.keystore -alias upload    # the line "SHA256:"
```

The password **and a copy of the file** go into the password manager. The key signs both apps. For the production app Google holds the final key (Play App Signing), so a lost upload key can be replaced through Play support; a lost staging one means uninstalling the staging app.

The SHA-256 line goes into `ANDROID_CERT_FINGERPRINTS` in `infra/deploy/staging.env` **only** (done 16 Dec 2026): the staging app is installed as we signed it. Production never trusts the upload key, because Play signs that app again with Google's key ("Google Play" below).

## Every build

**Untested:** the bundle's lines in steps 2 and 3 (`jarsigner`, `keytool`) come from the tools' documented options; no bundle has been signed yet.

**1. Build, unsigned (Claude can run this).** It never asks for the key:

```
pnpm tsx scripts/twa.ts generate staging
cd twa/build/staging && ../../.tools/node_modules/.bin/bubblewrap build --skipSigning
```

It leaves `app-release-unsigned-aligned.apk` and `app/build/outputs/bundle/release/app-release.aab`. **Never run `bubblewrap build` without `--skipSigning`, and never set `BUBBLEWRAP_KEYSTORE_PASSWORD` or `BUBBLEWRAP_KEY_PASSWORD`:** Bubblewrap then puts the password on the command line of the signing tools, and prints that whole line when signing fails.

**2. Sign (a person, in their own terminal, in `twa/build/staging`).** Both tools ask for the password and don't show it. Don't add a password option to either command, and don't paste the window's output into a chat:

```
"$ANDROID_HOME/build-tools/36.1.0/apksigner" sign --ks ../../moz-rewards-upload.keystore --ks-key-alias upload --out app-release-signed.apk app-release-unsigned-aligned.apk
jarsigner -sigalg SHA256withRSA -digestalg SHA-256 -keystore ../../moz-rewards-upload.keystore -signedjar app-release-bundle.aab app/build/outputs/bundle/release/app-release.aab upload
```

This leaves `app-release-signed.apk` (to install) and `app-release-bundle.aab` (to upload).

**3. Check the signatures (Claude can run this; no password):**

```
"$ANDROID_HOME/build-tools/36.1.0/apksigner" verify --print-certs app-release-signed.apk
jarsigner -J-Duser.language=en -verify app-release-bundle.aab | grep -E "^jar verified|unsigned"
keytool -J-Duser.language=en -printcert -jarfile app-release-bundle.aab | grep "SHA256:"
```

- `jarsigner` must print **"jar verified"** and no line with "unsigned". Its exit code proves nothing: it is 0 for an unsigned bundle too. The warning about a self-signed certificate is expected.
- The SHA-256 of the APK (`apksigner`) **and** of the bundle (`keytool`) must both be the upload key's: the fingerprint in `infra/deploy/staging.env`, all 32 pairs. No SHA256 line means the bundle isn't signed.
- Anything else: don't install and don't upload; sign again (step 2).

If the build in step 1 offers to **regenerate the project, say no**: that would drop the changes `scripts/twa.ts` makes (Custom Tabs, then WebView; only our own address opens; no copy of the app's data to a cloud backup or a new phone).

Each upload needs a higher `appVersionCode` in the `twa-manifest.json`; `appVersion` is what people see.

**Before anyone installs it:** `pnpm tsx scripts/twa.ts check staging <SHA-256>` must say PASS. With a wrong or missing fingerprint the app still opens, but with the browser's address bar.

## Check on a real phone (staging)

Install with `adb install app-release-signed.apk`, or copy the file to the phone and open it.

1. Opens full screen, no address bar, after the staging password. Splash and icon look right.
2. No notification question on first launch. Me → notifications → "Turn on notifications" → Android 13+ then asks. A test push arrives and opens the right page.
3. The Install button does not show.
4. Fallback: set a browser without app support as the default and disable Chrome. The app opens in a tab with a toolbar; email-link sign-in, Wallet, a gold request and the member card work.
5. **No browser at all (WebView): can't be checked on staging.** The WebView doesn't answer a password question, so it shows staging's 401 page. Check it on the production app before its release: no Google button, the email link works, Settings say why push isn't available.

## Google Play

The developer account belongs to the client and is an individual one, so Google asks for a **closed test with at least 12 testers opted in for 14 days in a row** before it allows a production release.

1. Create the app `com.mozrewards.app` in the console: Play App Signing on, listing from `listing/`, data safety, content rating, target age 13 and over.
2. **App integrity → App signing:** copy the SHA-256 of Google's *app signing key*. Put it, and only it, into `ANDROID_CERT_FINGERPRINTS` in `production.env` (never the upload key's). Deploy, then run `check production` with that fingerprint. Without this step every copy installed from Play shows the address bar.
3. **Internal testing** (up to 100 people, no waiting): upload the `.aab`, install from the link, repeat the phone check.
4. **Closed testing:** upload the same build, invite the 12 or more testers by their Google accounts. The 14 days start when the twelfth has opted in. A tester who leaves can stop the count, so invite a few more. It can't start before `app.mozrewards.com` is live: testers must not be given the staging password.
5. Write down the start date. **Production unlocks: start + 14 days**, then "Apply for production access" (Google reviews that too).

**Reviewers must be able to sign in.** Play asks for working sign-in details ("App access"), but our customers sign in with Google or a one-time email link, which a reviewer can't open. Not solved yet: decide it before the first closed-test upload.
