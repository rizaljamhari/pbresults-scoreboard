# Pit TV (Android TV app)

A full-screen shell for the pit screen (`/pitside`) on Android TV and Google TV. See `docs/pit-tv-app-technical-plan.md`.

The app finds the scoreboard laptop on the network by itself and opens the pit screen full screen, with the TV kept awake. The laptop must run a scoreboard build that includes the `app` field in `/api/health` (newer than 2.5.0); older laptops aren't found, even by typing the address.

## Build

Needs JDK 17 and the Android SDK (platform 35). Put the SDK path in `android/local.properties`, which git ignores:

```
sdk.dir=/opt/homebrew/share/android-commandlinetools
```

Then run:

```
cd android
./gradlew testDebugUnitTest assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

## Install on a Google TV (crew)

Each scoreboard release has the app attached as `pbresults-pit-tv.apk`. Install it once per TV; the app only needs reinstalling when it changes.

1. On the TV, install **Downloader** (by AFTVnews) from the Play Store.
2. Turn on developer options: Settings → System → About, then press OK on **Android TV OS build** seven times.
3. Allow Downloader to install apps: Settings → Apps → Security & restrictions → Unknown sources → turn on **Downloader**.
4. Open Downloader and enter this address:
   ```
   github.com/rizaljamhari/pbresults-scoreboard/releases/latest/download/pbresults-pit-tv.apk
   ```
   Press **Install** when it finishes downloading, then **Delete** to remove the downloaded file.
5. Open **Pit TV** from the TV's apps row. It finds the laptop by itself.

To update the app, repeat step 4. A TV that has a test build installed with `adb` must uninstall it first (Settings → Apps → Pit TV → Uninstall), because test builds are signed with a different key.

## Install a test build with adb (developers)

1. Turn on developer options. Go to Settings → System → About, then press OK on **Android TV OS build** seven times.
2. Go to Settings → System → Developer options and turn on **USB debugging**.
3. Find the TV's IP address under Settings → Network & Internet → your Wi-Fi.
4. From the Mac:
   ```
   adb connect <tv-ip>:5555
   adb install -r android/app/build/outputs/apk/debug/app-debug.apk
   ```
   The TV asks you to allow debugging the first time. Tick "Always allow" and press OK.
5. Open **Pit TV** from the TV's apps row.

If `adb connect` is refused, the TV probably uses **Wireless debugging** instead (Developer options → Wireless debugging → Pair device with pairing code). Run `adb pair <ip>:<pair-port>` with the code it shows, then `adb connect <ip>:<port>`.

## Using it

- **Opening the app:** the start screen shows while the app tries last time's laptop. If it answers, the pit screen opens. Otherwise the app scans the TV's network (the last number of the address, 1 to 254), which takes a few seconds.
- **One laptop found:** it connects by itself. **Two or more:** pick one with the arrows and OK. **None:** it scans again every 5 seconds, or choose Type address. While it searches, OK also opens Type address.
- **Port:** the TV looks on port 3000. If the laptop runs on another port (`PORT`), open Type address and change the number after the colon; the TV remembers it for later searches.
- **OK on the pit screen** opens the menu: Back to the pit screen, Search again, Choose a scoreboard, Type address, Diagnostics, Reload the pit screen. Diagnostics shows the TV model, the WebView version, the screen size, and the frame rate with the share of slow frames.
- **BACK** closes the menu. It does nothing on the pit screen, so nobody closes it by accident. **Hold BACK** for about a second to exit the app.
- **Lost laptop:** the app checks the laptop every 10 seconds. After three misses it blanks the screen and scans again, reconnecting by itself when the same laptop (by computer name) turns up, even at a new address.

## Release signing

Release APKs are built by the `pit-tv-apk` job in `.github/workflows/build-windows-portable.yml` on every `v*` tag and attached to the release after the Windows package is published. The app's version is the tag's (v2.6.0 → 2.6.0, version code 20600).

The job signs with a key kept in four repository secrets: `PIT_TV_KEYSTORE_BASE64` (the keystore file, base64), `PIT_TV_KEYSTORE_PASSWORD`, `PIT_TV_KEY_ALIAS` and `PIT_TV_KEY_PASSWORD`. **The key must never change.** Android refuses an update signed with another key, so every TV would need the app uninstalled. Keep a backup of the keystore and its passwords outside GitHub.

To build a signed APK locally, set `PIT_TV_KEYSTORE` (the file's path) and the three other variables, then run `./gradlew assembleRelease -PappVersion=X.Y.Z`.

## Phase 1 checklist (per TV)

Write these down for the Hisense and the Onn:

- the WebView version (Diagnostics);
- the frame rate while idle and while a winner, towel and base animation plays. Use the test buttons on Operations. Close to 60 fps with few slow frames is good;
- whether the edges are cut off (adjust the pit screen's edge inset in Settings);
- that the screen stays on for an hour with no screensaver.
