# Planned Next Features

Status: active roadmap
Last reviewed: 2026-08-19

## Why these features are next

The main scoreboard, theme, team-resolution, operator-control, backup/import, and Windows portable workflows are now mature enough that the next work should focus on operational reliability.

The next feature group should make the application:

- easier to update without manual file replacement
- recoverable after machine failure or operator error
- safely configurable by trusted staff away from the onsite machine
- resilient when event internet access is unavailable

The onsite application remains the source of truth. Cloud services may add convenience, but the local overlay and operator controls must continue to work when internet access is lost.

## Priority order

| Priority | Feature | Value | Complexity | Current status |
| --- | --- | --- | --- | --- |
| 1 | Automatic updates from GitHub Releases | Very high | Medium | Implemented; Windows qualification pending |
| 2 | Event-driven UI refresh | High | Medium | Implemented; Windows qualification pending |
| 3 | Automatic local and cloud backups | Very high | Medium | Local phase implemented; S3 and Google Drive pending |
| 4 | Temporary ngrok remote access | High | Medium | Planned; technical design complete |
| 5 | Additional backup and remote-access providers | Medium | Medium | Proposed |
| 6 | Schedule sync to malaysiapb.com | High | Medium | Proposed |
| 7 | Multiple scoreboard nodes (master and followers) | High | High | Proposed |
| 8 | Master overview of field nodes with remote operator actions | High | High | Designed; not started |

Automatic local backup is a dependency of safe update installation. Feature 1 therefore includes a narrowly scoped pre-update safety snapshot, while the complete scheduled-backup product remains Feature 3.

## Feature 1: automatic updates from GitHub Releases

### Outcome

An onsite operator can discover, download, install, and roll back a stable Windows portable release without manually moving or replacing application files.

### Core behavior

- Check the official GitHub repository for stable releases at startup, on a schedule, and on demand.
- Display the installed version and any available version in Settings.
- Download an update without interrupting the running scoreboard.
- Validate release identity, platform, archive size, and SHA-256 digest.
- Require an explicit onsite confirmation before installation.
- Stop the server, take a pre-update local data snapshot, switch versions, and restart on the same port.
- Verify the restarted application through a health endpoint.
- Roll back the application pointer and data snapshot automatically if health verification fails.
- Keep the previous application version and recent safety snapshots for manual recovery.
- Never install silently during an event.

### Scope boundary

The first version targets the packaged Windows x64 portable release only. Development checkouts, macOS helpers, and generic Node installations report that managed updates are unsupported.

See [automatic-updates-technical-plan.md](./automatic-updates-technical-plan.md) for the implemented protocol and remaining Windows qualification matrix.

## Feature 2: event-driven UI refresh

### Outcome

The admin UI and browser overlay refresh changed settings, published themes, and assets shortly after a successful mutation without repeatedly polling each resource every few seconds.

The application remains correct across browser sleep, network loss, proxy interruptions, and application restarts. Configuration events are notifications and existing resource APIs remain authoritative; latency-sensitive live and operator state is delivered directly.

### Implemented architecture

Use one multiplexed Server-Sent Events endpoint for configuration invalidations, live scoreboard state, and operator-text state:

```text
GET /api/events
```

The server owns a small in-process event hub that:

- tracks connected browser clients
- broadcasts typed events after successful persistence
- assigns monotonically increasing event IDs
- sends heartbeats to keep connections alive
- removes disconnected clients without blocking other clients

Initial event types:

- `system.snapshot`
- `settings.changed`
- `themes.changed`
- `theme.published`
- `assets.changed`
- `teams.changed`
- `live.state`
- `operator-text.state`

`system.snapshot` carries the process instance, resource revision vector, runtime build identity, normalized live state, and operator-text state when a client connects. It covers restart recovery and runtime-version detection; the old process cannot truthfully emit the new runtime identity before an update restart.

Configuration events identify the changed resource or revision without placing settings, themes, assets, or teams on the stream. The two latency-sensitive state events carry their validated payloads directly and replace the former dedicated SSE endpoints.

### Client behavior

Clients should:

1. Fetch initial settings, theme, assets, and runtime metadata normally.
2. Open one shared `/api/events` connection; same-origin embedded overlays use the parent tab's relay.
3. Refetch only the resource affected by each event.
4. Coalesce bursts of duplicate events into one refresh.
5. Reconnect automatically after disconnects.
6. Reconcile against the `system.snapshot` event after reconnect so missed events do not cause stale UI.

The overlay should stop using fast settings, theme, and asset timers once the event path is reliable. A slow fallback refresh remains for environments that cannot maintain SSE connections.

### Runtime and automatic-update interaction

Application updates restart the server and terminate existing browser connections. The overlay should reconnect to `/api/events`, compare the new `system.snapshot` runtime identity, and reload once if the application version or release tag changed.

The runtime-version safety check now runs only as a serialized 60-second fallback while the event connection is unavailable.

### Reliability and security requirements

- Event delivery is best-effort; API snapshots remain authoritative.
- Reconnects must recover without requiring a full manual page refresh.
- Event IDs and `Last-Event-ID` may support short replay buffers, but correctness must not depend on replay.
- Events must be emitted only after a successful write.
- The event endpoint must follow existing local/LAN access rules.
- Event payloads must not expose secrets or private settings values.
- Slow or broken clients must not block server mutations or other subscribers.

### Delivery phases

1. Implement the server event hub and multiplexed SSE endpoint.
2. Emit configuration invalidations and bridge live/operator state into the hub.
3. Add a shared client store with reconnect and refresh coalescing.
4. Replace overlay fast polling and legacy streams while retaining serialized fallbacks.
5. Relay events from Operator Overview to its same-origin iframe.
6. Qualify request volume, connection stability, missed-event recovery, and browser overlay freshness.

### Testing scope

- event delivery to multiple clients
- disconnect cleanup and heartbeat behavior
- event emission only after successful writes
- reconnect and snapshot recovery
- duplicate-event coalescing
- runtime-change reload exactly once
- fallback behavior when SSE is unavailable
- no regression to live scoreboard delivery or managed update restart/rollback

See [event-driven-ui-refresh-technical-plan.md](./event-driven-ui-refresh-technical-plan.md) for the detailed event contract, mutation coverage, client refresh coordinator, draft-safety behavior, rollout phases, and qualification matrix.

## Feature 3: automatic local and cloud backups

### Local phase status

Implemented:

- Backup v2 (`version: 2`) with operations state, originating app version, reason, per-logo SHA-256 and size, and section checksums. Version 1 files still restore.
- A transactional restore: full validation before anything changes, a `pre-restore` safety backup, staged logos, rollback of every document on a failed commit, and old logo deletion only after the commit.
- Automatic backups when the server starts and stops, skipped when nothing changed since the last backup. Because this is a local server, start and stop are the schedule; there is no timer. The startup backup is the guaranteed one, since closing the Windows console window gives the stop backup only a few seconds.
- `pre-import` backups before team registry imports, a manual **Back up now**, and retention of the newest 30 automatic backups by default (manual backups are never pruned).
- `backups/scheduled/` next to the app, plus one optional extra folder such as a USB drive, configurable only from the onsite machine.
- A restore preview with counts and warnings for stored backups and uploaded files.

Remaining: the S3-compatible and Google Drive destinations, and Windows qualification of console-close (`SIGHUP`) behavior and USB paths.

### Outcome

Operators can schedule verified backups and restore the application after machine loss, disk failure, a bad import, or accidental configuration changes.

### Backup contents

The backup v2 format should include:

- application settings
- themes
- teams
- asset metadata
- uploaded asset contents
- operations state, including team-resolution and operator-text overrides
- backup format version
- originating application version
- creation timestamp
- per-entry integrity checksums

Runtime logs should be exported as a separate optional support bundle. Program binaries do not belong in a data backup because they are recovered from a signed or verified release.

Cloud-provider credentials must never be included in a portable backup.

### Destination order

1. Local folder or removable USB storage.
2. S3-compatible storage such as AWS S3, Cloudflare R2, or MinIO.
3. Google Drive.

All destinations should implement one provider interface so scheduling, retention, verification, status reporting, and restore behavior stay consistent.

### Required behavior

- Manual **Back up now** action.
- Scheduled backups.
- Automatic backup before updates and destructive imports.
- Configurable retention with safe defaults.
- Last-success, last-failure, duration, size, and destination status.
- Write to a temporary object or file and finalize only after validation.
- Restore preview that reports backup version, contents, and compatibility.
- Restore into staging and commit atomically.
- Test-restore validation without replacing live data.
- Windows-protected storage for destination credentials where available.

### Existing foundation and gaps

The current full-app JSON export already includes settings, themes, teams, asset metadata, and uploaded asset contents. It does not include operations state, and the current restore removes old asset files before the replacement has fully completed. Backup v2 should be backward-compatible with v1 imports and make restoration transactional.

## Feature 4: temporary ngrok remote access

### Outcome

An onsite operator can deliberately open a temporary HTTPS route that lets trusted offsite staff use the same admin UI against the onsite application.

Remote staff edit onsite state directly. There is no cloud copy to merge, and loss of internet or the tunnel disables only remote access. Local operation and the overlay continue normally.

### Trust and scope decision

The initial version is intentionally designed for a small, trusted team:

- no application user accounts or user-management UI
- no operator/administrator role split
- no application login page or session-cookie system
- one shared, randomly generated Basic Auth credential per remote session
- the same event-configuration and live-operation capabilities available onsite
- no per-person attribution; lifecycle logs identify a shared remote session only

The accepted operational trade-offs are that the credential can be shared, one person cannot be revoked independently, and simultaneous edits remain last-write-wins. Stopping the session or starting a new one revokes the credential for everyone.

### Provider and integration

Use the official `@ngrok/ngrok` JavaScript SDK to create an HTTPS Agent Endpoint from the application process. This avoids a separately installed or supervised command-line process and ties tunnel lifetime to the scoreboard process.

The onsite operator configures an ngrok authtoken once. The token authenticates the scoreboard application to the team's ngrok account; it is not shared with offsite staff. In the packaged Windows application, store it outside exported application data and protect it with current-user Windows DPAPI.

Each remote session uses ngrok Traffic Policy to:

- require one generated Basic Auth username and password
- add an unguessable server-recognized marker to authenticated upstream requests

The application uses that marker to distinguish remote tunnel traffic from real loopback traffic. This is required because the ngrok SDK connects to the local server from loopback, while update mutations currently use loopback origin as a safety boundary. The earliest Fastify request hook rejects malformed or duplicated markers and removes the forwarded `Authorization` header before route hooks, handlers, or normal request logging. Keeping header removal in the application lets the ngrok policy use only currently free actions.

### Operator workflow

1. Once per onsite machine, open **Settings → Remote access**, paste the ngrok authtoken, and select **Save and test**.
2. Select **Start remote access**, choose a duration, and confirm that the credential grants full event-configuration access.
3. The application generates a session username, strong password, expiry, and ngrok HTTPS endpoint.
4. The application performs an authenticated public self-probe before reporting the session active.
5. The UI shows the URL and temporary credential with copy controls, plus start time, expiry, and connection health.
6. Offsite staff opens the URL, clicks ngrok's free-plan **Visit Site** interstitial when shown, completes the Basic Auth prompt, and uses the normal admin UI.
7. Onsite staff selects **Stop remote access**, or the application stops it automatically at expiry or shutdown.
8. A new session always receives a new credential and does not resume automatically after restart.

### Access boundary

Authenticated remote staff may use operations, settings, teams, themes, publishing, assets, imports, exports, and future backup controls.

Two machine-lifecycle areas remain onsite-loopback-only rather than becoming permission roles:

- configuring, starting, and stopping remote access
- software update checks, downloads, installation, result dismissal, skipping, and rollback

### Safety requirements

- Remote access defaults to off.
- Only one remote session may be active at a time.
- A session cannot become active until Basic Auth, request marking, header stripping, and upstream reachability pass a self-probe.
- Unsafe remote requests require an exact same-origin `Origin`; the application no longer reflects arbitrary CORS origins.
- Tunnel-management and update mutations are blocked both at the ngrok policy and application layers.
- The ngrok authtoken is encrypted at rest on packaged Windows and excluded from exports, backups, and logs.
- Temporary usernames, passwords, marker secrets, and Traffic Policy contents remain in memory only and are never logged.
- A visible application-wide indicator remains present while remote access is active.
- Sessions have a short default expiry, a hard maximum duration, and immediate onsite revocation.
- Local overlay URLs continue to use the onsite address.
- Tunnel failure must never stop local polling, control, or overlay rendering.
- Application shutdown and managed-update restart close the endpoint; startup never restores it automatically.

### ngrok free-plan expectations

The free plan is acceptable for occasional support sessions. Operators should expect one account-assigned development domain rather than a new random hostname, ngrok's **Visit Site** browser interstitial, a 20,000 HTTP-request monthly allowance, and 1 GB of outgoing transfer per month. The endpoint still exists only while enabled and its Basic Auth credential rotates for every session. The multiplexed event stream removes the former five-second runtime request load; disconnected clients still use conservative serialized REST fallbacks.

See [remote-access-technical-plan.md](./remote-access-technical-plan.md) for the implementation protocol, API, secret storage, request boundary, failure handling, and qualification matrix.

## Feature 5: additional backup and remote-access providers

After the first backup and ngrok integrations are proven, add providers only in response to operational demand:

- Google Drive as another backup destination
- Tailscale Serve as a private-network remote-access option
- Cloudflare Tunnel when identity-based access or a managed domain is required

Keep provider-specific credentials and lifecycle behavior behind narrow service boundaries. Do not build a general provider framework before the second implementation requires one.

## Feature 6: schedule sync to malaysiapb.com

### Outcome

Matches filled in ahead of time on a match list appear on the event's malaysiapb.com page as a schedule. The event section there becomes **Schedule** plus **Match results**: a game moves from the schedule to the results when its result arrives.

### Notes

- Builds on the live-score push (contract v1, push key per match list). Schedule rows go out with the list's key, like results, and would need a new push kind on the site.
- Each row needs a stable id so the site can match the scheduled game to its later result, and so edits and removals on Matches replace or remove the site's copy, as result deletions do today.
- Applies to lists entered first (manual scoring, or a PBResults event whose schedule is known). Lists filled in as you go have nothing to send ahead.
- The site needs an approved mockup before anything is built there.

### Game matching

The game being played must know which scheduled row it updates, so its live score and result land on that row instead of a new one.

- Today a finished PBResults match fills the first unplayed row with the same two teams, else it appends a row. That works when each pair plays once; a pair that meets twice (group and final) or a name the tablet truncates can pick the wrong row or none.
- Match the live game to its row while it is being played, not only when it ends, so the website shows the scheduled game as live.
- Use order as a tie-breaker: the next unplayed row for those teams, in schedule order.
- Let the operator see and correct the match on Operations or Matches ("Now playing: Game 1.2") when it is ambiguous or wrong.

### Import from JSON

Import matches and schedules from a JSON file with a documented, versioned format, alongside the existing PDF import.

- The format is stable and published in the API reference, so other tools (spreadsheets, tournament software, the site) can produce it.
- Each game carries its own stable id, which the scoreboard keeps, so re-importing an updated schedule updates the same rows and keeps their results instead of duplicating them.
- Fields follow the match list: game number (text, e.g. "1.2"), time, division, stage, home and away team names, best of, notes, breaks.
- Validation before anything changes, with a preview of what is added, changed and removed, like the restore preview.

### Several fields (decisions 2026-12-12)

Example: Laptop 1 runs Field A, Laptop 2 Field B, Laptop 3 Field C.

- **One schedule per event day with a Field column.** One import; moving a game to another field is one cell edit. A single-field event leaves the column empty and works as today.
- **Fields are defined on the site event** (Field A, B, C). Each push key belongs to one field. Importing a schedule checks its Field column against the event's fields and flags unknown names.
- **A laptop knows its field from its push key.** Paste Field B's key and the site tells the laptop it is Field B; there is no separate setting to disagree with it. The push key therefore moves from per match list to per machine.
- **Each laptop shows its own field's games** on Matches and Operations by default, with a "Show all fields" toggle. Game matching looks at this field's unplayed rows first.
- **Only the master sends the schedule** to the site (all fields, stable game ids), so no two laptops overwrite each other. With a single laptop, it is its own master.
- **Each field's laptop sends its own live score and results.** A result carries the game's stable id, so the site moves that game from Schedule to Results whichever field reported it.
- **Site event page:** a field picker (All, A, B, C); each field shows its live card, Up next from its schedule, and its results. Needs an approved mockup first.
- **Game moved to another field:** the master edits the Field cell and resends the schedule; laptops get it on their next pull from the master. A laptop playing a game not in its field's rows falls back to any unplayed row with the same teams, and warns the operator.

### Detailed decisions (2026-12-12)

**Build order:** Feature 6 for a single field, then Feature 7, then multi-field Feature 6 on top of both. Until then a multi-field event imports the same JSON schedule on every laptop and the schedule stays off the site.

**Games**
- Stable game id: ids from a JSON file are kept as given, rows without one (PDF import, typed on Matches, filled in as you go) get one, and an id never changes.
- Game numbers are unique per field. With more than one field they are shown as "Field B · Game 1.2" on Matches, Operations, Pit TV and the site.
- A schedule refers to fields by name, case-insensitive. The import checks names against the event's fields on the site and flags unknown ones.

**Machines and keys**
- The master can also run a field; a one-laptop event is its own master.
- One push key per machine. On the update that introduces it, the active list's key becomes the machine key and other lists' keys are dropped with a notice.

**Game matching**
- The live game is matched to its row as soon as both teams are on the deck, by registry team (`teamId`), not the 8-character tablet name: this field's next unplayed row in schedule order first, then any field's unplayed row with a warning.
- Operations shows "Now playing: Field B · Game 1.2" with a picker. The operator's choice wins until that pair leaves the deck.
- A game picked from another field becomes this field's game: its result goes out under this field, and the master updates the row when it reads results back.
- A game not on the schedule (filled in as you go, or a walk-on) gets a row on the laptop that played it; the master adds that row from the site when it reads results back.

**Results**
- Results are protected from schedule edits: if the master changes or deletes a played game, the result keeps its own teams and score, and the master sees which played games the change touches before sending.
- Both the field laptop and the master can correct a result; the last edit wins on the site.

**Schedule on malaysiapb.com**
- The master sends schedule edits automatically, plus a **Send schedule** button with a preview.
- A **Draft** switch on the match list holds back automatic sending while the master builds or reworks a schedule; turning it off sends the whole schedule. New lists start in Draft.
- The public sees the schedule as soon as it is sent, days ahead of the event too.
- Upcoming games show in schedule order with their printed time; no delay estimates.

## Feature 7: multiple scoreboard nodes (master and followers)

### Outcome

An event can run the scoreboard on several machines (for example one per field) with the same configuration. The master is the chief staff's machine where all configuration happens; followers are operator machines that only run matches.

### Decisions (2026-12-12)

- **Transport:** everything goes through malaysiapb.com, system-wide rather than per event. The master uploads its data there; followers download it.
- **Authentication:** node keys created on the site admin, revocable like push keys. A master key can upload; follower keys can only download. Pasted once per machine and kept in `secrets/`, outside exports and backups.
- **What follows the master:** teams and logos, themes and assets, match lists, and settings. Per-machine values stay local: live feed address, ports, active list, push keys, node key, remote access and other secrets.
- **When:** on demand. A follower presses **Pull from master** and sees a preview of what will change before anything is applied. Nothing changes by surprise during a live match.
- **Local edits:** the master wins. If the follower has local changes, the preview says so and a local backup is taken before replacing them.
- **Follower UI:** synced sections (themes, teams, settings, match list setup) are locked on a follower by default, with a note that the master manages them. An override button in Settings unlocks them for that machine. Operations, scoring and results stay usable.
- **Results:** each field already pushes its results to malaysiapb.com with its push key. The master reads them back from the site onto its own lists, so the master holds every field's results.

### Detailed decisions (2026-12-13)

**Crews and keys**
- The site has **crews** (e.g. "MPL crew"), each with its own master key, follower keys and saved versions, so two crews at events on the same weekend never overwrite each other. "System-wide" above means per crew.
- A machine joins by pasting a node key in Settings; the site tells it the crew name and its role. No key: the machine works alone, as today.
- Failover: a site admin revokes the old master key and creates a new one for another laptop, which pulls the latest version first and then becomes the master. One master per crew at a time.

**Master to followers**
- The master uploads with a **Push to nodes** button, showing when it last pushed. Nothing uploads by itself.
- Each push is one full snapshot (backup v2 minus per-machine values); logos and asset files are uploaded and downloaded only when their SHA-256 is new.
- The site keeps the last **5** versions, readable only with a node key of that crew. A site admin can make an older version the latest again (rollback).
- **Pull from master** downloads everything with progress (the first pull is large: do it before the event, on good internet), then shows a preview. Applying is blocked while a match clock runs and allowed in a break or with no match on; a **Force** option applies anyway.

**What a pull does on a follower**
- Replaces teams, themes, assets, settings and match lists with the master's, taking a local backup first when the follower has local changes.
- Keeps results the master's copy lacks (by `matchId`), lists that exist only on that machine and hold results (marked "only on this machine"; empty ones are removed), and tablet names the operator linked to teams (added to the master's teams).
- Never touches per-machine values.
- Settings unlocked on a follower stay unlocked until the next pull, which replaces those edits and locks again. Linking a tablet name to a team is allowed while locked.

**Results back to the master**
- **Get results from malaysiapb.com** on Matches reads each event's results with that list's push key (push keys gain read access to their own event's results; with fields, a field's key reads every field's results). Each result lands on its game by `gameId`, else as a new game under its field.

**Not in the first version:** tablet names linked on a follower are not sent up to the master; no automatic sync in either direction.

**Site side:** crews, node keys, the snapshot upload and download with hashed files, the version list with rollback, and reading results with a push key. Mockup first.

### Points to settle in the technical design

- Size limits and storage on the site (R2 for files by hash).
- Without internet, every node keeps working on its last copy.

## Feature 8: master overview of field nodes

### Outcome

The crew master laptop shows every field laptop of its crew on one page (deck, score, clock, Now playing game, feed status) and can fix the data around a game on any of them, as the field operator would. The overview and its controls live on the master, never on malaysiapb.com. Many venues have only a local LAN and no internet, so direct LAN control comes first; the site only relays messages, as a fallback for laptops that have internet but no shared network with the master. Traffic is tiny (about 1–2 KB/s per node); Wi-Fi range between fields is the real limit.

### Decisions (2026-12-12)

**What the master can do on a field laptop**
- Link a tablet name to a team and remove a link, pick the Now playing game for a pair on the deck, turn publishing to malaysiapb.com on and off, and restart the PBResults feed poll.
- Not scoring, clocks, towel/base, finishing a match, overlay or Pit TV cues, settings or keys. What goes on air stays with the field operator.

**Connection**
- The master's browser talks only to its own server; the master's server talks to the field laptops. The same page works over the LAN and the relay.
- Each field laptop connects out to the master and keeps the connection open; the master sends actions down it. Only the master needs Windows to allow incoming connections.
- The master announces itself on the LAN every few seconds by UDP broadcast with its crew id. A field laptop with a node key of that crew connects when it hears it. If broadcasts are blocked, the operator types the master's address.

**Trust**
- Only laptops in a Feature 7 crew take part, and the Feature 8 master is the crew master.
- The site gives every node key of a crew a shared crew secret while online, kept in `secrets/crew.json`. The master proves it holds the secret when a field laptop connects; actions are accepted only on a connection that passed. This works with no internet on the day.
- The secret rotates when a site admin revokes a master key (failover). Laptops pick up the new one the next time they check their key online; until then an offline laptop still trusts the old master. If a field laptop hears two masters, it warns and stays with the one it is connected to.
- Feature 8 does not close the open LAN: any device on the venue network can still open a field laptop's Operations page without logging in. Closing that is a separate decision for later.

**Conflicts and what the field operator sees**
- A master action runs through the same code path as the operator's click. No locks; the last change wins and both screens update from app events. If the target is gone (the pair left the deck), the master gets the same 409 the operator would.
- Operations shows a "Master connected" chip, and each master action shows a toast (e.g. "Master picked Field B · Game 1.2"). No approval step; only leaving the crew stops the master.

**Offline**
- A field laptop that drops off turns grey on the master with "last seen 40 s ago" and keeps its last deck and score. Its actions are disabled and nothing is queued. It reconnects by itself when it hears the master again.

**Overview page**
- A **Fields** page in the master's admin nav, shown only on a crew master. Approved mockup: `docs/mockups/fields-overview.html`.
- **Layout:** one card per field laptop, two per row, sized to their content and centred on wide screens. At most 3–4 fields are expected. The page never scrolls, down to a 1280×620 window; spacing tightens with window height instead.
- **A card, top to bottom:**
  - Header: the field name (large), a status chip (All good, Needs a look, Urgent, Out of reach), games played, and who to call.
  - The top problem with its next step and a fix button, plus "+N" for more problems.
  - The playing pair: logo, name and centred score, laid out left and right as on the scorebug, with the name the tablet sent in small text under each team. An unlinked team shows "not linked" instead.
  - The other pair on the deck as a strip, with its score and break timer centred.
  - The next scheduled game on its own line.
  - Footer: one dot per watched item, and the actions (Link names, Pick game, Details).
- **Changing a team:** clicking a team on a card, or the card's Teams button, opens the same team picker as Operations for both sides of the playing pair. It works whether the name is unlinked or was matched automatically, so a wrong match can be fixed; the tablet name under each team is how the master spots one. It uses the existing `/api/operations/resolve` route, including "always use this team for this tablet name".
- **Who to call:** a free-text line per field (e.g. "Ahmad · radio ch 3"), typed on the master in the field's Details. It stays on the master.
- **What to watch:** set per field in Details, since not every field streams. Watched items raise problems and alert sounds; unwatched ones show only in Details. A new field watches Feed, Laptop reachable and Team names; vMix overlay, Pit TV and Website results start off.
- **Alert sounds:** generated in the browser, no sound file. Urgent problems (e.g. vMix lost the scoreboard) repeat every 30 s; needs-a-look problems play once. Opening the field silences its alarm until a new problem appears; the toolbar has a mute.
- **Not tracked:** how late a field runs against the schedule, and an estimated end of day.
- **Event log:** problems and results across all fields, in a drawer from the toolbar (or in the empty slot with three fields). Kept in the master's memory for the day only and cleared on restart.

**Relay through malaysiapb.com (phase 2)**
- Ships after LAN control, using the same messages.
- Plain HTTPS with node keys: each field laptop posts its status about every 2 s and picks up waiting actions; the master reads statuses and posts actions. The site keeps only the latest status per node and holds actions for about 10 s; nothing is stored long-term.
- A field laptop uses the LAN whenever it hears the master there, switches to the relay after about 15 s without it, and back as soon as the LAN returns.
- Site work (relay endpoints, crew secret on node keys, rotation on failover) is built by the malaysiapb agent after Rizal approves a mockup.

**Release:** the release hold now also waits for Feature 8 phase 1 (LAN control).

## Suggested delivery sequence

1. Implement the release manifest and packaged build metadata needed by managed updates.
2. Install a stable root launcher and updater coordinator.
3. Implement update checking, verified download, installation, health checking, and rollback.
4. Add the event hub and event-driven UI refresh path.
5. Add the pre-update local data snapshot used by Feature 1.
6. Generalize that snapshot into backup v2 with scheduled local destinations.
7. Add an S3-compatible backup destination.
8. Add the temporary ngrok remote-access session, hardened remote request boundary, and Windows-protected authtoken storage.
9. Qualify Basic Auth, SSE, expiry, revocation, shutdown, and Windows portable packaging against a real ngrok account.
10. Add Google Drive, Tailscale, or Cloudflare integrations based on operator demand.

## Product principles for this roadmap

- Local operation always wins over cloud convenience.
- No silent restart or update during live production.
- Every destructive operation gets validation, a recovery path, and a visible result.
- Remote access is temporary, explicit, authenticated, visibly active, and recorded at the shared-session lifecycle level.
- Provider integrations are replaceable adapters rather than core application dependencies.
- Backward compatibility is required for existing portable data and export packages.
