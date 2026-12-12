# API Reference

This document describes the current HTTP API used by the browser client.

Important:
- response shapes are based on the shared schemas in [src/shared/theme.ts](/Users/rizaljamhari/Projects/personal/pbresults-scoreboard/src/shared/theme.ts)
- application-event shapes are defined in [src/shared/appEvents.ts](/Users/rizaljamhari/Projects/personal/pbresults-scoreboard/src/shared/appEvents.ts)
- routes are defined in [src/server/index.ts](/Users/rizaljamhari/Projects/personal/pbresults-scoreboard/src/server/index.ts)
- client usage is in [src/client/api.ts](/Users/rizaljamhari/Projects/personal/pbresults-scoreboard/src/client/api.ts)

## Error model

Most JSON endpoints return:

```json
{
  "message": "Human-readable error"
}
```

Some conflict responses, especially live-name remembering, may also include:

```json
{
  "message": "PROJECT is already remembered for another team.",
  "code": "LIVE_MATCH_NAME_REASSIGNABLE",
  "conflictTeamId": "team-...",
  "conflictTeamName": "Project Syndicate",
  "conflictType": "reassignable"
}
```

Conflict types:

- `reassignable`
- `blocked`

## Shared response models

### AppSettings

```ts
type AppSettings = {
  upstreamBaseUrl: string;
  publishedThemeId: string | null;
  pollEnabled: boolean;
  pollIntervalMs: number;
  /** How the PBResults feed is read: "poll" asks `/live` every pollIntervalMs; "stream" listens on the tablet's `/stream` WebSocket. pollEnabled starts and stops either. */
  liveTransport: "poll" | "stream";
  /** Where match data comes from. "manual" stops polling and puts the manual match on air. */
  liveSource: "pbresults" | "manual";
  /** Manual scoring: what Reset and Next match set the game clock to (1–5999 s, default 600). */
  manualGameClockSeconds: number;
  /** Manual scoring: a new break's length (1–5999 s, default 120). */
  manualBreakClockSeconds: number;
  /** Manual scoring: what one timeout adds to the break clock (1–3600 s, default 60). */
  manualTimeoutSeconds: number;
  /** Manual scoring: the game clock starts when a break between points reaches 0:00 (default true). */
  manualAutoStartGameClock: boolean;
  autoRemoveBackgroundUploads: boolean;
  /** Operator switch: the live overlay cuts instead of animating. */
  reduceMotion: boolean;
  updateCheckEnabled: boolean;
  updateCheckIntervalHours: number;
  updateAutoDownload: boolean;
  /** White-label name for the admin sidebar, tab title and Windows console. "" means "PBResults Scoreboard". */
  brandName: string;
  /** Sidebar logo and tab icon. Counts as an asset usage of kind "branding". */
  brandLogoAssetId: string | null;
  /** Shows "Powered by PBResults Scoreboard" under a custom name. */
  brandPoweredBy: boolean;
}
```

### TeamRecord

```ts
type TeamRecord = {
  id: string;
  canonicalName: string;
  scoreboardDisplayName: string;
  shortName: string;
  aliases: string[];
  liveMatchNames: string[];
  logoAssetId: string | null;
  alternateLogoAssetId: string | null;
  notes: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}
```

### TeamMatchCandidate

```ts
type TeamMatchCandidate = {
  teamId: string;
  teamName: string;
  confidence: number; // 0..1
  matchedAlias: string | null;
}
```

### TeamMatchResult

```ts
type TeamMatchResult = {
  inputName: string;
  normalizedInput: string;
  status: "matched" | "uncertain" | "unmatched";
  resolutionSource: "automatic" | "manual";
  confidence: number; // 0..1
  matchedAlias: string | null;
  teamId: string | null;
  team: TeamRecord | null;
  candidates: TeamMatchCandidate[];
}
```

### TeamResolutionOverride

```ts
type TeamResolutionOverride = {
  normalizedInputName: string;
  rawInputName: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
}
```

### OperationsState

```ts
type OperationsState = {
  overrides: TeamResolutionOverride[];
  operatorTextOverrides: OperatorTextOverride[];
  scoreboard: ScoreboardState;
  /** The manual scoring match, kept across restarts. Defaults to an empty match. */
  manualMatch: ManualMatchState;
}
```

### ManualMatchView

What `GET /api/manual`, `POST /api/manual/action` and the `manual.state` event return. The saved `ManualMatchState` is the same plus `history` (up to 30 earlier states for Undo) instead of `undoLabel`.

```ts
type ManualMatchView = {
  left: ManualTeam;
  right: ManualTeam;
  round: number;
  /** "finished" stays set through a break after the match, as PBResults sends END during the break. */
  phase: "idle" | "game" | "break" | "finished";
  gameClock: ManualClock;
  breakClock: ManualClock;
  /** Active until `until`, then the overlay sees no event. */
  teamEvent: { kind: "towel" | "base"; side: "left" | "right"; until: string } | null;
  updatedAt: string | null;
  /** What Undo would reverse, e.g. "Left +1"; null when there is nothing to undo. */
  undoLabel: string | null;
}

type ManualTeam = {
  /** A registry team; its names and logos are used. */
  teamId: string | null;
  /** Used when no registry team is chosen. */
  name: string;
  score: number;
}

/** Time left when the clock last started or stopped. Running clocks count down from `runningSince`. */
type ManualClock = {
  remainingMs: number;
  runningSince: string | null;
}
```

### StoredAsset

```ts
type StoredAsset = {
  id: string;
  originalName: string;
  mimeType: string;
  url: string;
  createdAt: string;
  role: "original" | "processed";
  sourceAssetId: string | null;
  hiddenFromPicker: boolean;
  contentHash: string | null;
  visibleContent: VisibleContentAnalysis | null;
  displayName: string | null; // set by rename; UI shows displayName ?? originalName
  updatedAt: string | null;   // set by rename, replace, revert and reprocess
  byteSize: number | null;
}
```

### AssetLibraryEntry

Returned by `GET /api/assets/library`.

```ts
type AssetLibraryEntry = StoredAsset & {
  usages: AssetUsage[];
  original: { id: string; url: string; byteSize: number | null } | null; // hidden source kept by background removal
  backgroundRemoved: boolean;
  fileMissing: boolean;
}

type AssetUsage =
  | {
      kind: "theme";
      themeId: string;
      themeName: string;
      builtin: boolean;
      published: boolean;
      location:
        | { type: "component"; key: ComponentId }
        | { type: "free"; id: string; label: string }
        | { type: "surface"; key: string; label: string } // a layer's background image
        | { type: "eventOverlay"; which: "concede" | "base" | "winner" }
        | { type: "momentOverlay"; which: "timeout" | "gameFinished" }
        | { type: "font"; family: string } // a custom font listed in the theme's fonts
        | { type: "version"; name: string }; // used only by a named version
    }
  | { kind: "team"; teamId: string; teamName: string; slot: "primary" | "alternate" }
  | { kind: "branding" }; // the app logo in Settings > Branding
```

### NormalizedLiveState

This is the most important runtime response in the whole app.

```ts
type NormalizedLiveState = {
  sourceStatus: "idle" | "ok" | "error" | "paused";
  /** What produced this state. The overlay ignores it; the admin labels manual scoring differently. */
  source: "pbresults" | "manual" | "rehearsal";
  fetchedAt: string | null;
  errorMessage: string | null;
  state: string;
  period: string;
  round: number;
  sidesSwitched: number;
  secondGame: false | TeamState[];
  homeTeam: TeamState;
  awayTeam: TeamState;
  displayLeftTeam: TeamState;
  displayRightTeam: TeamState;
  homeTeamMatch: TeamMatchResult;
  awayTeamMatch: TeamMatchResult;
  displayLeftTeamMatch: TeamMatchResult;
  displayRightTeamMatch: TeamMatchResult;
  unresolvedTeamNames: string[];
  breakTimer: TimerState;
  gameTimer: TimerState;
  teamEvent: "towel-home" | "towel-away" | "base-home" | "base-away" | "none";
}
```

Where:

```ts
type TimerState = {
  value: number;
  state: number;
}

type TeamState = {
  name: string;
  score: number;
  playersAlive?: number;
  timer?: TimerState | null;
  midName?: string;
  image?: string;
}
```

Important behavior notes:

- `displayLeftTeam` and `displayRightTeam` are what the overlay and Operations page actually use.
- `displayLeftTeamMatch` and `displayRightTeamMatch` are the key operator-facing match objects.
- `unresolvedTeamNames` contains the raw live names that still need confirmation.
- `sourceStatus` tells you whether the polling layer is healthy, not just whether the last payload exists.
- In manual scoring, `sourceStatus` is always `"ok"`, `fetchedAt` moves at least once a second, `unresolvedTeamNames` is always empty and `secondGame` is `false`.

## Runtime and update endpoints

### `GET /api/health`

Returns local readiness independently of the upstream PBResults feed:

```json
{
  "app": "pbresults-scoreboard",
  "host": "MEDIA-LAPTOP",
  "status": "ok",
  "ready": true,
  "appVersion": "1.8.0",
  "releaseTag": "v1.8.0",
  "target": "windows-x64-portable",
  "dataReadable": true,
  "clientBuildPresent": true
}
```

`app` is always `"pbresults-scoreboard"` and `host` is the computer's name. The Pit TV Android app scans the network for this endpoint and uses both to find and label the scoreboard laptop.

### `GET /api/runtime-info`

Returns the preferred LAN origin plus the active application version and release tag. Clients use this route for initial LAN-link discovery and as a serialized 60-second runtime fallback while the event stream is disconnected.

### `GET /api/events`

Opens the single multiplexed SSE transport used by admin and overlay clients. It carries configuration invalidations, normalized live-scoreboard state, and operator-text state. The response uses `text/event-stream`, disables transformation/buffering, sends a 15-second heartbeat, and supplies a two-second reconnect hint.

Every connection immediately receives `system.snapshot`:

```text
retry: 2000
id: <instance-id>:<sequence>
event: system.snapshot
data: {"protocol":1,"type":"system.snapshot","instanceId":"...","sequence":12,"occurredAt":"...","revisions":{"settings":2,"themes":4,"assets":3,"teams":5},"runtime":{"appVersion":"1.8.0","releaseTag":"v1.8.0"},"liveState":{"sourceStatus":"ok","...":"NormalizedLiveState"},"operatorTextState":{"themeId":"theme-...","fields":[]}}
```

Mutation notifications use these event names:

- `settings.changed`
- `themes.changed`
- `theme.published`
- `assets.changed`
- `teams.changed`
- `backups.changed`

Data-bearing real-time messages use:

- `live.state`, containing a validated `NormalizedLiveState`
- `operator-text.state`, containing a validated `OperatorTextState`
- `manual.state`, containing a `ManualMatchView` after each manual scoring action (teams, phase, Undo); clocks and scores also reach every client as `live.state`

The snapshot also carries `manualMatch` (a `ManualMatchView`).

One-off cues, not replayed when a client reconnects:

- `overlay.cue` with `cue: "entrance"` and a numeric `token`: every live overlay replays its theme's entrance

Example:

```text
id: <instance-id>:13
event: themes.changed
data: {"protocol":1,"type":"themes.changed","instanceId":"...","sequence":13,"occurredAt":"...","revision":5,"resourceIds":["theme-..."]}
```

Important:

- configuration events contain invalidation metadata only; clients refetch the existing REST resource
- live and operator-text events contain their complete validated state so they do not trigger per-update REST requests
- revisions are process-local; every reconnect snapshot reconciles active resources, and a new process instance is treated as a restart
- v1 does not replay `Last-Event-ID`; snapshot reconciliation and a disconnected 60-second fallback provide correctness
- `resourceIds` may be omitted when the entire domain changed
- the process accepts at most 100 concurrent application-event streams and returns `503 EVENT_STREAM_CAPACITY` before opening an additional stream
- `/api/live/stream` and `/api/operations/text/stream` have been removed; their REST equivalents remain available for disconnected fallback

### `GET /api/update/status`

Returns the public managed-update state. This read-only route does not start network work and may be read over the LAN.

Important phases include `unsupported`, `idle`, `checking`, `update-available`, `downloading`, `verifying`, `staging`, `ready-to-install`, `install-requested`, `succeeded`, `rolled-back`, and `failed`.

### `POST /api/update/check`

Performs a fresh GitHub Release and manifest check using ETag validation. Loopback-only.

### `POST /api/update/download`

Loopback-only request:

```json
{ "version": "1.8.0" }
```

Returns `202` and downloads asynchronously. The server streams to a partial file, enforces declared size and disk capacity, verifies SHA-256, and invokes the safe Windows staging helper.

### `POST /api/update/install`

Loopback-only request:

```json
{
  "version": "1.8.0",
  "confirmation": "INSTALL_AND_RESTART"
}
```

Requires the exact prepared version. The durable updater transaction takes over after the `202` response and graceful server shutdown.

### `POST /api/update/skip`

Toggles automatic-notice suppression for the specified available version:

```json
{ "version": "1.8.0" }
```

### `POST /api/update/rollback`

Loopback-only manual rollback request:

```json
{ "confirmation": "ROLL_BACK_AND_RESTART" }
```

The coordinator snapshots current data before selecting and health-checking the previous application version.

All update mutation errors include a stable `UPDATE_*` code. Remote LAN mutation attempts return `403 UPDATE_LOCAL_REQUEST_REQUIRED`.

## Live endpoints

## Upstream `/live` contract

The app does not control the upstream PBResults `/live` API. It consumes it and normalizes it.

### Request behavior

The server poller requests:

```http
GET {upstreamBaseUrl}/live
Accept: application/json
```

### Expected upstream JSON shape

The app currently expects a payload compatible with:

```ts
type RawTimer = {
  value?: number;
  state?: number;
} | null;

type RawTeam = {
  name?: string;
  score?: number;
  playersAlive?: number;
  timer?: RawTimer;
  midName?: string;
  image?: string;
};

type RawLiveState = {
  state?: string;
  period?: string;
  round?: number;
  sidesSwitched?: number;
  secondGame?: false | RawTeam[];
  breakTimer?: RawTimer;
  gameTimer?: RawTimer;
  mainGame?: RawTeam[];
};
```

### Important app assumptions about upstream `/live`

1. `mainGame[0]` is treated as the displayed left team.
2. `mainGame[1]` is treated as the displayed right team.
3. `secondGame` is preserved, but current main overlay logic still resolves the active scoreboard from `mainGame`.
4. Missing fields are tolerated and sanitized to safe defaults.

### How upstream raw data becomes `NormalizedLiveState`

The app transforms raw `/live` into `NormalizedLiveState` with these rules:

- `state`: default `"STOPPED"`
- `period`: default `"BREAK"`
- `round`: numeric fallback `0`
- `sidesSwitched`: numeric fallback `0`
- `breakTimer`: numeric fallback `{ value: 0, state: 0 }`
- `gameTimer`: numeric fallback `{ value: 0, state: 0 }`
- `mainGame[0]`: becomes the current left/home team
- `mainGame[1]`: becomes the current right/away team

### Upstream state mapping

Raw `state` drives `teamEvent` as follows:

- `TOWEL1` -> `towel-home`
- `TOWEL2` -> `towel-away`
- `BASE1` -> `base-away`
- `BASE2` -> `base-home`
- everything else -> `none`

This is important because:

- `BASE1` does **not** mean “home gets the point”
- it means the away side scored from the home-side base

### Upstream failure behavior

If upstream `/live` fails:

- the app keeps the last raw payload
- `/api/live` remains available
- `sourceStatus` becomes `"error"`
- `errorMessage` is populated

If polling is paused:

- `/api/live` still returns normalized state from the last raw payload
- `sourceStatus` becomes `"paused"`

This is why the operator UI can still show the last known scoreboard even when upstream is currently failing.

When `liveSource` is `"manual"`, upstream `/live` is not polled at all (`pollEnabled` is left as it was, and the poll start, stop and refresh endpoints change nothing on air). The live state comes from the manual match instead; see [Manual scoring endpoints](#manual-scoring-endpoints).

### `GET /api/live`

Returns:
- `NormalizedLiveState`

Used by:
- Operations page
- overlay pages
- most live operator workflows

### `GET /api/live/raw`

Returns:
- raw upstream `/live` JSON

Type:
- `unknown`

In manual scoring this is still the last PBResults payload, not the manual match.

Used mainly for:
- diagnostics
- troubleshooting feed issues

### `POST /api/live/poll/start`

Returns:
- updated `AppSettings`

Effect:
- sets `pollEnabled = true`
- reconfigures the live poller

### `POST /api/live/poll/stop`

Returns:
- updated `AppSettings`

Effect:
- sets `pollEnabled = false`
- reconfigures the live poller

### `POST /api/live/poll/refresh`

Returns:

```json
{ "ok": true }
```

Effect:
- asks the poller to fetch immediately
- works even if polling is paused

## malaysiapb.com live score endpoints

The scoreboard pushes live scores and results to an event page on malaysiapb.com. Each machine holds one push key, created for its field on the event's admin page there; the key decides the event and the field, which the scoreboard reads with `GET <url>/api/live/me` (`{ event: { id, name }, field, fields }`) when the key is saved and at start-up. A match list belongs to one event (`eventId`): only lists of the key's event are sent, so a list from an earlier event never reaches a new one. A list with no event yet joins the key's event when it is active; a list from another event is moved with `POST /api/website/lists/:listId/attach`, which makes everything in it count as unsent. The key, the site's answer and the address are stored in `secrets/website.json` (outside `data/`, so never in exports or backups). Before one key per machine, keys were per list: on the first start the active list's key (else the first) becomes the machine key, lists that held it join its event, and the other keys are dropped with a notice in the status.

**Several fields:** each game has a `field` ("Field B", as the event names its fields; "" with one field). A list with more than one field titles games "Field B · Game 1.2". On a machine with a field, Matches shows that field's games (with a switch for all), Next match in manual scoring offers only them, and deck matching takes this field's next unplayed game first, then any field's (flagged `otherField`). A game played on another field's machine becomes that field's game. Only the crew master (or a machine on its own) sends the schedule, which covers every field. Only the real source is sent (PBResults feed or manual scoring), never rehearsal frames. The push contract (v1) is `WebsitePush` in `src/shared/website.ts`, shared with the malaysiapb-next repo.

Results are recorded whether or not publishing is on. When a match ends (`END` during `BREAK`, the pit TV winner rule; draws included), its result is written onto the **active match list**: over its own earlier result (same `matchId`: a correction), else onto the first unplayed game with the same two teams, else as a new game at the end that takes the division and stage of the game above it. A new game is numbered by deck: `"2.1"` is the second set of pairs on the deck, the pair that played first, and `"2.2"` its other pair. The number is editable on Matches and is sent as `gameNumber` (its label, else its schedule number). With no active list, a list named for the day is started and made active.

Each list's **schedule** goes to the site whether or not publishing is on, unless the list is a **draft** (new lists start as drafts; **Send schedule** sends a draft on demand):
- `kind: "schedule"` with the list's key: `{ scheduleId (the list id), name, date ("YYYY-MM-DD" or null), games }`, replacing the site's copy of that schedule. Each game is `{ gameId (the row id), gameNumber, time ("HH:MM" 24-hour local, or ""), kind ("game" | "break"), division, stage, field, home, homeLabel, away, awayLabel, bestOf, notes }`; a side is `{ name, tabletName }`, or `null` with its label (e.g. `"Winner G38"`) when the team is not known yet. Every row is sent, played ones too. Sent again whenever it changes (tracked by `scheduleSentHash`); failures retry every 5 s.
- `kind: "schedule-deleted"` (`scheduleId`) when a list of the key's event with a sent schedule is deleted; its results stay on the site.

While publishing, to `POST <url>/api/live/push` with `Authorization: Bearer <key>`:
- `kind: "state"`, on every change (each clock tick) and again every 10 s when nothing changes. Nothing while the feed is not live, so the site shows the card as paused. Each pair carries `gameId` when it is matched to a scheduled game (see `PUT /api/website/deck/:matchId`).
- `kind: "result"`, for every stored result in a list of the key's event whose current form (teams, score, division, stage, game number) the site has not accepted. It carries `gameId`, the scheduled game it belongs to, so the site takes that game off the schedule. Edits on Matches re-send it; failures retry every 5 s.
- `kind: "result-deleted"` (`matchId`) for each result cleared or removed here; the list keeps it in `deletedResults` until the site accepts it. Deleting a whole list does not delete its results on the site.
- `kind: "offline"` when publishing stops.

`matchId` stays the same for a pair while it is on the deck, in either slot (`main` and `second` swap every point). A pair that leaves and comes back is a new match.

### `GET /api/website`

Returns `WebsiteStatus`: `{ publishing, activeListId, activeListName, hasKey, keyHint, event, field, fields, keyError, notice, url, connection: "off" | "waiting" | "ok" | "error", lastError, unsentResults, unsentSchedules, deck }`. `event`, `field` and `fields` are the site's answer about the key (null and empty until it answered; `keyError` says why not). `unsentSchedules` lists the lists of the key's event whose current schedule the site does not have, drafts included. The key itself is never returned, only its last four characters. Changes are announced with the `website.changed` app event.

### `PUT /api/website/key` / `DELETE /api/website/key`

Body for PUT: `{ "pushKey": "..." }`. Saves or removes this machine's key. A key the site refuses (401/403 from `/api/live/me`) is not saved (400); when the site cannot be reached the key is saved and checked again later. Removing it stops publishing. Refused (403) from remote access.

### `POST /api/website/key/check` / `POST /api/website/notice/dismiss`

Asks the site about the key again; clears the one-off notice.

### `POST /api/website/lists/:listId/attach`

Uses a list with the key's event from now on (409 without a confirmed key).

### `POST /api/website/lists/:listId/send`

Body: `{ "all": false }`. Sends that list's results and deletions the site lacks now, without Publish and without the live score, for corrections after the event. `all: true` sends every result again first. Returns `{ "sent": n }`, or 502 with the error.

### `POST /api/website/lists/:listId/schedule`

Sends that list's schedule now, draft or not. Returns `{ "sent": true }`, `{ "sent": false }` when the site already has it, or 502 with the error. A crew follower never sends schedules (the master does) and answers 502.

### `POST /api/website/lists/:listId/results`

Reads every result malaysiapb.com has for the list's event (`GET /api/live/results` with the machine's key), from any machine and field, and adds the ones the list lacks: on the game with the result's `gameId`, else as a new game under the result's field. Added results count as sent, so they are not pushed back; results removed here stay removed. Returns `{ "added": n, "total": n }`, or 502 with the error.

### `PUT /api/website/url`

Body: `{ "url": "https://malaysiapb.com" }`. For testing against another site. Refused (403) from remote access.

### `PUT /api/website/deck/:matchId`

Body: `{ "rowId": string | null }`. Picks the active list's game a pair on the deck is playing: a game id, `""` for none (its result becomes a new game), or `null` to match it automatically again. `WebsiteStatus.deck` lists each pair on the deck with `{ matchId, home, away, rowId, title, auto }`. Automatic matching takes, in order: the game manual scoring loaded, the game the pair already has a result on, then the first unplayed game in schedule order with the same two teams (registry team first, else the name; an 8-character tablet name matches a longer printed name that starts with it) that the other pair has not got. A pick lasts until the pair leaves the deck. The finished match's result is written onto that game; a picked game with placeholder teams takes the match's teams. `409` when the pair has left the deck.

### `POST /api/website/publish/start` / `POST /api/website/publish/stop`

The Operations switch. Publishing is off at every server start. Start returns 409 without an active list that has a key.

### `PUT /api/match-lists/:id/games/:gameId/result` / `DELETE .../result` / `DELETE /api/match-lists/:id/games/:gameId`

Set (`{ "home": 3, "away": 1 }`, by team) or clear a game's result, or remove a game with its result. Results change only here: `PUT /api/match-lists/:id` keeps each game's stored result, and keeps games that got a result after the page loaded.

### `POST /api/match-lists/import`

Multipart upload of a schedule: a PDF or a schedule JSON file (below). Returns `{ title, date, games, warnings, sourceFileName, stableIds }` without saving anything. `stableIds` is true for JSON: create the list with `POST /api/match-lists` and `"keepIds": true` so its games keep the file's ids. `415` for other file types, `422` for an unreadable or invalid file (the message names the first problem and where it is).

### `POST /api/match-lists/:id/reimport`

Body: `{ "games": ScheduledGame[], "sourceFileName"?: string, "dryRun"?: boolean }`. Applies a newer version of the schedule file the list was made from, matching games by id: new ids are added, changed games updated, and games the file no longer has removed. Played games are protected: one the file drops stays where it was, and one whose teams the file changes keeps its own teams and result (its time, number, division and stage still update). Turn groups and team links are kept. Returns `{ list, summary: { added, changed, removed, keptPlayed, teamsKept } }` (game titles); with `dryRun` nothing is saved.

### Schedule JSON (format version 1)

A stable format for writing schedules outside the scoreboard. Fields are only ever added; a breaking change becomes version 2.

```json
{
  "format": "pbresults-scoreboard.schedule",
  "version": 1,
  "name": "MPL 2027 Leg 1 · Day 1",
  "date": "2027-03-06",
  "games": [
    { "id": "d1-g01", "number": "1.1", "time": "09:00", "minutes": 7, "division": "Pro", "stage": "Group A", "home": "Alpha Paintball", "away": "Bravo", "bestOf": 1 },
    { "id": "d1-lunch", "kind": "break", "time": "12:00", "minutes": 45, "notes": "Lunch" },
    { "id": "d1-g40", "number": 40, "stage": "Final", "home": "Winner G38", "away": "Winner G39", "bestOf": 3 }
  ]
}
```

- `id` (required, 1–64 characters: letters, digits, `.` `-` `_` `:`): unique in the file and the same in every later version of it, so re-importing updates that game. Results attach to it.
- `kind`: `"game"` (default) or `"break"`.
- `number`: as people write it, a whole number (`40`) or text up to 12 characters (`"1.2"`). Optional.
- `time` (up to 10 characters, e.g. `"09:00"`), `minutes`, `division` (60), `stage` (80), `notes` (200): optional.
- `field` (up to 40): optional; the field it is played on, as the site event names its fields (case does not matter). Leave it out with one field. Matches flags names the event does not have.
- `home`, `away` (up to 80): required for games. A team name, or a placeholder such as `"Winner G38"` to fill in later. Names that are exactly one registry team's name are linked on import.
- `bestOf`: `1` (default), `3` or `5`.
- `date` (top level, `"YYYY-MM-DD"`): optional; the list's day.
- At most 500 games.

### `POST /api/themes/:id/versions`

Body: `{ "name": string (1–60), "theme": ThemeDefinition }`. Keeps `theme` (usually the editor's draft) as a named version on theme `:id`, newest first, up to 10 (the oldest is dropped). Returns the theme with its `versions`. The theme's settings, `updatedAt` and what's on air don't change. `409` for built-in themes, `404` for unknown ids.

`PUT /api/themes/:id` keeps the stored `versions`: versions change only through these calls.

### `DELETE /api/themes/:id/versions/:versionId`

Removes one version. Returns the theme.

### `POST /api/overlay/entrance`

Returns:

```json
{ "token": 1790938724850 }
```

Effect:
- publishes an `overlay.cue` event; every live overlay and the Operations on-air strip replay the published theme's entrance, built in with its stagger
- does nothing visible when the theme has no entrances or motion is reduced

## Operator text endpoints

### `GET /api/operations/text-fields`

Returns the operator-controlled free-text fields in the currently published theme, including each field's label, default value, current on-air value, limits, and override status.

### `PUT /api/operations/text/:themeId/:componentId`

Request body:

```json
{ "value": "DAY 2 | CHAMPIONS DIV | FINALS" }
```

Validates that the theme is currently published and the component is operator-controlled text before taking the value live.

### `DELETE /api/operations/text/:themeId/:componentId`

Removes the live override so the component returns to its theme default.

### `POST /api/operations/text/:themeId/reset`

Clears every operator-text override for the currently published theme.

## Settings endpoints

### `GET /api/settings`

Returns:
- `AppSettings`

### `PUT /api/settings`

Request body:
- `AppSettings`

Returns:
- saved `AppSettings`

Effect:
- updates local settings JSON
- reconfigures live polling
- when `liveSource` changes, switches what is on air at once: PBResults feed or the manual match (the Settings page asks first)
- on a locked crew follower, 423 when anything other than this machine's own settings changes (see Crew sync)

## Crew sync endpoints

Several scoreboards (one per field) share one setup through malaysiapb.com. A crew has one master and any number of followers, each with a node key (`mpbn_…`) pasted on Maintenance → Crew sync. The key is stored in `secrets/crew.json`, outside exports and backups. Every route here except `GET` is refused (403) from remote access. Errors are `{ "message" }`, with 409 while another crew action runs, 423 when locked, and 502 when the site refuses or cannot be reached.

The snapshot is `{ format: "pbresults-scoreboard.crew-snapshot", version: 1, appVersion, settings, themes, teams, assets: [{ asset, fileName, sha256 }], matchLists }`. Settings leave out this machine's own: `upstreamBaseUrl`, `pollEnabled`, `pollIntervalMs`, `liveTransport`, `liveSource`, `reduceMotion` and the update preferences. Asset files travel separately by SHA-256, so only new ones are uploaded or downloaded; downloads wait in `crew-cache/` until applied.

### `GET /api/crew`

`CrewStatus`: `configured`, `keyHint`, `crewName`, `role` (`"master"` / `"follower"` / null), `latest` (the site's latest `{ version, pushedAt, rollbackOf }` as last seen), `localVersion` / `localAt` (last pushed or applied here), `locked`, `busy` (the running action), `progress` (`{ done, total }` bytes), `pending` (a pulled version: `{ version, changes, kept }`), `lastError`. Changes announce `crew.changed` on `/api/events`.

### `PUT /api/crew/key` / `DELETE /api/crew/key`

Body for PUT: `{ "key": "mpbn_…" }`. Checked with the site (`GET /api/crew/me`) before it is saved; the site says the crew and role. A new follower key starts locked. DELETE leaves the crew; data stays.

### `POST /api/crew/:action`

- `refresh`: asks the site for the role and latest version.
- `push` (master): uploads the asset files the site lacks, then the snapshot; it becomes the latest version.
- `pull` (follower): downloads the latest snapshot and missing files, then holds it as `pending`.
- `apply` (follower), body `{ "force": false }`: 409 while a match clock runs unless `force`. Takes a `pre-import` backup, then replaces themes, teams, assets, settings and match lists with the master's, keeping this machine's own settings, results the master's copy lacks (by `matchId`), lists only this machine has that hold results (marked `onlyHere`), tablet names linked to teams here, and the active list when the master has it. Locks setup again.
- `discard`: drops the pending version.
- `lock` / `unlock` (follower): unlocked lasts until the next apply.

A locked follower refuses (423) changes to themes, teams, assets and match list setup. Scoring, results, the active list, linking tablet names (`/team-mapping`, `/api/operations/resolve`) and this machine's own settings stay open.

## Operations endpoints

### `GET /api/operations`

Returns:
- `OperationsState`

Current shape:

```json
{
  "overrides": [
    {
      "normalizedInputName": "PROJECT",
      "rawInputName": "PROJECT",
      "teamId": "team-...",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

### `POST /api/operations/resolve`

Request body:

```json
{
  "teamId": "team-...",
  "rawInputName": "PROJECT",
  "remember": true,
  "forceReassign": false
}
```

Fields:

- `teamId`: required
- `rawInputName`: required
- `remember`: optional, if true also stores the live name in `team.liveMatchNames`
- `forceReassign`: optional, only used after a reassignable conflict confirmation

Returns:

```json
{
  "override": {
    "normalizedInputName": "PROJECT",
    "rawInputName": "PROJECT",
    "teamId": "team-...",
    "createdAt": "...",
    "updatedAt": "..."
  },
  "rememberedTeam": { "...TeamRecord..." },
  "reassignedFromTeam": { "...TeamRecord..." }
}
```

Notes:

- `rememberedTeam` can be `null`
- `reassignedFromTeam` can be `null`
- inactive teams are rejected

### `DELETE /api/operations/resolve/:side?rawInputName=...`

Example:

```http
DELETE /api/operations/resolve/left?rawInputName=PROJECT
```

Returns:
- `204 No Content`

Important:
- override clearing works by normalized `rawInputName`
- `:side` is kept in the route shape, but the server does not use it as the override identity

## Manual scoring endpoints

Manual scoring runs the match from Operations when the event has no PBResults feed. The server turns the manual match into the same raw shape PBResults sends (`mainGame`, `gameTimer`, `breakTimer`, `state`, `period`, `round`) and normalizes it like the feed, so themes, moment cards and rehearsal behave exactly as with PBResults. The match is saved in `operations.json` on each action, never per clock tick.

How the manual match maps to the feed:

| Manual | Upstream equivalent |
| --- | --- |
| left / right team and score | `mainGame[0]` / `mainGame[1]` |
| game clock running / stopped | `state: "RUNNING"` / `"STOPPED"`, `gameTimer.state` 2 / 0 |
| phase `break` | `period: "BREAK"`, `breakTimer` |
| phase `finished` | `state: "END"`, `period: "BREAK"` (game finished and winner cards) |
| towel left / right | `TOWEL1` / `TOWEL2` |
| base left / right | `BASE2` / `BASE1` (the card shows on the chosen side) |

Clocks show whole seconds rounded up, as a countdown does, and stop at 0:00. The game clock reaching 0:00 does not finish the match.

When `manualAutoStartGameClock` is on and a running break between points (phase `break`, not `finished`) reaches 0:00, the server starts the game clock from that moment, as one Undo step labelled "Clock started after break", and publishes `manual.state` and `live.state`. A break noticed more than a second after it ended (after a restart) starts the clock from the moment it is noticed.

### `GET /api/manual`

Returns:
- `ManualMatchView`

Works whichever source is active, so the match can be set up before switching to manual.

### `POST /api/manual/action`

Request body: one action.

```ts
type ManualMatchAction =
  | { type: "setTeam"; side: "left" | "right"; teamId: string | null; name?: string } // teamId null uses `name` (max 40)
  | { type: "adjustScore"; side: "left" | "right"; delta: number } // -9..9; never below 0; a point (delta > 0) stops the game clock
  | { type: "setScore"; side: "left" | "right"; value: number } // 0..999; a correction, the clock is left alone
  | { type: "startGameClock" } // also ends a break
  | { type: "stopGameClock" }
  | { type: "setGameClock"; seconds: number } // 0..5999; keeps running if it was
  | { type: "resetGameClock" } // to manualGameClockSeconds, stopped
  | { type: "startBreak"; seconds?: number } // without seconds: resumes a paused break, or starts one of manualBreakClockSeconds
  | { type: "addBreakTime"; seconds: number } // 1..3600; a timeout. Outside a break it starts one of that length
  | { type: "stopBreak" } // pauses the break clock
  | { type: "setBreakClock"; seconds: number } // 0..5999; during a break only; keeps running if it was
  | { type: "resetBreakClock" } // during a break only: to manualBreakClockSeconds, paused
  | { type: "finishMatch" }
  | { type: "teamEvent"; kind: "towel" | "base"; side: "left" | "right" } // stops the game clock; clears itself after 4 s; score unchanged
  | { type: "nextMatch" } // scores 0, round + 1, game clock reset; teams kept
  | { type: "undo" };
```

Returns:
- the new `ManualMatchView`

Errors:
- `400` with `issues` for an action that does not match the schema
- `409` with `code: "REHEARSAL_RUNNING"` while a rehearsal runs
- `409` when the action cannot apply, e.g. starting a clock at 0:00, setting the break clock outside a break, or Undo with nothing to undo

Raising the break clock (Set, Reset or Timeout) is what the overlay reads as a timeout, so the theme's timeout card shows.

An action that changes nothing (stopping a stopped clock, scoring below 0) returns the current match without adding an Undo step.

Effect:
- saves the match, publishes `manual.state`, and, when manual scoring is the active source, publishes the new `live.state` at once

Example:

```bash
curl -X POST http://localhost:3000/api/manual/action \
  -H 'content-type: application/json' \
  -d '{"type":"adjustScore","side":"left","delta":1}'
```

## App backup endpoints

### `GET /api/app/export`

Returns:
- `AppExportV2Package` with `reason: "export"`

Shape:

```ts
type AppExportV2Package = {
  version: 2;
  exportedAt: string;
  appVersion: string;
  reason: "manual" | "startup" | "shutdown" | "pre-restore" | "pre-import" | "export";
  settings: AppSettings;
  themes: ThemeDefinition[];
  teams: TeamRecord[];
  operations: OperationsState;
  assets: Array<{
    asset: StoredAsset;
    data: string; // data:<mime>;base64,...
    sha256: string; // of the decoded bytes
    size: number;
  }>;
  checksums: {
    // sha256 of JSON.stringify(section), compared against the section exactly as it appears in the file
    settings: string;
    themes: string;
    teams: string;
    operations: string;
  };
};
```

Version 1 packages (`version: 1`, no `appVersion`, `reason`, `operations`, per-asset checksums or `checksums`) are still accepted by every restore and inspect endpoint.

### `POST /api/app/import`

Request body:
- a version 1 or version 2 package

Returns:

```json
{
  "settings": { "...AppSettings..." },
  "themes": [ "...ThemeDefinition..." ]
}
```

Effect:
- validates the whole package first: schema, section checksums, every logo's checksum and size, and safe file names; a failure returns `400` and changes nothing
- saves a `pre-restore` backup; if that fails, returns `500` and changes nothing
- stages logos, then replaces settings, themes, assets, teams and operations state as one transaction; a failure while committing puts back the previous documents and removes only files this restore added
- deletes logos that are no longer referenced only after the commit
- a version 1 package keeps the current team-resolution overrides and clears operator text
- reconfigures the poller and publishes `settings.changed`, `themes.changed`, `assets.changed` and `teams.changed`

## Backup endpoints

Backups are version 2 packages written to `backups/scheduled/` next to the application as `<timestamp>-<reason>.pbbackup.json`. Each file is written as `.partial`, flushed, read back and validated before it is renamed, so a final-named file is always restorable.

Automatic backups run when the server starts and when it stops, and are skipped when the stored data has not changed since the last successful backup. A `pre-restore` or `pre-import` backup runs before every restore and team import. Backups and restores run one at a time.

Configuration and status live in `backups/backup-state.json`, which is machine-local and never part of a backup.

```ts
type BackupStatus = {
  backupsDir: string;
  extraFolder: string | null;
  retainAutomatic: number; // newest automatic backups kept per folder; manual backups are never pruned
  lastSuccess: BackupRunResult | null;
  lastFailure: BackupRunResult | null;
  busy: boolean;
  backups: Array<{ file: string; reason: string; createdAt: string; sizeBytes: number; automatic: boolean }>;
};

type BackupRunResult = {
  at: string;
  reason: string;
  durationMs: number;
  sizeBytes: number | null;
  file: string | null;
  extraCopy: "ok" | "failed" | "skipped";
  extraCopyError: string | null;
  error: string | null;
};

type BackupPreview = {
  version: 1 | 2;
  appVersion: string | null;
  createdAt: string;
  reason: string | null;
  counts: {
    themes: number;
    teams: number;
    assets: number;
    teamResolutionOverrides: number | null; // null for version 1
    operatorTextOverrides: number | null;
  };
  totalAssetBytes: number;
  warnings: string[];
};
```

### `GET /api/backups`

Returns:
- `BackupStatus`

### `POST /api/backups`

Saves a `manual` backup. Returns `201` with `BackupStatus`. A failed copy to the extra folder is reported in `lastSuccess.extraCopy` and does not fail the request.

### `POST /api/backups/inspect`

Request body:
- a version 1 or version 2 package

Runs the full restore validation without changing anything. Returns `BackupPreview`, or `400` with a message naming the damaged part.

### `POST /api/backups/:file/inspect`

Same as above for a stored backup. Unknown or unsafe file names return `404`.

### `POST /api/backups/:file/restore`

Restores a stored backup with the same safety backup and transaction as `POST /api/app/import`. Returns `201` with `{ settings, themes }`.

### `PUT /api/backups/config`

Loopback requests only; other addresses receive `403`.

Request body:

```json
{ "extraFolder": "E:\\Scoreboard backups", "retainAutomatic": 30 }
```

`extraFolder` is an absolute path or `null`. The folder must already exist and be writable (checked with a probe file). `retainAutomatic` is between 5 and 500. Returns `BackupStatus`.

## Team registry endpoints

### `GET /api/teams/export`

Returns:
- `TeamRegistryExportPackage`

Shape:

```ts
type TeamRegistryExportPackage = {
  version: 1;
  exportedAt: string;
  teams: TeamRecord[];
  assets: Array<{
    asset: StoredAsset;
    data: string;
  }>;
}
```

### `POST /api/teams/import`

Request body:
- `TeamRegistryExportPackage`

Returns:
- `TeamRecord[]`

Effect:
- saves a `pre-import` backup first; if that fails, returns `500` and changes nothing
- merges imported teams by `id`
- remaps imported logo asset ids
- reconfigures the poller

### `GET /api/teams`

Returns:
- `TeamRecord[]`

### `POST /api/teams`

Request body:

```json
{
  "canonicalName": "Skuad Budak Jahat",
  "scoreboardDisplayName": "SKUAD BUDAK JAHAT",
  "shortName": "SBJ",
  "aliases": ["Budak Jahat"],
  "notes": "",
  "active": true
}
```

All fields are optional.

Returns:
- created `TeamRecord`

### `POST /api/teams/match-test`

Request body:

```json
{ "inputName": "SBJ" }
```

Returns:
- `TeamMatchResult`

Used by:
- team admin match tester

### `GET /api/teams/:id`

Returns:
- `TeamRecord`

### `PUT /api/teams/:id`

Request body:
- full `TeamRecord`

Returns:
- saved `TeamRecord`

### `DELETE /api/teams/:id`

Returns:
- `204 No Content`

### `POST /api/teams/:id/logo?slot=primary|alternate`

Multipart form-data:
- `file` (PNG, JPG, WebP or GIF; anything else returns `415`)

Errors:
- `404` when the team does not exist

Returns:

```json
{
  "team": { "...TeamRecord..." },
  "asset": { "...StoredAsset..." },
  "processing": {
    "status": "processed" | "skipped" | "failed",
    "reason": "..." | null
  }
}
```

Notes:

- background removal may run depending on settings
- `slot` defaults to `primary`

## Theme endpoints

### `GET /api/themes`

Returns:
- `ThemeDefinition[]`

### `POST /api/themes`

Request body:

```json
{
  "cloneFromId": "theme-...",
  "name": "Broadcast Logos Copy"
}
```

Returns:
- created `ThemeDefinition`

### `GET /api/themes/:id`

Returns:
- `ThemeDefinition`

### `PUT /api/themes/:id`

Request body:
- full `ThemeDefinition`

Returns:
- saved `ThemeDefinition`

### `DELETE /api/themes/:id`

Returns:
- `204 No Content`

Notes:

- built-in themes cannot be deleted

### `POST /api/themes/:id/publish`

Returns:
- published `ThemeDefinition`

Effect:
- updates `settings.publishedThemeId`

### `GET /api/themes/:id/export`

Returns:
- `ThemeExportPackage`

Shape:

```ts
type ThemeExportPackage = {
  version: 1;
  exportedAt: string;
  theme: ThemeDefinition;
  assets: Array<{
    asset: StoredAsset;
    data: string;
  }>;
}
```

### `POST /api/themes/import`

Request body:
- `ThemeExportPackage`

Returns:
- imported `ThemeDefinition`

Effect:
- creates a new theme id
- imports referenced assets
- remaps theme asset ids

## Asset endpoints

### `GET /api/assets`

Returns:
- `StoredAsset[]`

Important:
- hidden assets are filtered out

### `POST /api/assets`

Multipart form-data:
- `file`: a PNG, JPG, WebP or GIF image, or a WOFF2, WOFF, TTF or OTF font (recognised by extension), up to 25 MB; anything else returns `415 unsupported_media_type`. Fonts are stored as they are: no background removal, and `visibleContent` is `unsupported`.

Returns:

```json
{
  "asset": { "...StoredAsset..." },
  "processing": {
    "status": "processed" | "skipped" | "failed",
    "reason": "..." | null
  }
}
```

### `GET /api/assets/library`

Returns:
- `AssetLibraryEntry[]` (visible assets only, newest first)

### `PATCH /api/assets/:id`

Body:

```json
{ "displayName": "Main sponsor" }
```

`null` or an empty string clears the display name. Returns the updated `StoredAsset`.

### `PUT /api/assets/:id/file?removeBackground=true|false`

Multipart form-data:
- `file`

Replaces the file behind an asset and keeps its id, so every theme and team using it switches over. The url keeps the id; only the extension follows the new type. `removeBackground` defaults to the `autoRemoveBackgroundUploads` setting. Returns `{ asset, processing }`.

### `POST /api/assets/:id/revert`

Copies the hidden original (kept by background removal) back into the asset. `400` when there is no original. Returns the updated `StoredAsset`.

### `POST /api/assets/:id/reprocess`

Runs background removal again, from the original when one exists, otherwise from the current file (which then becomes the stored original). Returns `{ asset, processing }`; the asset is unchanged unless `processing.status` is `processed`.

### `DELETE /api/assets/:id?force=true`

Without `force`, an asset that is still used returns:

```json
{ "code": "asset_in_use", "message": "...", "usages": [ "...AssetUsage..." ] }
```

with status `409`. With `force=true`, every reference to it is cleared first. The hidden original goes too when nothing else derives from it.

Returns:

```json
{ "deletedIds": ["..."], "clearedThemeIds": ["..."], "clearedTeamIds": ["..."], "freedBytes": 1234 }
```

### `GET /api/assets/cleanup`

Returns a scan of what can be removed:

```ts
type AssetCleanupReport = {
  unusedAssets: CleanupItem[];    // visible, not referenced; `recent` = added in the last 24 h
  orphanOriginals: CleanupItem[]; // hidden originals nothing derives from any more
  strayFiles: Array<{ fileName: string; byteSize: number }>; // files in uploads with no record
  brokenRecords: CleanupItem[];   // unused records whose file is missing
  reclaimableBytes: number;
}
```

### `POST /api/assets/cleanup`

Body (every list optional):

```json
{ "assetIds": [], "originalIds": [], "strayFiles": [], "brokenRecordIds": [] }
```

Deletes only what is listed, after checking each item again against a fresh scan; anything that changed is returned in `skipped`.

Returns:

```json
{ "deleted": 3, "skipped": [{ "id": "...", "reason": "No longer unused" }], "freedBytes": 1234 }
```

### `PUT /api/teams/:id/logo/asset`

Body:

```json
{ "assetId": "asset-..." | null, "slot": "primary" | "alternate" }
```

Points a team logo slot at an existing library asset (or clears it). Returns the saved `TeamRecord`.

## Non-API behavior

### Static uploads

Uploaded files are served from:

- `/uploads/...`

### SPA fallback

When the built client exists:

- non-API, non-upload paths fall back to `dist/client/index.html`

When the client build does not exist:

- `GET /` returns a plain JSON message telling the developer to build the client
