# PBResults Scoreboard

Browser-based scoreboard control, team resolution, and overlay tooling for [PBResults](https://www.paintballresults.com/) live feeds.

This project is built for paintball broadcast workflows where PBResults provides the upstream `/live` data and the overlay is consumed as a browser source in tools like vMix. Events that don't run PBResults can score by hand instead (see [Running without PBResults](./SETUP.md#running-without-pbresults)).

![Live scoreboard overlay on air: MBPJ Impact theme, RACUN NUSANTARA 1–1 CHAOS BANDITS](./docs/images/readme/overlay-hero.png)

## Why this exists

The default PBResults scoreboard is too basic for broadcast use and does not offer much flexibility in look and feel.

![The stock PBResults scoreboard](./docs/images/default-scoreboard-example.png)

This project exists to add:

- custom scoreboard styling and layout control
- stronger broadcast presentation
- team logo handling
- live operator resolution for difficult team names
- a full-screen scoreboard for the TVs in the player pits
- a workflow that fits real event production instead of a fixed stock scoreboard

## Important URLs

The server listens on port `3000` by default (set `PORT` to change it). Replace `localhost` with the PC's network address to open a page from another device, such as a pit TV.

| URL | What it is | Who uses it |
|---|---|---|
| `http://localhost:3000/admin/operations` | Live control: on-air preview, team names, operator text, checks | Operator, during the event |
| `http://localhost:3000/overlay/live` | The broadcast scoreboard, 1920 × 1080, transparent | vMix or OBS browser source |
| `http://<this-pc>:3000/pitside` | Full-screen scoreboard for the pit TVs; add `?inset=3` for a TV that crops its edges, or `?fx=best` (or `low`) to override the animation quality | The TVs in the home and away pits |
| `/overlay/preview/:themeId` | A theme rendered with live data before it goes on air | Designer |
| `/admin/themes`, `/admin/teams`, `/admin/matches`, `/admin/assets` | Setup: themes, team list and logos, match lists, uploaded images | Before the event |
| `/admin/settings`, `/admin/maintenance` | Score source, feed address, branding; backups, updates, remote access | Before the event |
| `/api/health`, `/api/live` | Quick checks: the server is up, and what the feed is sending | Troubleshooting |

## Visual tour

### Operations

The live control page keeps the on-air scoreboard, team matches, operator text, and production checks in one view.

![Operations page with the on-air scoreboard, team names, operator text and checks](./docs/images/readme/admin-operations.png)

### Theme editor

Design directly on the broadcast frame, adjust the selected piece in Properties, and switch between live and event preview states.

![Full-window theme editor with canvas, Properties and Layers](./docs/images/readme/admin-editor.png)

### Themes, teams and matches

| Themes | Teams |
|---|---|
| ![Theme gallery with live previews and the theme on air](./docs/images/readme/admin-themes.png) | ![Team list with logos, scoreboard names and match names](./docs/images/readme/admin-teams.png) |

![Match list from a schedule PDF, with turn groups and best-of per game](./docs/images/readme/admin-matches.png)

### Pit TV

A full-screen scoreboard for the TVs in the player pits, at `/pitside`. It follows the same match as the stream overlay, shows the other team pair sharing the deck (two matches take turns: A vs B, then C vs D), and makes the break unmistakable.

| Game | Break |
|---|---|
| ![Pit TV during play: scores, team names and logos, the game clock](./docs/images/readme/pit-game.jpg) | ![Pit TV in a break: green break clock, game time left above it](./docs/images/readme/pit-break.jpg) |

Towel, base hit, winner and timeout each play a short full-screen animation, and play starting gets its own.

| **Winner** | **Play starts** |
|---|---|
| ![Winner animation with confetti, the team logo and the final score](./docs/images/readme/pit-winner.gif) | ![Break ends: the clock punches in and GAME stamps](./docs/images/readme/pit-play-start.gif) |
| **Base hit** | **Towel** |
| ![Base hit: a paint splat bursts behind the team logo](./docs/images/readme/pit-base.gif) | ![Towel: a gloved hand rises and waves a white flag with the team logo](./docs/images/readme/pit-towel.gif) |

## What it does

- polls a PBResults `/live` feed, or lets the operator score the match by hand when an event has no feed
- normalizes live state for overlays and operator UI
- provides an operator-first live control page with an on-air preview, team resolution, operator text, and readiness checks
- lets you build and publish scoreboard themes in a full-window visual editor with snapping, layers, and preview states
- supports designer-created free text and image layers
- exposes operator-controlled text with explicit Take and Reset actions during live production
- drives full-screen pit TVs with the live score, the other match sharing the deck, and animations for towel, base, winner and timeout
- manages team registry, aliases, and learned live match names
- resolves uncertain or truncated live team names during production
- exports/imports full app state, teams, and themes
- packages a Windows portable build for one-click operator use
- checks, verifies, installs, health-checks, and rolls back Windows portable updates
- refreshes configuration across open admin tabs and overlays through typed SSE invalidations

## Main pages

- `/admin/operations`
  - on-air scoreboard preview and browser-source URL
  - live team resolution and operator text Take controls
  - in manual scoring: teams, scores, game and break clocks, timeouts, finish, towel and base, Undo, with keyboard shortcuts
  - switch sides: automatic in a best-of after a set with a point (the teams and scores swap ends; a set on time keeps them), plus a Switch sides button for corrections
  - with a match list in use: Next match loads the next scheduled game's teams; a best-of series keeps one running score across its sets (only the clock resets); games in a turn group take turns (set 1 of each, then set 2, ...), with groups set per game on the Matches page and best-of series grouped by division and stage by default; a series level after its last set goes to overtime, then a one-on-one, in turn with the rest of its turn group (score kept, next point wins)
  - feed, theme, and team readiness checks
  - Pit TV: animations on or off, test animations, edge fit for TVs that crop
- `/admin/themes`
  - theme gallery with live previews and Put on air
  - full-window theme editor with Properties, Layers, and Preview as controls
- `/admin/teams`
  - team registry, logos, aliases, live match names, and side-panel editing
- `/admin/matches`
  - match lists from schedule PDFs (Malaysia Paintball Hub layout), one per day, with the one manual scoring follows
  - link the schedule's team names to the team list, fill knockout teams, set best-of and turn groups per game
- `/admin/assets`
  - uploaded logos and images used by themes and teams
- `/admin/settings`
  - score source (PBResults feed or manual), feed address and check interval, manual clock lengths (game, break, timeout, overtime, one-on-one), branding, pit TV options, upload preferences (saved together)
- `/admin/maintenance`
  - backup and restore, software updates, remote access (each action applies right away)
- `/overlay/live`
  - live overlay output for OBS/vMix/browser source use
- `/pitside`
  - full-screen scoreboard for the pit TVs (16:9, scaled to fit any TV)

## Tech stack

- Fastify
- React
- Vite
- TypeScript
- Zod
- Sharp

## Requirements

- Node.js 22
- pnpm 10

The repo includes one-click helper scripts for macOS and Windows dev setup:

- `setup.command`
- `setup.bat`
- `run.command`
- `run.bat`

## Local development

```sh
pnpm install
pnpm build
pnpm dev
```

Helpful commands:

```sh
pnpm test
pnpm build
pnpm dev
pnpm package:windows:portable
```

The dev launcher opens the admin UI in your browser and prints the selected ports.

## Runtime data

This repo does **not** track live/runtime state.

These are generated locally and ignored:

- `data/settings.json`
- `data/themes.json`
- `data/teams.json`
- `data/assets.json`
- `data/operations.json`
- `data/uploads/*`
- `logs/*`
- `dist/*`

On first server start, the app bootstraps missing data files automatically.

The default upstream URL is intentionally generic:

```text
http://127.0.0.1:5000
```

Change it in `/admin/settings` for your PBResults environment.

## Windows portable packaging

This repo supports a Windows portable release format for operator machines.

Build command:

```sh
pnpm package:windows:portable
```

Important:

- portable packaging must be built on Windows or Windows CI
- the packaged app opens `/admin/operations`
- operators use `/overlay/live` as the vMix browser source
- Settings checks the official stable GitHub Release feed automatically by default
- downloads are verified against the release manifest and SHA-256 before staging
- installation always requires local confirmation and creates a stopped-state data snapshot
- failed health checks restore the previous application and data snapshot automatically
- packaged coordinator scripts carry independent versions and atomically refresh older root copies when no update transaction is active

- only the current and previous versions are kept; older versions and update leftovers are removed automatically

The updater runs on the bundled Node runtime (updater protocol 2). Installations from before this change used
PowerShell coordinators and cannot update themselves to it: extract the new portable ZIP once and copy the old
`data/` folder into it (or restore a backup in Maintenance).

See also:

- [SETUP.md](./SETUP.md)
- [docs/project-context.md](./docs/project-context.md)
- [docs/api-reference.md](./docs/api-reference.md)

## Pit TV app (Android TV)

Pit TVs can run the Android TV app instead of a browser. It finds the scoreboard laptop on the network by itself, so nobody types an IP address. Each release has it attached as `pbresults-pit-tv.apk`; install steps are in [android/README.md](./android/README.md).

## Creating a release

Maintainers can start a complete Windows release from a clean, synchronized `main` branch:

```sh
pnpm release 1.7.0
```

The command validates the version and repository, runs the local checks, creates the annotated `v1.7.0` tag, and pushes only that tag. The tag triggers GitHub Actions, which builds the Windows portable package, validates its manifest and SHA-256, creates the matching GitHub Release, attaches both the versioned ZIP and update manifest, and publishes it. A separate job then attaches the signed Pit TV app (`pbresults-pit-tv.apk`); if it fails, the Windows release is unaffected.

The first release containing the managed updater must still be installed using the earlier manual `app/` replacement process. Starting it once bootstraps the stable root launcher; later updater-protocol-1 releases can then be installed from Maintenance. Existing v1.9 installations additionally require the one-time root-script repair described above.

Useful options:

```sh
pnpm release 1.7.0 --dry-run
pnpm release 1.7.0 --yes
pnpm release 1.7.0 --skip-checks
```

Manual runs of the Windows workflow create an Actions artifact for testing but do not publish a GitHub Release.

Versioning convention:

- new feature: increment the minor version, such as `1.6.0` to `1.7.0`
- bug fix: increment the patch version, such as `1.7.0` to `1.7.1`
- breaking compatibility or data change: increment the major version

## Documentation

- [docs/project-context.md](./docs/project-context.md)
  - architecture, runtime assumptions, team resolution, packaging model
- [docs/api-reference.md](./docs/api-reference.md)
  - route-by-route API surface and important response shapes
- [docs/manual-mode-technical-plan.md](./docs/manual-mode-technical-plan.md)
  - how manual scoring works and how it maps onto the PBResults feed shape
- [docs/planned-next-features.md](./docs/planned-next-features.md)
  - prioritized operational roadmap for updates, backups, and secure remote configuration
- [docs/automatic-updates-technical-plan.md](./docs/automatic-updates-technical-plan.md)
  - implementation-grade plan for managed Windows portable updates and rollback
- [docs/remote-access-technical-plan.md](./docs/remote-access-technical-plan.md)
  - implementation-grade plan for temporary ngrok remote access and its security boundary
- [docs/pitside-view-technical-plan.md](./docs/pitside-view-technical-plan.md)
  - the pit TV screen: layout, live updates, animations, and Operations controls
- [docs/rehearsal-mode-technical-plan.md](./docs/rehearsal-mode-technical-plan.md)
  - testing the real overlay with a simulated match before doors open
- [docs/overlay-health-technical-plan.md](./docs/overlay-health-technical-plan.md)
  - how Operations knows the live overlay is connected and rendering
- [docs/theme-ai-assistant-technical-plan.md](./docs/theme-ai-assistant-technical-plan.md)
  - describing a theme change in words, reviewing it, and applying it
