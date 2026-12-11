import { z } from "zod";
import { matchTeamName } from "./teamMatching.js";
import type { ScheduledGame, ScheduledSide } from "./matchList.js";
import type { NormalizedLiveState, TeamMatchResult, TeamRecord } from "./theme.js";

/**
 * Live scores pushed to malaysiapb.com. The contract (v1) is shared with the malaysiapb-next repo: change it in both.
 * One push key = one event. `main` is the pair playing now; `second` is the other pair taking turns on the same deck
 * (they swap every point), or null when the deck runs one pair.
 */

export const DEFAULT_WEBSITE_URL = "https://malaysiapb.com";

export type WebsiteTimer = { value: number; running: boolean };
export type WebsiteTeam = { name: string; tabletName: string; score: number };
export type WebsitePair = { matchId: string; left: WebsiteTeam; right: WebsiteTeam };
export type WebsiteLiveState = {
  /** GAME or BREAK. */
  phase: string;
  /** The tablet's state code: RUNNING, STOPPED, END, TOWEL1, BASE2… */
  state: string;
  sidesSwitched: boolean;
  gameTimer: WebsiteTimer;
  breakTimer: WebsiteTimer;
  secondGameTimer: WebsiteTimer | null;
  main: WebsitePair | null;
  second: WebsitePair | null;
};
export type WebsiteResult = { matchId: string; left: WebsiteTeam; right: WebsiteTeam; endedAt: string; division: string; stage: string };
export type WebsitePush =
  | { v: 1; kind: "state"; seq: number; sentAt: string; state: WebsiteLiveState; raw: unknown }
  | { v: 1; kind: "result"; seq: number; sentAt: string; result: WebsiteResult }
  | { v: 1; kind: "offline"; seq: number; sentAt: string };

export const websiteStatusSchema = z.object({
  /** The operator's Publish switch. Off at every start. */
  publishing: z.boolean(),
  /** The active match list: its push key decides the event on the site. */
  activeListId: z.string().nullable(),
  activeListName: z.string().nullable(),
  /** The active list has a push key. */
  hasKey: z.boolean(),
  /** The active list key's last four characters, to tell keys apart without showing them. */
  keyHint: z.string().nullable(),
  /** Last four characters of each list's key, by list id. */
  keyHints: z.record(z.string(), z.string()),
  url: z.string(),
  /** off: not publishing. waiting: publishing, nothing to send (feed not live). ok/error: the last push. */
  connection: z.enum(["off", "waiting", "ok", "error"]),
  lastError: z.string().nullable(),
  /** Stored results the site has not accepted in their current form. */
  unsentResults: z.number().int().nonnegative()
});
export type WebsiteStatus = z.infer<typeof websiteStatusSchema>;

/** A finished match: END during the break. The token changes only when a different result appears. */
export function completedMatchToken(live: NormalizedLiveState) {
  if (live.state !== "END" || live.period !== "BREAK") return null;
  return `${live.round}|${live.displayLeftTeam.name}|${live.displayRightTeam.name}|${live.displayLeftTeam.score}|${live.displayRightTeam.score}`;
}

/** The same two teams in either order and either slot; null until both teams are named (the site needs both). */
export function pairKey(a: string, b: string) {
  const names = [a.trim().toLowerCase(), b.trim().toLowerCase()];
  return names.some((name) => !name) ? null : names.sort().join("|");
}

/** One id per pair while it stays on the deck, in either slot. A pair that leaves and comes back is a new match. */
export class MatchIds {
  private ids = new Map<string, string>();

  constructor(private readonly newId: () => string) {}

  /** The pairs on the deck now; forgets the rest. */
  update(keys: Array<string | null>) {
    const present = new Set(keys.filter((key): key is string => key !== null));
    for (const key of this.ids.keys()) if (!present.has(key)) this.ids.delete(key);
    for (const key of present) if (!this.ids.has(key)) this.ids.set(key, this.newId());
  }

  get(key: string | null) {
    return key ? (this.ids.get(key) ?? null) : null;
  }
}

function timer(value: { value: number; state: number }): WebsiteTimer {
  // The site takes whole seconds.
  return { value: Math.max(0, Math.round(value.value)), running: value.state === 2 };
}

/** The registry's full name helps the site find the team; the tablet's 8-character name is the fallback. */
function team(tabletName: string, score: number, match: TeamMatchResult | null): WebsiteTeam {
  return { name: match?.team?.canonicalName.trim() || tabletName, tabletName, score };
}

/** The tablet names of the pairs on the deck: main, then second (null when absent). */
export function deckPairs(live: NormalizedLiveState): [string | null, string | null] {
  const main = pairKey(live.displayLeftTeamMatch.inputName, live.displayRightTeamMatch.inputName);
  const second = Array.isArray(live.secondGame) && live.secondGame.length >= 2 ? pairKey(live.secondGame[0].name, live.secondGame[1].name) : null;
  return [main, second];
}

export function buildWebsiteState(live: NormalizedLiveState, ids: MatchIds, teams: TeamRecord[]): WebsiteLiveState {
  const [mainKey, secondKey] = deckPairs(live);
  const mainId = ids.get(mainKey);
  const secondId = ids.get(secondKey);
  const second = Array.isArray(live.secondGame) && live.secondGame.length >= 2 ? live.secondGame : null;
  return {
    phase: live.period,
    state: live.state,
    sidesSwitched: live.sidesSwitched !== 0,
    gameTimer: timer(live.gameTimer),
    breakTimer: timer(live.breakTimer),
    secondGameTimer: live.secondGameTimer ? timer(live.secondGameTimer) : null,
    main: mainId
      ? {
          matchId: mainId,
          left: team(live.displayLeftTeamMatch.inputName, live.displayLeftTeam.score, live.displayLeftTeamMatch),
          right: team(live.displayRightTeamMatch.inputName, live.displayRightTeam.score, live.displayRightTeamMatch)
        }
      : null,
    second:
      second && secondId
        ? {
            matchId: secondId,
            left: team(second[0].name, second[0].score, matchTeamName(second[0].name, teams)),
            right: team(second[1].name, second[1].score, matchTeamName(second[1].name, teams))
          }
        : null
  };
}

/**
 * A match that just ended on the deck, by its starting position: home started on the left, away on the right. Sides
 * switch every point and the feed lists teams in screen order, so with `sidesSwitched` the home team is on the right.
 */
export type FinishedTeam = { tabletName: string; teamId: string | null; score: number };
export type FinishedMatch = { matchId: string; home: FinishedTeam; away: FinishedTeam; endedAt: string };

export function finishedMatch(live: NormalizedLiveState, ids: MatchIds, endedAt: string): FinishedMatch | null {
  const matchId = ids.get(deckPairs(live)[0]);
  if (!matchId) return null;
  const side = (match: TeamMatchResult, score: number): FinishedTeam => ({
    tabletName: match.inputName.trim(),
    teamId: match.status === "matched" ? (match.team?.id ?? null) : null,
    score
  });
  const left = side(live.displayLeftTeamMatch, live.displayLeftTeam.score);
  const right = side(live.displayRightTeamMatch, live.displayRightTeam.score);
  return live.sidesSwitched === 1 ? { matchId, home: right, away: left, endedAt } : { matchId, home: left, away: right, endedAt };
}

/** The game's result as the website takes it, or null when it has none (or no team names to show). */
export function websiteResultFor(game: ScheduledGame, teams: TeamRecord[]): WebsiteResult | null {
  if (!game.result) return null;
  const side = (s: ScheduledSide, score: number): WebsiteTeam => {
    const team = s.teamId ? teams.find((item) => item.id === s.teamId) : null;
    return { name: (team?.canonicalName.trim() || s.name.trim() || s.label.trim()).slice(0, 160), tabletName: s.label.trim().slice(0, 40), score };
  };
  const left = side(game.home, game.result.home);
  const right = side(game.away, game.result.away);
  if (!left.name || !right.name) return null;
  return { matchId: game.result.matchId, left, right, endedAt: game.result.endedAt, division: game.division.trim(), stage: game.stage.trim() };
}
