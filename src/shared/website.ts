import { z } from "zod";
import { matchTeamName, normalizeTeamName } from "./teamMatching.js";
import { gameNumberText, isPlaceholderLabel, onField, type MatchList, type ScheduledGame, type ScheduledSide } from "./matchList.js";
import type { NormalizedLiveState, TeamMatchResult, TeamRecord } from "./theme.js";

/**
 * Live scores pushed to malaysiapb.com. The contract (v1) is shared with the malaysiapb-next repo: change it in both.
 * One push key = one event. `main` is the pair playing now; `second` is the other pair taking turns on the same deck
 * (they swap every point), or null when the deck runs one pair.
 */

export const DEFAULT_WEBSITE_URL = "https://malaysiapb.com";

export type WebsiteTimer = { value: number; running: boolean };
export type WebsiteTeam = { name: string; tabletName: string; score: number };
/** gameId: the scheduled game this pair is playing, when it is on the schedule. */
export type WebsitePair = { matchId: string; left: WebsiteTeam; right: WebsiteTeam; gameId?: string };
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
/** gameId: the scheduled game (match list row id) the result belongs to; the site takes that game off the schedule. */
export type WebsiteResult = {
  matchId: string;
  left: WebsiteTeam;
  right: WebsiteTeam;
  endedAt: string;
  division: string;
  stage: string;
  gameNumber: string | null;
  gameId: string;
};
/** A side of a scheduled game: the team, or null with a label when it is not known yet ("Winner G38"). */
export type WebsiteScheduleTeam = { name: string; tabletName: string };
export type WebsiteScheduleGame = {
  gameId: string;
  gameNumber: string | null;
  /** Local time, 24-hour "HH:MM", or "". */
  time: string;
  kind: "game" | "break";
  division: string;
  stage: string;
  /** The field it is played on, as the event names it; "" when none. */
  field: string;
  home: WebsiteScheduleTeam | null;
  homeLabel: string;
  away: WebsiteScheduleTeam | null;
  awayLabel: string;
  bestOf: 1 | 3 | 5;
  notes: string;
};
/** One match list's schedule; it replaces the site's copy of that schedule (scheduleId = list id). */
export type WebsiteSchedule = { scheduleId: string; name: string; date: string | null; games: WebsiteScheduleGame[] };
export type WebsitePush =
  | { v: 1; kind: "state"; seq: number; sentAt: string; state: WebsiteLiveState; raw: unknown }
  | { v: 1; kind: "result"; seq: number; sentAt: string; result: WebsiteResult }
  | { v: 1; kind: "offline"; seq: number; sentAt: string }
  /** A result removed on the scoreboard: the site deletes it. Deleting one it does not have is fine. */
  | { v: 1; kind: "result-deleted"; seq: number; sentAt: string; matchId: string }
  | ({ v: 1; kind: "schedule"; seq: number; sentAt: string } & WebsiteSchedule)
  /** A match list deleted here: the site removes its schedule; results stay. */
  | { v: 1; kind: "schedule-deleted"; seq: number; sentAt: string; scheduleId: string };

export const websiteStatusSchema = z.object({
  /** The operator's Publish switch. Off at every start. */
  publishing: z.boolean(),
  activeListId: z.string().nullable(),
  activeListName: z.string().nullable(),
  /** This machine has a push key. One key per machine: it decides the event and the field. */
  hasKey: z.boolean(),
  /** The key's last four characters, to tell keys apart without showing them. */
  keyHint: z.string().nullable(),
  /** What the site says the key belongs to (GET /api/live/me); null until it answered. */
  event: z.object({ id: z.string(), name: z.string() }).nullable().default(null),
  /** This machine's field ("Field B"); null when the event has none. */
  field: z.string().nullable().default(null),
  /** The event's fields, in the site's order. */
  fields: z.array(z.string()).default([]),
  /** Why the site's answer about the key is missing (unreachable, refused). */
  keyError: z.string().nullable().default(null),
  /** One-off message, e.g. about keys moved to this machine on an update. */
  notice: z.string().nullable().default(null),
  url: z.string(),
  /** off: not publishing. waiting: publishing, nothing to send (feed not live). ok/error: the last push. */
  connection: z.enum(["off", "waiting", "ok", "error"]),
  lastError: z.string().nullable(),
  /** Stored results the site has not accepted in their current form. */
  unsentResults: z.number().int().nonnegative(),
  /** Lists (with a key) whose current schedule the site does not have, drafts included. */
  unsentSchedules: z.array(z.string()).default([]),
  /** The pairs on the deck and the active list's game each one is playing (rowId "" = not on the schedule). */
  deck: z
    .array(
      z.object({
        matchId: z.string(),
        home: z.string(),
        away: z.string(),
        rowId: z.string().nullable(),
        title: z.string().nullable(),
        /** False when the operator picked the game. */
        auto: z.boolean(),
        /** The game is on another field's schedule. */
        otherField: z.boolean().default(false)
      })
    )
    .default([])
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

/**
 * One id per pair while it stays on the deck, in either slot. A pair that leaves and comes back is a new match. Each
 * pair also keeps its deck slot: 1 for the pair that played first (main when it arrived), 2 for the other.
 */
export class MatchIds {
  private ids = new Map<string, string>();
  private slots = new Map<string, 1 | 2>();

  constructor(private readonly newId: () => string) {}

  /** The pairs on the deck now, main first; forgets the rest. */
  update(keys: Array<string | null>) {
    const present = keys.filter((key): key is string => key !== null);
    for (const key of this.ids.keys()) {
      if (!present.includes(key)) {
        this.ids.delete(key);
        this.slots.delete(key);
      }
    }
    for (const key of present) {
      if (this.ids.has(key)) continue;
      this.ids.set(key, this.newId());
      const partner = present.find((other) => other !== key && this.slots.has(other));
      this.slots.set(key, partner ? (this.slots.get(partner) === 1 ? 2 : 1) : key === keys[0] ? 1 : 2);
    }
  }

  get(key: string | null) {
    return key ? (this.ids.get(key) ?? null) : null;
  }

  slot(key: string | null): 1 | 2 {
    return (key && this.slots.get(key)) || 1;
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

/** rows: the scheduled game each pair on the deck is playing, by match id. */
export function buildWebsiteState(live: NormalizedLiveState, ids: MatchIds, teams: TeamRecord[], rows: Map<string, string> = new Map()): WebsiteLiveState {
  const gameId = (matchId: string) => (rows.get(matchId) ? { gameId: rows.get(matchId) } : {});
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
          right: team(live.displayRightTeamMatch.inputName, live.displayRightTeam.score, live.displayRightTeamMatch),
          ...gameId(mainId)
        }
      : null,
    second:
      second && secondId
        ? {
            matchId: secondId,
            left: team(second[0].name, second[0].score, matchTeamName(second[0].name, teams)),
            right: team(second[1].name, second[1].score, matchTeamName(second[1].name, teams)),
            ...gameId(secondId)
          }
        : null
  };
}

/**
 * A match that just ended on the deck, by its starting position: home started on the left, away on the right. Sides
 * switch every point and the feed lists teams in screen order, so with `sidesSwitched` the home team is on the right.
 */
export type FinishedTeam = { tabletName: string; teamId: string | null; score: number };

/** A result as malaysiapb.com gives it back (GET /api/live/results): pushed by any machine on the event. */
export const siteResultSchema = z.object({
  matchId: z.string().min(1),
  gameId: z.string().nullable().optional(),
  left: z.object({ name: z.string(), tabletName: z.string().default(""), score: z.number() }),
  right: z.object({ name: z.string(), tabletName: z.string().default(""), score: z.number() }),
  endedAt: z.string(),
  field: z.string().nullable().optional()
});
export type SiteResult = z.infer<typeof siteResultSchema>;
/**
 * A schedule side is this team: the registry team when both have one, else the name. The tablet cuts names to 8
 * characters, so an 8-character tablet name also matches a longer printed name that starts with it.
 */
export function sideIs(side: ScheduledSide, team: Pick<FinishedTeam, "tabletName" | "teamId">) {
  if (side.teamId && team.teamId) return side.teamId === team.teamId;
  const wanted = normalizeTeamName(team.tabletName);
  if (!wanted) return false;
  const cut = team.tabletName.trim().length >= 8;
  return [side.label, side.name].some((name) => {
    const printed = normalizeTeamName(name);
    return Boolean(printed) && (printed === wanted || (cut && printed.startsWith(wanted)));
  });
}

/** The game plays these two teams, either way round. */
export function gamePlays(game: ScheduledGame, a: Pick<FinishedTeam, "tabletName" | "teamId">, b: Pick<FinishedTeam, "tabletName" | "teamId">) {
  return game.kind === "game" && ((sideIs(game.home, a) && sideIs(game.away, b)) || (sideIs(game.home, b) && sideIs(game.away, a)));
}

/**
 * The first unplayed game in schedule order for these teams that no other pair on the deck has: on this field first,
 * then on any field.
 */
export function scheduledRowFor(
  list: MatchList,
  a: Pick<FinishedTeam, "tabletName" | "teamId">,
  b: Pick<FinishedTeam, "tabletName" | "teamId">,
  taken: Set<string>,
  field: string | null = null
) {
  const open = list.games.filter((game) => !game.result && !taken.has(game.id) && gamePlays(game, a, b));
  return open.find((game) => onField(game, field)) ?? open[0] ?? null;
}

export type DeckPair = { matchId: string; a: FinishedTeam; b: FinishedTeam };

/** The named pairs on the deck now, main first, with their teams resolved against the registry. */
export function deckTeams(live: NormalizedLiveState, ids: MatchIds, teams: TeamRecord[]): DeckPair[] {
  const [mainKey, secondKey] = deckPairs(live);
  const pairs: DeckPair[] = [];
  const resolved = (match: TeamMatchResult | null, name: string): FinishedTeam => ({
    tabletName: name.trim(),
    teamId: match?.status === "matched" ? (match.team?.id ?? null) : null,
    score: 0
  });
  const mainId = ids.get(mainKey);
  if (mainId) {
    pairs.push({
      matchId: mainId,
      a: resolved(live.displayLeftTeamMatch, live.displayLeftTeamMatch.inputName),
      b: resolved(live.displayRightTeamMatch, live.displayRightTeamMatch.inputName)
    });
  }
  const secondId = ids.get(secondKey);
  if (secondId && Array.isArray(live.secondGame) && live.secondGame.length >= 2) {
    const [x, y] = live.secondGame;
    pairs.push({ matchId: secondId, a: resolved(matchTeamName(x.name, teams), x.name), b: resolved(matchTeamName(y.name, teams), y.name) });
  }
  return pairs;
}

/** Where the match sat on its deck: slot 1 played first, 2 is the other pair; partnerMatchId is that other pair. */
export type FinishedDeck = { slot: 1 | 2; partnerMatchId: string | null };
/** rowId: the game it was matched to on the deck; "" when it is not on the schedule; absent to look it up when written. */
/** field: the field of the machine that played it; its game becomes that field's. */
export type FinishedMatch = { matchId: string; home: FinishedTeam; away: FinishedTeam; endedAt: string; deck?: FinishedDeck; rowId?: string; field?: string | null };

export function finishedMatch(live: NormalizedLiveState, ids: MatchIds, endedAt: string): FinishedMatch | null {
  const [mainKey, secondKey] = deckPairs(live);
  const matchId = ids.get(mainKey);
  if (!matchId) return null;
  const deck: FinishedDeck = { slot: ids.slot(mainKey), partnerMatchId: ids.get(secondKey) };
  const side = (match: TeamMatchResult, score: number): FinishedTeam => ({
    tabletName: match.inputName.trim(),
    teamId: match.status === "matched" ? (match.team?.id ?? null) : null,
    score
  });
  const left = side(live.displayLeftTeamMatch, live.displayLeftTeam.score);
  const right = side(live.displayRightTeamMatch, live.displayRightTeam.score);
  return live.sidesSwitched === 1 ? { matchId, home: right, away: left, endedAt, deck } : { matchId, home: left, away: right, endedAt, deck };
}

/** The game's result as the website takes it, or null when it has none (or no team names to show). */
export function websiteResultFor(game: ScheduledGame, teams: TeamRecord[]): WebsiteResult | null {
  if (!game.result) return null;
  const left = { ...scheduleTeam(game.home, teams), score: game.result.home };
  const right = { ...scheduleTeam(game.away, teams), score: game.result.away };
  if (!left.name || !right.name) return null;
  return {
    matchId: game.result.matchId,
    left,
    right,
    endedAt: game.result.endedAt,
    division: game.division.trim(),
    stage: game.stage.trim(),
    gameNumber: gameNumberText(game) || null,
    gameId: game.id
  };
}

/** The registry's full name helps the site find the team; the printed (or tablet) name is the fallback. */
function scheduleTeam(side: ScheduledSide, teams: TeamRecord[]): WebsiteScheduleTeam {
  const team = side.teamId ? teams.find((item) => item.id === side.teamId) : null;
  return { name: (team?.canonicalName.trim() || side.name.trim() || side.label.trim()).slice(0, 160), tabletName: side.label.trim().slice(0, 40) };
}

/** "9:05" → "09:05"; anything that is not a 24-hour time → "". */
function scheduleTime(text: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  return match && Number(match[1]) < 24 && Number(match[2]) < 60 ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
}

/** The list's schedule as the website takes it: every row in order, played ones too (their results move them). */
export function websiteScheduleFor(list: MatchList, teams: TeamRecord[]): WebsiteSchedule {
  const side = (s: ScheduledSide) => {
    const known = !isPlaceholderLabel(s.label) && (s.teamId || s.name.trim() || s.label.trim());
    return known ? { team: scheduleTeam(s, teams), label: "" } : { team: null, label: s.label.trim().slice(0, 60) };
  };
  return {
    scheduleId: list.id,
    name: list.name.slice(0, 80),
    date: list.date,
    games: list.games.map((game) => {
      const isGame = game.kind === "game";
      const home = isGame ? side(game.home) : { team: null, label: "" };
      const away = isGame ? side(game.away) : { team: null, label: "" };
      return {
        gameId: game.id,
        gameNumber: isGame ? gameNumberText(game) || null : null,
        time: scheduleTime(game.time),
        kind: game.kind,
        division: game.division.trim(),
        stage: game.stage.trim(),
        field: isGame ? game.field : "",
        home: home.team,
        homeLabel: home.label,
        away: away.team,
        awayLabel: away.label,
        bestOf: game.bestOf,
        notes: game.notes.trim().slice(0, 200)
      };
    })
  };
}
