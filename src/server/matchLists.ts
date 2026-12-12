import { randomUUID } from "node:crypto";
import {
  gameTitle,
  isPlaceholderLabel,
  matchListSchema,
  sameField,
  sideStatus,
  scheduledGameSchema,
  type GameResult,
  type MatchList,
  type MatchListsState,
  type ReimportSummary,
  type ScheduledGame,
  type ScheduledSide,
  type TeamMappingRequest
} from "../shared/matchList.js";
import { listExplicitTeamMatchNames, normalizeTeamName } from "../shared/teamMatching.js";
import type { TeamRecord } from "../shared/theme.js";
import { gamePlays, sideIs, websiteResultFor, type FinishedMatch, type FinishedTeam, type SiteResult } from "../shared/website.js";
import {
  createTeamRecord,
  getMatchListsState,
  getTeamRecord,
  listTeamRecords,
  rememberTeamLiveMatchName,
  saveMatchListsState,
  saveTeamRecord
} from "./storage.js";

export class MatchListError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400
  ) {
    super(message);
  }
}

const sameLabel = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/**
 * The one team that has this exact name among the names it was given (name, scoreboard name, short name, aliases,
 * remembered names), or null. Names the matcher derives (initials, last word) do not count: a printed "Legion" must
 * not become "Anarki Legion", nor "Loco Legion" anything at all.
 */
export function exactTeamFor(label: string, teams: TeamRecord[], options: { includeInactive?: boolean } = {}): TeamRecord | null {
  const wanted = normalizeTeamName(label);
  if (!wanted) return null;
  const hits = teams.filter(
    (team) => (team.active || options.includeInactive) && listExplicitTeamMatchNames(team).some((name) => normalizeTeamName(name) === wanted)
  );
  return hits.length === 1 ? hits[0] : null;
}

/** Links each printed name that is exactly one active team's name. Anything less certain is left for the operator. */
export function autoLinkGames(games: ScheduledGame[], teams: TeamRecord[]): ScheduledGame[] {
  const cache = new Map<string, string | null>();
  const link = (side: ScheduledSide): ScheduledSide => {
    if (sideStatus(side) !== "unlinked") return side;
    const key = normalizeTeamName(side.label);
    if (!cache.has(key)) cache.set(key, exactTeamFor(side.label, teams)?.id ?? null);
    const teamId = cache.get(key) ?? null;
    return teamId ? { ...side, teamId, name: "" } : side;
  };
  return games.map((game) => (game.kind === "game" ? { ...game, home: link(game.home), away: link(game.away) } : game));
}

function requireList(state: MatchListsState, id: string): MatchList {
  const list = state.lists.find((item) => item.id === id);
  if (!list) throw new MatchListError("Match list not found", 404);
  return list;
}

function replaceList(state: MatchListsState, list: MatchList): MatchListsState {
  return { ...state, lists: state.lists.map((item) => (item.id === list.id ? list : item)) };
}

/** keepIds: the games carry stable ids from a schedule file, so a later version of that file updates them in place. */
export function createMatchList(input: {
  name: string;
  sourceFileName?: string | null;
  games: ScheduledGame[];
  keepIds?: boolean;
  date?: string | null;
}): MatchList {
  const now = new Date().toISOString();
  const list = matchListSchema.parse({
    id: `matches-${randomUUID()}`,
    name: input.name,
    sourceFileName: input.sourceFileName ?? null,
    date: input.date ?? null,
    createdAt: now,
    updatedAt: now,
    // New ids, so a list made twice from one PDF never shares games.
    games: autoLinkGames(
      input.keepIds ? input.games : input.games.map((game) => ({ ...game, id: randomUUID() })),
      listTeamRecords()
    )
  });
  const state = getMatchListsState();
  saveMatchListsState({ ...state, lists: [...state.lists, list] });
  return list;
}

/**
 * The page saves whole lists, from what it last loaded. Results are the scoreboard's: a save keeps the stored result of
 * each game, and a game that got a result since the page loaded is kept even if the page did not know about it.
 * Results change through their own endpoints, and a played game is removed with deleteGame.
 */
export function mergeServerResults(current: ScheduledGame[], incoming: ScheduledGame[]): ScheduledGame[] {
  const stored = new Map(current.map((game) => [game.id, game]));
  const incomingIds = new Set(incoming.map((game) => game.id));
  const games = incoming.map((game) => ({ ...game, result: stored.get(game.id)?.result ?? null }));
  return [...games, ...current.filter((game) => game.result && !incomingIds.has(game.id))];
}

export function updateMatchList(
  id: string,
  input: { name: string; games: ScheduledGame[]; backToBackGroups?: string[]; date?: string | null; draft?: boolean }
): MatchList {
  const state = getMatchListsState();
  const current = requireList(state, id);
  const list = matchListSchema.parse({
    ...current,
    name: input.name,
    games: mergeServerResults(current.games, input.games),
    backToBackGroups: input.backToBackGroups ?? current.backToBackGroups,
    date: input.date === undefined ? current.date : input.date,
    draft: input.draft ?? current.draft,
    updatedAt: new Date().toISOString()
  });
  saveMatchListsState(replaceList(state, list));
  return list;
}

const scheduleFields = (game: ScheduledGame) =>
  JSON.stringify([game.gameId, game.gameLabel, game.time, game.minutes, game.division, game.stage, game.field, game.kind, game.home.label, game.away.label, game.bestOf, game.notes]);

/**
 * A newer version of a schedule file over a list made from it, matched by game id. Played games are protected: one the
 * file drops stays where it was, and one whose teams the file changes keeps its own teams (and result); its other
 * details (time, number, division, stage) still update. Turn groups and team links are kept while the label holds.
 */
export function reimportGames(current: ScheduledGame[], incoming: ScheduledGame[]): { games: ScheduledGame[]; summary: ReimportSummary } {
  const summary: ReimportSummary = { added: [], changed: [], removed: [], keptPlayed: [], teamsKept: [] };
  const stored = new Map(current.map((game) => [game.id, game]));
  const incomingIds = new Set(incoming.map((game) => game.id));
  const relink = (old: ScheduledSide, next: ScheduledSide) => (sameLabel(old.label, next.label) ? old : next);

  const games = incoming.map((next) => {
    const old = stored.get(next.id);
    if (!old) {
      summary.added.push(gameTitle(next, false, true));
      return next;
    }
    const teamsChanged = !sameLabel(old.home.label, next.home.label) || !sameLabel(old.away.label, next.away.label);
    const keepTeams = Boolean(old.result) && teamsChanged;
    if (keepTeams) summary.teamsKept.push(gameTitle(old, false, true));
    const merged: ScheduledGame = {
      ...next,
      home: keepTeams ? old.home : relink(old.home, next.home),
      away: keepTeams ? old.away : relink(old.away, next.away),
      turnGroup: old.turnGroup,
      result: old.result
    };
    if (scheduleFields(merged) !== scheduleFields(old)) summary.changed.push(gameTitle(merged, false, true));
    return merged;
  });

  // Played games the file no longer has stay, after the game they followed.
  current.forEach((old, index) => {
    if (incomingIds.has(old.id)) return;
    if (!old.result) {
      summary.removed.push(gameTitle(old, false, true));
      return;
    }
    summary.keptPlayed.push(gameTitle(old, false, true));
    const before = current.slice(0, index).reverse().find((game) => games.some((item) => item.id === game.id));
    games.splice(before ? games.findIndex((item) => item.id === before.id) + 1 : 0, 0, old);
  });
  return { games, summary };
}

/** Applies a newer version of the list's schedule file, or with dryRun only says what it would change. */
export function reimportMatchList(id: string, input: { games: ScheduledGame[]; sourceFileName?: string | null; dryRun?: boolean }) {
  const state = getMatchListsState();
  const current = requireList(state, id);
  const { games, summary } = reimportGames(current.games, input.games);
  if (input.dryRun) return { list: current, summary };
  const list = matchListSchema.parse({
    ...current,
    sourceFileName: input.sourceFileName ?? current.sourceFileName,
    games: autoLinkGames(games, listTeamRecords()),
    updatedAt: new Date().toISOString()
  });
  saveMatchListsState(replaceList(state, list));
  return { list, summary };
}

export function deleteMatchList(id: string) {
  const state = getMatchListsState();
  requireList(state, id);
  saveMatchListsState({ activeListId: state.activeListId === id ? null : state.activeListId, lists: state.lists.filter((item) => item.id !== id) });
}

export function setActiveMatchList(id: string | null): MatchListsState {
  const state = getMatchListsState();
  if (id) requireList(state, id);
  return saveMatchListsState({ ...state, activeListId: id });
}

/**
 * Applies one decision for a printed team name to every game in the list that prints it. Linking also teaches the
 * team that name (and switches the team back on), so the next day's schedule links by itself.
 */
export function applyTeamMapping(listId: string, request: TeamMappingRequest): { list: MatchList; changedTeamIds: string[] } {
  const state = getMatchListsState();
  const list = requireList(state, listId);
  const label = request.label.trim();
  if (isPlaceholderLabel(label)) throw new MatchListError(`"${label}" is a seeding reference, not a team. Set the game's team directly.`);
  const changedTeamIds: string[] = [];

  let side: Pick<ScheduledSide, "teamId" | "name">;
  if (request.action === "link") {
    let team = getTeamRecord(request.teamId);
    if (!team) throw new MatchListError("Team not found", 404);
    if (!team.active) team = saveTeamRecord({ ...team, active: true });
    try {
      rememberTeamLiveMatchName(team.id, label, { forceReassign: true });
    } catch {
      // The name already belongs to another team's own names: link this list anyway, without remembering it.
    }
    changedTeamIds.push(team.id);
    side = { teamId: team.id, name: "" };
  } else if (request.action === "create") {
    // Already in Teams under this exact name (a second click, or added since): use it rather than make a twin.
    const existing = exactTeamFor(label, listTeamRecords(), { includeInactive: true });
    const team = existing ? (existing.active ? existing : saveTeamRecord({ ...existing, active: true })) : createTeamRecord({ canonicalName: label.slice(0, 80) });
    changedTeamIds.push(team.id);
    side = { teamId: team.id, name: "" };
  } else if (request.action === "text") {
    side = { teamId: null, name: label.slice(0, 40) };
  } else {
    side = { teamId: null, name: "" };
  }

  const apply = (current: ScheduledSide): ScheduledSide => (sameLabel(current.label, label) ? { ...current, ...side } : current);
  const next = matchListSchema.parse({
    ...list,
    updatedAt: new Date().toISOString(),
    games: list.games.map((game) => (game.kind === "game" ? { ...game, home: apply(game.home), away: apply(game.away) } : game))
  });
  saveMatchListsState(replaceList(state, next));
  return { list: next, changedTeamIds };
}

function localTime(iso: string) {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * Writes a finished match onto a list: over its own earlier result (a correction), else onto the game it was matched
 * to on the deck (match.rowId; "" means none), else onto the first unplayed game with the same two teams, else as a
 * new game at the end, home and away by where the teams started, taking the division and stage of the game before it
 * (filled in as you go). A picked game that prints other teams ("Winner G38") takes the match's teams.
 */
export function applyFinishedMatch(list: MatchList, match: FinishedMatch, newId: () => string): { games: ScheduledGame[]; gameId: string } {
  // A scheduled game may print the teams the other way round; its own home and away win.
  const swapped = (game: ScheduledGame) => sideIs(game.home, match.away) && sideIs(game.away, match.home);
  const resultFor = (game: ScheduledGame): GameResult => ({
    matchId: match.matchId,
    home: swapped(game) ? match.away.score : match.home.score,
    away: swapped(game) ? match.home.score : match.away.score,
    endedAt: match.endedAt,
    syncedAs: game.result?.syncedAs ?? null
  });
  const side = (team: FinishedTeam): ScheduledSide => ({ label: team.tabletName.slice(0, 80), teamId: team.teamId, name: "" });
  const own = list.games.find((game) => game.result?.matchId === match.matchId);
  const picked = match.rowId ? list.games.find((game) => game.id === match.rowId && game.kind === "game" && !game.result) : undefined;
  const target = own ?? picked ?? (match.rowId === "" ? undefined : list.games.find((game) => !game.result && gamePlays(game, match.home, match.away)));
  if (target) {
    const teamsFilled = gamePlays(target, match.home, match.away) ? target : { ...target, home: side(match.home), away: side(match.away) };
    // A game another field's machine played becomes that field's game.
    const filled = match.field && target.field && !sameField(target.field, match.field) ? { ...teamsFilled, field: match.field } : teamsFilled;
    return { games: list.games.map((game) => (game.id === target.id ? { ...filled, result: resultFor(filled) } : game)), gameId: target.id };
  }
  const previous = [...list.games].reverse().find((game) => game.kind === "game");
  const game = scheduledGameSchema.parse({
    id: newId(),
    gameId: Math.max(0, ...list.games.map((item) => item.gameId ?? 0)) + 1,
    gameLabel: deckLabel(list, match),
    time: localTime(match.endedAt),
    division: previous?.division ?? "",
    stage: previous?.stage ?? "",
    field: match.field ?? "",
    kind: "game",
    home: side(match.home),
    away: side(match.away)
  });
  return { games: [...list.games, { ...game, result: resultFor(game) }], gameId: game.id };
}

/**
 * "2.1": deck round, then the pair's slot. The round is the partner pair's when it already has a row here, else one past
 * the highest round in the list. "" without deck details (results typed on Matches).
 */
export function deckLabel(list: MatchList, match: FinishedMatch): string {
  if (!match.deck) return "";
  const round = (game: ScheduledGame) => Number(/^(\d+)\.[12]$/.exec(game.gameLabel)?.[1] ?? 0);
  const partner = match.deck.partnerMatchId ? list.games.find((game) => game.result?.matchId === match.deck!.partnerMatchId) : undefined;
  const number = partner && round(partner) ? round(partner) : Math.max(0, ...list.games.map(round)) + 1;
  return `${number}.${match.deck.slot}`;
}

/** Records a finished match on the active list, starting a list for today when none is active. */
export function recordFinishedMatch(match: FinishedMatch): MatchList {
  let state = getMatchListsState();
  let list = state.activeListId ? state.lists.find((item) => item.id === state.activeListId) : undefined;
  if (!list) {
    const day = new Date(match.endedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    const local = new Date(match.endedAt);
    const date = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-${String(local.getDate()).padStart(2, "0")}`;
    list = createMatchList({ name: `Results ${day}`, games: [], date });
    state = setActiveMatchList(list.id);
  }
  const { games } = applyFinishedMatch(list, match, randomUUID);
  const deletedResults = list.deletedResults.filter((item) => item.matchId !== match.matchId);
  const next = matchListSchema.parse({ ...list, games, deletedResults, updatedAt: new Date().toISOString() });
  saveMatchListsState(replaceList(getMatchListsState(), next));
  return next;
}

/** Remembers a removed result so the website deletes it too; recording the same match again cancels that. */
function withDeletion(list: MatchList, removed: ScheduledGame | undefined): MatchList["deletedResults"] {
  const matchId = removed?.result?.matchId;
  if (!matchId) return list.deletedResults;
  return [...list.deletedResults.filter((item) => item.matchId !== matchId), { matchId, deletedAt: new Date().toISOString() }];
}

function changeGame(listId: string, gameId: string, change: (game: ScheduledGame) => ScheduledGame | null): MatchList {
  const state = getMatchListsState();
  const list = requireList(state, listId);
  const current = list.games.find((game) => game.id === gameId);
  if (!current) throw new MatchListError("Game not found", 404);
  const changed = change(current);
  const games = list.games.flatMap((game) => (game.id !== gameId ? [game] : changed ? [changed] : []));
  const removed = changed?.result?.matchId === current.result?.matchId ? undefined : current;
  const next = matchListSchema.parse({ ...list, games, deletedResults: withDeletion(list, removed), updatedAt: new Date().toISOString() });
  saveMatchListsState(replaceList(state, next));
  return next;
}

/** The operator corrects a score, or enters one for a game the scoreboard did not see end. */
export function setGameResult(listId: string, gameId: string, score: { home: number; away: number }): MatchList {
  return changeGame(listId, gameId, (game) => ({
    ...game,
    result: {
      matchId: game.result?.matchId ?? `manual-${randomUUID()}`,
      home: score.home,
      away: score.away,
      endedAt: game.result?.endedAt ?? new Date().toISOString(),
      syncedAs: game.result?.syncedAs ?? null
    }
  }));
}

export function clearGameResult(listId: string, gameId: string): MatchList {
  return changeGame(listId, gameId, (game) => ({ ...game, result: null }));
}

export function deleteGame(listId: string, gameId: string): MatchList {
  return changeGame(listId, gameId, () => null);
}

/** Notes what the website accepted, unless the game changed while it was being sent. */
export function markResultSynced(listId: string, gameId: string, sentAs: string, stillCurrent: (game: ScheduledGame) => boolean) {
  const state = getMatchListsState();
  const list = state.lists.find((item) => item.id === listId);
  const game = list?.games.find((item) => item.id === gameId);
  if (!list || !game?.result || !stillCurrent(game)) return;
  const next = { ...list, games: list.games.map((item) => (item.id === gameId && item.result ? { ...item, result: { ...item.result, syncedAs: sentAs } } : item)) };
  saveMatchListsState(replaceList(state, next));
}

/** The website deleted it: forget the deletion. */
export function markDeletionSynced(listId: string, matchId: string) {
  const state = getMatchListsState();
  const list = state.lists.find((item) => item.id === listId);
  if (!list?.deletedResults.some((item) => item.matchId === matchId)) return;
  saveMatchListsState(replaceList(state, { ...list, deletedResults: list.deletedResults.filter((item) => item.matchId !== matchId) }));
}

/**
 * The list belongs to this malaysiapb.com event. Moved from another event, everything in it counts as never sent, so
 * the new event gets its schedule and results.
 */
export function setListEvent(listId: string, eventId: string) {
  const state = getMatchListsState();
  const list = state.lists.find((item) => item.id === listId);
  if (!list || list.eventId === eventId) return;
  const moved = list.eventId !== null;
  const next = moved
    ? {
        ...list,
        eventId,
        scheduleSentHash: null,
        deletedResults: [],
        games: list.games.map((game) => (game.result ? { ...game, result: { ...game.result, syncedAs: null } } : game))
      }
    : { ...list, eventId };
  saveMatchListsState(replaceList(state, next));
}

/** The website accepted this version of the list's schedule. */
export function markScheduleSynced(listId: string, hash: string) {
  const state = getMatchListsState();
  const list = state.lists.find((item) => item.id === listId);
  if (!list || list.scheduleSentHash === hash) return;
  saveMatchListsState(replaceList(state, { ...list, scheduleSentHash: hash }));
}

/** Everything in the list is sent again, e.g. after results were changed or removed on the website. */
export function forgetSyncedResults(listId: string) {
  const state = getMatchListsState();
  const list = requireList(state, listId);
  saveMatchListsState(
    replaceList(state, {
      ...list,
      scheduleSentHash: null,
      games: list.games.map((game) => (game.result ? { ...game, result: { ...game.result, syncedAs: null } } : game))
    })
  );
}

/**
 * Results read back from malaysiapb.com (other machines' fields and followers) that this list lacks: each lands on its
 * game by gameId, else as a new game. They count as sent, so they are not pushed back. Removed ones stay removed.
 */
export function mergeSiteResults(listId: string, results: SiteResult[], teams: TeamRecord[]): { list: MatchList; added: number } {
  let list = requireList(getMatchListsState(), listId);
  let added = 0;
  const teamId = (name: string) => teams.find((team) => team.canonicalName === name)?.id ?? null;
  for (const result of results) {
    if (list.games.some((game) => game.result?.matchId === result.matchId)) continue;
    if (list.deletedResults.some((item) => item.matchId === result.matchId)) continue;
    const side = (team: SiteResult["left"]): FinishedTeam => ({ tabletName: team.tabletName || team.name, teamId: teamId(team.name), score: team.score });
    const onList = result.gameId && list.games.some((game) => game.id === result.gameId && game.kind === "game" && !game.result);
    const { games, gameId } = applyFinishedMatch(
      list,
      { matchId: result.matchId, home: side(result.left), away: side(result.right), endedAt: result.endedAt, rowId: onList ? result.gameId! : "", field: result.field ?? null },
      randomUUID
    );
    const synced = games.map((game) => {
      if (game.id !== gameId || !game.result) return game;
      return { ...game, result: { ...game.result, syncedAs: JSON.stringify(websiteResultFor(game, teams)) } };
    });
    list = { ...list, games: synced };
    added += 1;
  }
  if (added) {
    list = matchListSchema.parse({ ...list, updatedAt: new Date().toISOString() });
    saveMatchListsState(replaceList(getMatchListsState(), list));
  }
  return { list, added };
}
