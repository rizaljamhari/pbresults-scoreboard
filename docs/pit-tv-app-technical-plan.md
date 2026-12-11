# Pit TV App (Android)

Status: phases 1–3 built; phase 2 tested on the Onn, the Hisense pending; release signing needs its secrets · 2026-12-11

A small Android TV app that finds the scoreboard laptop on the network by itself and shows the pit screen full screen. Nobody types an IP address at the venue.

Why now: the pitside plan (3.9) ruled out an APK "unless typing the server address at each event becomes a real problem". It has. The laptop's IP changes at every event, and the crew joins whatever network the venue has.

---

## 1. Decisions

| Topic | Decision |
|---|---|
| What it is | A native shell around a full-screen WebView. The pit screen stays the existing `/pitside` web page, so changes to the screen ship from the laptop and need no reinstall. |
| Finding the server | Scan the TV's own /24 for `GET :3000/api/health` that identifies as this app. Try the last server first. No mDNS (venue routers and Windows firewalls block it too often), no cloud lookup (venues may have no internet). |
| Several servers found | A D-pad picker listing each laptop's IP and app version. |
| Nothing found | Keep scanning every 5 s with a "Looking for the scoreboard…" screen, plus a "Type address" fallback. |
| Lost server | The app checks the server's health every 10 s. After 3 misses in a row it goes back to scanning. The page's own SSE reconnect handles short drops, so the app doesn't reload the page for those. |
| Screen | Full screen (immersive), landscape, kept awake while the app is open, so the TV's screensaver never starts mid-event. |
| Branding | Built by Goro and Friends, promoting malaysiapb.com. A launch splash shows "Powered by" over two lockups of the same height either side of a centred divider (names on one line, small lines on the next): the Goro and Friends badge with "Goro And Friends · Live streaming & broadcasting", and the MalaysiaPB wordmark, with "malaysiapb.com" written out under the wordmark, while the app tries last time's laptop, so it adds no wait. Every app screen ends with the badge, "Powered by Goro and Friends" and the wordmark. The app icons use the pit screen's look too: near-black with faint red and blue corner glows, and amber. The 320×180 home-row banner shows the Goro badge beside PIT TV, an amber rule and the MalaysiaPB wordmark, inside a thin amber frame. The square launcher icon is PIT (white) over TV (amber) inside an amber ring, with the Goro badge faded behind. The OK menu credits both in text next to the app version. Logo files: `docs/mockups/pit-tv-app/` (the badge is cut to a transparent circle; the wordmark is the light SVG from malaysiapb.com/brand). The app's screens use the pit screen's own look, so moving from the app to the pit screen is seamless: near-black ground `#07090d`, amber `#f5b301` for focus, buttons and the PIT TV mark, grey secondary text, and the same two faint drifting side-colour glows and vignette. The glows use the default red and blue until the app has found a laptop; from phase 2 it reads the event's pit colours from the server and remembers them. The logos keep their own colours. Hard-coded in the app, unlike the pit screen's credit, which is a setting. |
| Start on boot | Not needed. The crew opens the app from the TV's home row. |
| Test devices | Hisense Google TV and Onn 4K Google TV (Walmart's streaming box). Both phases are checked on both. |
| Edge inset | No URL parameter. The page already uses the server's `pitsideEdgeInset` setting. |
| Remote control | OK/centre opens a small menu: server address, Rescan, Type address, Exit. Back does nothing on the pit screen, so a player can't close it by accident. |
| Platforms | Android TV and Google TV, including streaming sticks. Fire TV most likely works too (same APK, sideloaded), but isn't a target. minSdk 24 (Android 7). |
| App ID | `com.gnf.malaysiapb.pittv`. It can't change later without every TV uninstalling the old app. |
| Where the code lives | `android/` in this repo, Kotlin, a single activity, no extra libraries beyond AndroidX. |
| Distribution | A signed APK attached to each GitHub release by CI. It's installed once per TV by sideloading, with the Downloader app or `adb`. Reinstall only when the app itself changes, which should be rare. |

Out of scope: Samsung/LG TV apps, an app store listing, sound, per-pit settings, remote management of TVs.

---

## 2. Server changes (small)

1. **Identify the server.** Add `app: "pbresults-scoreboard"` to `getHealthStatus()` in `src/server/health.ts`, so the scan can't mistake another device on port 3000 for the scoreboard. Update its test and `docs/api-reference.md`.
2. **Port.** The scan checks one port: 3000, or the port of the last scoreboard the TV connected to. Crews who change `PORT` enter it once in "Type address" (the number after the colon); the TV remembers it. Not worth scanning more ports.

Nothing else. The server already listens on `0.0.0.0`, and the pitside page already reconnects by itself and registers in the screen list on Operations.

---

## 3. The app

### 3.1 Screens

```
Searching ──found 1──▶ Pit screen (WebView)
    │   ◀──3 missed health checks──┘
    ├──found 2+──▶ Picker ──choice──▶ Pit screen
    └──OK button──▶ Type address ──valid──▶ Pit screen
```

The app opens on Searching. If the remembered server answers, it skips straight to the pit screen (well under a second).

### 3.2 Scan

- Read the TV's IPv4 address from `ConnectivityManager` (Wi-Fi or Ethernet). If there's no IPv4 address, show "Not connected to a network".
- Check the remembered server first, then all 254 hosts of the TV's /24, about 64 at a time with a 500 ms connect timeout. A full scan takes about 2–3 s.
- If the network is bigger than /24 (some venues use /16), still scan only the TV's own /24. The laptop is almost always close by in the same block. "Type address" covers the rest.
- A hit means HTTP 200 with JSON `app == "pbresults-scoreboard"`. Keep `appVersion` for the picker.
- Remember the chosen server in SharedPreferences.

Pure Kotlin with coroutines and `HttpURLConnection`, not the WebView, so it isn't subject to browser rules such as CORS.

### 3.3 WebView settings

- JavaScript and DOM storage on. Media autoplay allowed, at no cost, in case sound ever comes.
- Cleartext HTTP allowed through a network security config, because the laptop serves plain `http://` on the LAN.
- If the page fails to load (`onReceivedError` on the main frame), go back to Searching.
- No JavaScript bridge. The app watches the server's health on its own, which keeps the web page unaware of the app.

### 3.4 Android plumbing

- The manifest has `LEANBACK_LAUNCHER` and a 320×180 banner, so the app appears on the TV home row.
- `FLAG_KEEP_SCREEN_ON` on the activity, and immersive full screen.
- Permissions: `INTERNET` and `ACCESS_NETWORK_STATE`.

### 3.5 Build and release

- Gradle wrapper inside `android/`. CI uses Java 17 and the Android SDK on an Ubuntu runner.
- Add a job to the release workflow: on a `v*` tag, build `assembleRelease`, sign it with a keystore kept in GitHub secrets, and attach `pbresults-pit-tv.apk` to the release. The name has no version, so `releases/latest/download/pbresults-pit-tv.apk` always fetches the newest; the version is inside the APK.
- The APK's `versionName` follows the app version. `versionCode` comes from the tag (major·10000 + minor·100 + patch).
- **The keystore must never change.** Android refuses an update signed with a different key, and every TV would need uninstalling first. Back it up outside GitHub.
- Root `pnpm` scripts and the Windows build don't change.

### 3.6 Installing on a TV

Add a README section:
1. On the TV, turn on Developer options and allow installs from unknown sources for Downloader.
2. In Downloader, open the APK link from the latest GitHub release. A short link is easier to type with a remote.
3. Open "Pit TV" from the home row. It finds the laptop by itself.

---

## 4. Phases

1. **Proof on the real TV.** A bare app: the WebView opens a hard-coded IP, full screen and kept awake. Check that the pit screen animations run smoothly in that TV's WebView, and record the WebView version. Stop here if it stutters; the light mode comes first then.
2. **Discovery.** The server's `app` field, the scan, remembering the last server, the picker, Type address, and the health watchdog.
3. **Release.** The banner, signed CI builds attached to releases, and the README install steps.

---

## 5. Tests

- Unit tests (JVM, no device) for the address maths: the /24 range from an IP, skipping the TV's own address, version code from a tag.
- Unit test for the health check: matching `app`, ignoring other JSON, and handling timeouts.
- Server: the health test expects `app`.
- Manual check, on the Android TV emulator and on the crew's real TV:
  - finds the laptop;
  - change the laptop's IP and the TV finds it again within about 30 s;
  - two laptops show the picker;
  - unplug the network and plug it back;
  - leave it on for an hour and check the screensaver never starts.

---

## 6. Risks and open checks

| Risk | Impact | Plan |
|---|---|---|
| Venue Wi-Fi blocks device-to-device traffic ("client isolation") | No scan or app can reach the laptop | Detect it: scan finishes with nothing found → the screen suggests using the crew's own router or a hotspot. Nothing else to do in code. |
| Windows firewall blocks port 3000 on "Public" networks | Same symptom | Already true for browsers today. Add a line to the troubleshooting docs: allow the app on private and public networks, or mark the venue network Private. |
| Old WebView on cheap TVs | Animations glitch or stutter | Phase 1 checks this first. Update Android System WebView from the Play Store, or use the light mode. |
| Lost signing key | Updates need uninstall and reinstall on every TV | Back the key up outside GitHub (3.5). |
| Laptop and TV land in different /24 blocks on a big network | Scan misses it | Type address. Rare. |

Mockup of the app's screens: `docs/mockups/pit-tv-app.html`.
