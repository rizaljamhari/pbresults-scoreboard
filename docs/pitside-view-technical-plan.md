# Pitside View

Status: implemented · 2026-12-10

A second screen the app serves: a full-screen scoreboard for the TVs in the home and away player pits, so players don't have to read the field scoreboard. It shows the same match as the stream overlay. Towel, base hit, winner and timeout each play a short full-screen animation, in the spirit of a bowling-alley "strike" screen.

Reference: the stock pit screen in the brief (score, team name and logo per side, a big clock with a GAME / BREAK label, and a bottom row for the second match).

---

## 1. Decisions

| Topic | Decision |
|---|---|
| Screens | One neutral page, `/pitside`, identical in both pits. No per-pit view. |
| Look | A fixed, built-in layout. It is not part of the theme editor. A few settings: event logo, left colour, right colour. |
| Hardware | Full-screen Chrome on a mini PC or laptop on the onsite LAN, 1920×1080 landscape. For venue TVs, a streaming stick running a kiosk browser (3.9). No native TV app. A light mode for smart-TV browsers comes later. |
| Content | Team names (up to 8 characters from the tablet), logos, scores, the game or break clock with a GAME / BREAK / TIMEOUT label, the remaining game time during a break, and the second match's row (no label). |
| Animations | Base hit, towel, winner and timeout. No match-change or switch-sides animation: with two matches taking turns on one deck, a new match can't be told apart reliably, and sides flip every point (7.2). Built in code (CSS, plus canvas for confetti) from live names, logos and side colours. Uploaded clips come later. |
| Style | A slick stadium-screen style for base hit, towel and timeout. Arcade-level confetti and fireworks only for winner. |
| Clock | Hidden while an animation plays (each ends by itself within about 4 s), then back. A setting, "Always show time during animation" (off by default), keeps it on a small plate at the bottom instead. |
| Towel framing | Names the team that toweled ("FIVESTAR · TOWEL"). |
| Colours | One colour per side (left and right), set in settings. Teams have no colour of their own yet. |
| Idle | The event logo with the last known score faded behind it. Never blank, never an error. |
| Ambient | A slow background drift. The clock pulses in its last 10 s. |
| Sound | None. |
| Data | Follows the same live state as the overlay: PBResults, manual or rehearsal. |
| Operator | Operations gets animations on/off, a test button per event, a way to clear a stuck animation, and the connected pit TVs. |

Out of scope for this build: per-pit views, players alive, round number, team colours in the registry, uploaded animation clips, smart-TV light mode, sound.

---

## 2. What already exists and gets reused

| Need | Existing piece |
|---|---|
| Live data on the page | `useLiveState` over the `/api/events` SSE stream, with REST fallback (`src/client/hooks`); see 3.8 |
| Towel and base hit | `live.teamEvent` (`towel-home`, `towel-away`, `base-home`, `base-away`) from `normalize.ts`. Note that `BASE1` maps to `base-away`, because a base hit is scored against the other side. |
| Which screen side a home or away event is on | The `sidesSwitched` rule in `OverlayRenderer.tsx` (~line 836) |
| Winner | The `completedMatch` and `winnerSideFromSnapshot` logic in `OverlayRenderer.tsx` (`state === "END"` in `BREAK`, higher score wins) |
| Timeout | `isTimeoutJump` and `useTimeoutToken` in `momentTriggers.ts` |
| Clock formatting | `formatClock` in `normalize.ts` |
| Team logos | `TeamLogoFor` / `VisibleContentImage` (cropped to visible content) |
| 1920×1080 scaling | `ScaledCanvasFrame` with `mode="contain"` |
| Pushing a cue to every page | `overlay.cue` events through `appEventHub` (the entrance cue is the pattern) |
| Connected screens | `overlayRegistry` plus `useOverlayReporter` |
| LAN access | The server already listens on `0.0.0.0`; the vMix machine reaches `/overlay/live` the same way. |
| Fake matches to test with | Rehearsal mode |

---

## 3. Design

### 3.1 Route and page

- Add `<Route path="/pitside" element={<PitsidePage />} />` beside the overlay routes in `App.tsx`, outside `AppShell`.
- `src/client/pages/PitsidePage.tsx` wires up the data hooks (`useSettings`, `useLiveState`, `useAssets`, `useTeams` for logos, `useRuntimeVersionWatcher`, `useOverlayReporter("pitside", …)`) and renders `PitsideScreen` inside a 1920×1080 `ScaledCanvasFrame`.
- `src/client/components/pitside/PitsideScreen.tsx` is pure rendering: it takes live state, settings and assets as props and holds no fetching, so it can be tested and previewed in isolation.
- Styling lives in its own stylesheet scoped under `.pitside-*`. Like overlay styles, it must not import admin CSS. Extend `pnpm check:overlay-scope` to cover the pitside files.

### 3.2 Layout (1920×1080)

```
┌──────────────────────────────────────────────────────────┐
│ [3]  FIVESTAR        ·  event logo  ·        JOYDIVS  [0] │  names + scores, side colours
│                                                          │
│ [ logo ]              08:19                   [ logo ]   │  big clock, centre
│                       GAME                               │  GAME / BREAK / TIMEOUT
│                                                          │
│ ◇ PARISCAM        [1] 05:59 [2]         CAMPCARN ◇       │  second match strip, no label (hidden if none)
│     POWERED BY GORO AND FRIENDS · MALAYSIAPB.COM         │  sponsor credit (hidden if empty)
└──────────────────────────────────────────────────────────┘
```

- High contrast on a dark background, readable from about 5 m away. The clock is the biggest element, then the scores, then the names.
- Team names have no character cap. Tablet names arrive as 8 characters, but a matched team shows its registry name (`scoreboardDisplayName` or `canonicalName`), which can be any length. One fitting rule everywhere (scoreboard names, the second match strip, event animations): keep the largest size that fits on one line, down to a floor; then allow two lines; only a single word too long for even that gets an ellipsis. Short names keep the largest size and are never scaled up. The app's `FitText` component may already cover the shrinking part; check before writing a new one.
- The second match strip reads logo, name, score, clock, score, name, logo: the two scores sit either side of the clock on chips in the side colours, so score and time read in one glance and stay put whatever the name lengths. The strip keeps full width and size (80 px type) but is muted so it never competes with the main board: grey names, an off-white clock, dimmed logos, and score chips tinted in the side colour rather than solid fills.
- The second match strip shows each team's logo beside its name (a grey monogram when there is none). `normalize.ts` only matches the main game's names against the team registry today, so `secondGame` names need the same `matchTeamName` lookup to find their logos (no manual overrides for them).
- The second match row reads `live.secondGame`. It is hidden when `secondGame` is `false`. **To verify against a real feed:** whether the second match's clock is in `secondGame[n].timer`. If it isn't, show only names and scores.
- Clock label: `GAME` while the game clock runs, `BREAK` in a break, and `TIMEOUT` while a timeout is active (from `useTimeoutToken`). The clock pulses once per second in its last 10 s.
- In a break or timeout the big clock shows the break time, and a smaller "GAME TIME LEFT: 06:42" line above the clock shows the paused game clock (`live.gameTimer`), so players know how much game time remains. When the clock is kept during animations, this line stays in its plate. Hide the line when `gameTimer.value` is 0: after END, and in rehearsal breaks (which send 0), there is no game time to show. Manual scoring sends the real paused time.
- Sponsor credit: one small, dimmed line under the second match strip, full width, centred. It hides behind animations with the rest of the board, and the idle screen repeats it larger under the event logo. The text comes from `pitsideCredit`; the line is hidden when that is empty. Everything after the first "by " (case-insensitive) is shown bright and the lead-in dimmed, as in the mockup; text without "by " is shown plainly in the bright style.
- Font: a bold display face from the fonts already bundled with the app, picked at build time. No new download is needed offline.

### 3.3 Idle and degraded states

| Condition | Screen |
|---|---|
| Live data not loaded yet | Event logo, centred |
| `sourceStatus` is `error` or `paused` for more than 5 s | Event logo with "SCOREBOARD RECONNECTING" and a slow blinking dot. The scoreboard and clock are hidden, not faded: a frozen clock reads as "time stopped" and old scores as a result. A blip under 5 s keeps the last board, so a single missed poll never flashes the message. |
| Both team names are empty (no match loaded) | Event logo, centred |
| Feed back | Fades back to the normal layout |

The last known state is kept in a ref on the page. It never shows technical wording ("feed", "error", "PBResults"); players only need to know the scoreboard is coming back. The fault is shown on Operations instead (section 3.7).

### 3.4 Event detection

Pull the detection out of `OverlayRenderer` into a hook both pages can use, so the stream overlay and the pit TVs never disagree about what happened:

`src/client/components/pitside/usePitsideMoments.ts` returns the moment to play now, or `null`:

```ts
type PitsideMoment =
  | { kind: "base"; side: "left" | "right"; token: string }
  | { kind: "towel"; side: "left" | "right"; token: string }
  | { kind: "winner"; side: "left" | "right"; token: string }
  | { kind: "timeout"; token: string };
```

- **Base and towel** fire on the *transition* of `teamEvent` from `none` to a value, not for as long as it stays set. The token is `${teamEvent}:${round}:${sidesSwitched}:${left name}:${right name}` (round restarts for every match and the deck's two matches take turns, so round and side alone repeat across games), so a reconnect or re-render never replays it. The side uses the same `sidesSwitched` rule as the overlay. The overlay keeps its towel card up for the whole time `teamEvent` is set; pitside plays once and then goes back to the scoreboard, because the clock matters more.
- **Winner** fires when `completedMatch` first appears, using the same token as the overlay. A draw gets no winner animation.
- **Timeout** reuses `useTimeoutToken`. The feed doesn't say which team called it, so the card is generic.
- **Team changes** play nothing: the two matches swapping, a new match or a side swap just updates the board. A new match can't be told apart from the two matches taking turns, because it first appears on the second match strip (7.2).
- **Side swaps** play nothing. `sidesSwitched` flips every point, and the board simply shows the teams in their new order.
- **Base** plays on the `BASE` state without waiting for the score. A base the referee doesn't count (seen once in 7.2) still plays; that is accepted, and the overlay behaves the same.
- Move the shared pieces (`winnerSideFromSnapshot`, the side mapping and the completed-match token) out of `OverlayRenderer.tsx` into a small shared module, and import them in both places. The overlay's behaviour must not change.

**Queue rules** (one player, in the same hook):

- Priority: winner > base > towel > timeout.
- When a base hit and the winner arrive together (the deciding point), the base animation plays first and the winner follows.
- A new event of higher or equal priority cuts the current one short. A lower-priority event arriving during a higher one is dropped.
- At most one event waits in the queue.
- No events are detected on the first live state after the page loads. That stops a TV that reconnects mid-break from replaying the winner.

### 3.5 Animations

Animations take the whole screen and the clock fades out while one plays. With "Always show time during animation" on, the clock instead moves to a small plate at the bottom centre, on a layer above the animation, so it stays readable throughout.

| Event | Length | Treatment |
|---|---|---|
| Base hit | ~3.5 s | A paintball in the scoring side's colour flies at the screen and splats on the glass (a random blob each time, with flung droplets and drips) over a dark scrim. The team logo slams onto the splat with a shockwave and a shake, then "BASE!" and the team name. The scoring side's score pops. |
| Towel | ~3 s | The toweled side's colour washes in with wind streaks blowing across. A gloved hand in a sleeve of the team's colour rises from the bottom edge and waves a large white flag carrying the team's logo. The letters of "TOWEL" blow in one by one, then the team name. No flash: quieter than base. |
| Winner | ~4 s | A full burst: a white flash, the winner's colour with rays spinning out from their logo, the logo at hero size filling their half, "WINNER", the team name and the final score (winner's score first) filling the other half, plus canvas confetti and fireworks in the side colour, white and gold. |
| Timeout | ~2 s | A band across the screen reading "TIMEOUT", in a neutral colour. |

- Built with CSS keyframes, plus one `<canvas>` for winner confetti. No new dependency: write about a 100-line particle loop and don't pull in a confetti library.
- Only `transform` and `opacity` are animated, so the TV PC's GPU does the work.
- A team without a logo gets a large monogram of its name in the side colour.
- The animation removes itself when it ends, through `animationend` plus a timer backstop in case a tab was throttled.
- Every animation's words sit in one shared column: 840px wide, 80px from the screen edges, vertically centred, aligned to the edge next to the team's visual. Team names are fitted to that column with the rule in 3.2.
- Animations use the whole 1920×1080 frame: the team's visual (splat, flag, logo) fills its own half and bleeds off the edges, and the words fill the other half at full size.
- With the animations switch off, the screen stays a plain scoreboard.

**Ambient motion:** a slow radial gradient drift in the two side colours (about a 60 s loop), using CSS only.

Plan a static HTML mockup of the layout and the base and winner animations (`docs/mockups/pitside.html`) before phase 2, to settle the look before wiring it up.

### 3.6 Settings

Add these fields to `appSettingsSchema` in `src/shared/theme.ts`, with defaults so existing settings files still parse:

```ts
pitsideLogoAssetId: z.string().nullable().default(null),   // overrides the on-air theme's event logo
pitsideLeftColor: z.string().default("#e23b3b"),
pitsideRightColor: z.string().default("#2f7bf5"),
pitsideAnimations: z.boolean().default(true),
pitsideClockDuringAnimations: z.boolean().default(false), // "Always show time during animation"
pitsideCredit: z.string().max(120).default(""), // sponsor line, e.g. "Powered by Goro And Friends · malaysiapb.com"
pitsideEdgeInset: z.number().min(0).max(10).default(0), // % of width/height kept clear on every side, for TVs that crop the picture
pitsideEffects: z.enum(["best", "normal", "low"]).default("normal"), // animation quality; a screen's ?fx= overrides it
```

The colours stay fixed to screen sides, not to home and away. When sides switch, the colours stay on the left and right.

Settings page: a "Pitside" section with an asset picker for the logo (the existing `AssetLibraryPicker`), two colour inputs, and the "Always show time during animation" switch. Add the new asset field to the asset-usage scan so the asset library shows where the logo is used and doesn't offer to delete it.

**Animation quality.** Operations' Pitside block sets Best, Normal or Low for every pit TV; one screen can override it with `/pitside?fx=best`. Best is everything, for a laptop or PC, with the winner's confetti drawn at three-quarter resolution. Normal (the default) draws it at half resolution with half the pieces and square sparks, and drops the blurred shadows on the logo and the event word; it looks the same from across the pit. Low also drops the confetti, the winner's rays, the towel's wind streaks and waving flag, and the base's paint drops and drips. The winner's rays are a small prepared image (`pitside-rays.png`) that the TV turns as it is; as a screen-sized CSS gradient they had to be drawn before the first frame, which stalled the start of the winner. Measured on an Onn 4K Pro (Google TV stick), winner: Best 57 fps, Normal 58, Low 59; towel and base 58–59 at every level; the idle board 60. Each moment's first half second is slower (30–50 fps) while it starts. Those numbers also depend on the names fitting only when the name or its box changes: fitting on every live update (twice a second, several forced layouts per name) held the idle board at about 46 fps on that stick.

**Edge inset (TV overscan).** Many TVs crop a few percent off every edge. First try the TV's own picture setting ("Just Scan", "Screen Fit", "16:9 Original"). When that isn't available, the edge inset shrinks the whole 1920×1080 picture evenly (16:9 kept) and centres it on black, so every element and animation moves in together; nothing is re-laid out. It changes live on every pit TV through the existing `settings.changed` event. A TV that crops differently from the others can override it with `/pitside?inset=3` in its URL. The control lives in the Operations Pitside block (a slider, 0 to 10 % in 0.5 % steps), next to a **Show edge guides** toggle that draws a frame on the very edge of the picture on all pit TVs (a `pitside.cue`, not stored), so the crew can raise the inset until the whole frame shows.

### 3.8 How the screen gets updates

**Decision: reuse the server-sent event stream the overlay already uses (`/api/events`), with the existing 1 s polling fallback. No new transport.**

What is already there and why it fits:

| Piece | Today | Pitside use |
|---|---|---|
| Push | The server polls PBResults every `pollIntervalMs` (1 s) and pushes each new state as `live.state` over SSE. Manual and rehearsal go through the same `LiveGate`. | A change reaches the TV within milliseconds of the server seeing it. Polling from the TV would add up to another second. |
| First paint | Every new stream starts with a `system.snapshot` holding the current live state. | The page has data at once, and "first state after load fires nothing" (3.4) maps onto the snapshot. |
| Reconnect | The stream sends `retry: 2000`, so the browser reconnects by itself after a server restart or Wi-Fi drop. A 15 s keep-alive comment stops idle connections being cut. | Nothing to add. |
| Fallback | When the stream errors, `useLiveState` polls `GET /api/live` every `pollIntervalMs` until the stream is back. | Covers a TV browser whose stream gets stuck or closed. |
| Updates and settings | `settings` change events make pages refetch; a new app version reloads open pages (`reloadForRuntime`). | Settings changes (colours, credit, edge inset) and app updates reach the TVs without anyone touching them. |
| Connected screens | `/api/events?role=overlay&client=…&page=…` registers the page in the overlay registry. | Add `"pitside"` to `overlayPageSchema` and `overlayPageFromPath`, so Operations lists each pit TV. |
| Cues | `overlay.cue` already pushes one-off commands. | Add a `pitside.cue` realtime event for test moments, clear and edge guides (3.7). Not stored; a TV that is offline simply misses it. |

Why not short polling: it would need the same reconnect and fallback care, add up to a second of delay on top of the server's own poll, and could not carry the test cues. Two to four TVs on the LAN are no load either way (the hub allows 100 streams, and each `live.state` is a few kB per second).

Rules for the page:

- **When to show "SCOREBOARD RECONNECTING"** (3.3), after 5 s of either: `sourceStatus` is `error` or `paused` (the server lost PBResults), or the stream is disconnected *and* the fallback `GET /api/live` is also failing (the TV lost the server). Don't judge by "no message for N seconds": manual scoring doesn't publish every second.
- **The clock behaves like the overlay's.** `useLiveState` already counts a running clock down between updates from the time since `fetchedAt`, and every new update corrects it, so the pit TV and the overlay always agree. If a second is occasionally skipped or shown twice on the TVs, lower `pollIntervalMs` to 500 ms (an existing setting).
- **Detection runs on the client.** Each TV detects moments from the `live.state` sequence it receives (3.4); the server sends no "play base now" message. A TV that reconnects mid-event therefore plays nothing, which is what we want.

**To check before building:**

- Does the client move the connection state back to "open" when the browser reconnects the stream by itself, so the fallback polling stops? Read `appEvents.tsx` and test by restarting the server with a pit page open.
- If the server answers the stream with an error status (for example the 503 when it is full), the browser stops retrying for good and the page stays on 1 s polling. That still works; accept it, and note it in Operations ("polling").
- Later (built-in TV browsers): Samsung Tizen and LG webOS browsers support `EventSource`; if one doesn't, the same polling fallback takes over. Test on the actual TVs before promising it.

### 3.7 Operations controls

A "Pitside" block on Operations:

- **Animations** toggle, saved to `pitsideAnimations` through `PUT /api/settings`. Pages pick it up through the existing `settings.changed` event.
- **Test** buttons for Base (left), Towel (right), Winner (left) and Timeout. Each calls `POST /api/pitside/cue` `{ "cue": "test", "moment": "base", "side": "left" }`, and the server publishes a `pitside.cue` realtime event. Every connected pit TV plays it through the same queue, using the real current names and logos, or placeholders when there's no match.
- **Clear** sends `{ "cue": "clear" }`, which stops the current animation and empties the queue.
- **Connected screens:** add `"pitside"` to `overlayPageSchema`, and list pit clients the same way as overlay clients: browser, address, connected, lost or stale, and lag. Theme issues (`wrong-theme`, `outdated-theme`) don't apply to pitside and are skipped for it. Pit TVs must not count toward the "is vMix's overlay live" summary.

`/api/pitside/cue` is a management route: guard it the same way as the other Operations POSTs, so remote and tunnel rules still apply.

---

### 3.9 Screen hardware

The screen is a web page, so anything that runs a modern browser full screen can show it. In order of preference:

1. **Mini PC or laptop with Chrome** (phase 1). The most reliable option and the one to test on first. Start Chrome in kiosk mode (`--kiosk http://<server>:3000/pitside`) from a startup shortcut so it comes back after a power cut.
2. **Streaming stick with a kiosk browser** (recommended for venue TVs). An Android TV or Fire TV stick in the TV's HDMI port, running a kiosk-browser app pointed at `/pitside`. Pick an app that can start on boot, stay full screen, keep the screen awake and reload after a failure, and check which of those it gives for free before buying. It works on any TV with HDMI, whatever the brand, and travels with the crew's kit instead of depending on the venue's TV. Measure the frame rate on the stick before relying on it (see the weak-hardware risk); it may need the light mode.
3. **The TV's own browser** (later). Samsung (Tizen) and LG (webOS) browsers vary and often can't start on boot. Supported only after testing on the actual sets, with the light mode.

**No native TV app (APK) for now.** An APK only installs on Android and Google TV sets, not Samsung or LG, so it would cover the fewest venue TVs. It would also need signing, sideloading and manual updates on every TV, and would mostly duplicate what a kiosk browser already does. Revisit only if the crew ends up owning several Android TVs and doesn't want sticks, kiosk browsers prove unreliable, or typing the server address at each event becomes a real problem (try a short fixed address or a QR code on Operations first).

Update 2026-12-11: the address changes at every event, so an APK is now planned. See `pit-tv-app-technical-plan.md`.

## 4. Phases

1. **Static screen.** Route, page, layout, idle state, settings fields and the Settings section, pitside in the screen registry, and the scope check. Verify with rehearsal on a second machine on the LAN.
2. **Moments.** Extract the shared detection, then add `usePitsideMoments` with its queue rules and the four animations plus ambient motion. Start with the mockup.
3. **Operations.** Toggle, test buttons, clear, `pitside.cue`, and the connected-screens list.
4. **Later.** Smart-TV light mode (`/pitside?lite`: no canvas, no blur, fewer layers), uploaded clips per event, and players alive and round if crews ask for them.

---

## 5. Tests

- `usePitsideMoments.test.ts`: a towel or base transition fires once and not again while the state holds; the side follows `sidesSwitched`; the deciding point plays base then winner; a draw gets no winner; the first state after load fires nothing; the two matches swapping, a new pair of teams and a `sidesSwitched` flip all play nothing; a reconnect with the same token doesn't replay; priority and dropping work.
- The shared-detection extraction: the existing `OverlayRenderer` tests pass unchanged.
- `PitsideScreen` render tests: the second match row is hidden without `secondGame`; the idle screen shows on error; 8-character names fit their slot.
- Settings schema: an old settings file without pitside fields parses with the defaults.
- A manual check on the built client (port 3000; `pnpm build` is needed): rehearsal cases for a towel, a base hit, the deciding point and a timeout, viewed on a second machine over the LAN at 1920×1080.

---

## 6. Risks and open checks

- **Second match clock:** confirmed in the real feed as a top-level `secondGameTimer` (7.2); `normalize.ts` must pass it through.
- **Events the feed misses:** if PBResults goes straight from a base hit to the next state within one poll interval (1 s), the transition can be missed. Manual and rehearsal modes are unaffected. Check with a real event recording.
- **Weak TV hardware:** phase 1 assumes a mini PC. Measure frame rate on the cheapest machine the crew owns before buying for an event.
- **Burn-in:** the TVs show a static layout for hours. The ambient drift helps; check whether the clock and logo areas also need a slight shift.

## 7. Rehearsal check (10 Dec 2026)

Ran the built-in rehearsal on the dev server and read `/api/live` through each case. The rehearsal feeds synthetic PBResults data, so this confirms the app's model, not the real feed's quirks.

| Plan assumption | What the app sends | Result |
| --- | --- | --- |
| Towel and base come as `teamEvent` | TOWEL1 → `towel-home`, TOWEL2 → `towel-away`, BASE2 → `base-home`, BASE1 → `base-away`; back to `none` when the state clears | Holds |
| Event side follows `sidesSwitched` | Display order never swaps; the feed already lists teams in screen order. With `sidesSwitched: 1`, a home event belongs on the right (the overlay's rule) | Holds; reuse the rule, don't re-derive it |
| Winner = END in BREAK | `state: END`, `period: BREAK`; a tie arrives the same way with equal scores | Holds; tie gets no winner |
| Timeout = break clock jump | Break clock 0:30 → 2:00 within one poll | Holds; `isTimeoutJump` works |
| Timeout after END is ignored | END with a break-clock jump | Plan's priority covers it; test it |
| Towel then base | Towel holds 3 s, then BASE1 replaces it | Base plays after the towel (towel's 3 s ends first); fine |
| Match change | Round goes up and both names change in one frame | Holds |
| GAME TIME LEFT in a break | Rehearsal sends `gameTimer.value: 0` in breaks; manual scoring sends the paused time | Changed: hide the line at 0 (3.2) |
| Second match | `secondGame` is always `false` in rehearsal and manual scoring | Unverified; needs a real feed recording |
| Feed lost | `sourceStatus: error`, last data kept | Holds; pitside hides the board after 5 s and shows "SCOREBOARD RECONNECTING" (3.3) |
| Long names | Display names reach 35 characters (registry names are not truncated) | Holds; the fit rule in 3.2 is needed |

### 7.2 Real feed (10 Dec 2026)

Recorded `/api/live/raw` four times a second during two short race-to-2 games taking turns on one deck (SSG vs SBJ, RACUN vs CHAOS). The recording is `docs/recordings/pbresults-live-2026-12-10.jsonl` (one line per change).

| Question | What the feed does |
| --- | --- |
| Second match | `secondGame` is `[{name, score, midName, image}, …]`. Its clock is a top-level `secondGameTimer {value, state}`, not `secondGame[n].timer`. It holds the other match's paused game time. `normalize.ts` drops it today and must pass it through. |
| Game left in a break | Kept: `gameTimer.value` stays at the paused time (e.g. 172) with `state: 0` while the break clock runs. |
| Main vs second game | **They swap every point.** The field that is about to play becomes `mainGame`; the other moves to `secondGame`. In 2.5 minutes the main pair changed 8 times. |
| `sidesSwitched` | **Flips every scored point** (0, 1, 0…), and the team order in `mainGame` flips with it. A point without a score change (see below) did not flip it. |
| `state` during a break | `RUNNING` while the break clock runs, `STOPPED` before it starts. Use `period`, not `state`, to tell game from break. |
| Towel and base | `TOWEL1/2` and `BASE1/2` hold 3–6 s, then go straight to the next break. Side rule checked against scores, including with sides switched: correct every time. |
| A base that didn't count | At 07:02:52 `BASE2` (RACUN) was followed by a new round with the score unchanged at 1–1. The overlay and pitside would both celebrate a base that didn't score. |
| Game end | `END` with `period: BREAK`, the final score in the same frame, `round` +1. About 4 s later the other match becomes the main game. |
| Timeout | One break-clock jump, 0:26 → 1:25, which `isTimeoutJump` catches. Every break also starts from 0 (or straight at 2:00 after a point), which it correctly ignores. |
| Logos | `image` is a placeholder ("player1"…"player4"); logos must come from the team registry. |
| `nextGame` | Always empty. |
| Missed events | None: every event state lasted 3 s or more, well over the 1 s poll. |

**Decided:**

1. **Matches taking turns, and new matches:** the board changes quietly. The match-change animation is dropped: a new match first appears on the second match strip, so it can't be told apart from the alternation without extra tracking, and that was judged not worth the risk.
2. **Switch sides:** dropped, from the plan and the mockup.
3. **Base that didn't count:** accepted. The base animation plays on the `BASE` state without waiting for the score.
