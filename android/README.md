# Pit TV (Android TV app)

A full-screen shell for the pit screen (`/pitside`) on Android TV and Google TV. See `docs/pit-tv-app-technical-plan.md`.

**Phase 1 test build.** You type the laptop's address once. After that the pit screen opens full screen and the TV stays awake. Finding the laptop automatically comes in phase 2.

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

## Install on a Google TV (Hisense, Onn)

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

- **First launch:** type the laptop's IP address (for example `192.168.100.23`) and press Connect. The port `:3000` and `/pitside` are added for you. You can also type a full URL.
- **OK** shows or hides the diagnostics: the TV model, the WebView version, the screen size, and the frame rate with the share of slow frames.
- **BACK** returns to the address screen.
- If the laptop can't be reached, the app tries again every 5 seconds.

## Phase 1 checklist (per TV)

Write these down for the Hisense and the Onn:

- the WebView version (Diagnostics);
- the frame rate while idle and while a winner, towel and base animation plays. Use the test buttons on Operations. Close to 60 fps with few slow frames is good;
- whether the edges are cut off (adjust the pit screen's edge inset in Settings);
- that the screen stays on for an hour with no screensaver.
