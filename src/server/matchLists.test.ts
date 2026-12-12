import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ScheduledGame } from "../shared/matchList";

let tempRoot = "";
let storage: typeof import("./storage");
let matchLists: typeof import("./matchLists");

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pbresults-matchlists-"));
  process.env.APP_ROOT_DIR = tempRoot;
  process.env.APP_DATA_DIR = path.join(tempRoot, "data");
  process.env.APP_UPLOADS_DIR = path.join(tempRoot, "data", "uploads");
  fs.mkdirSync(path.join(tempRoot, "data"), { recursive: true });
  vi.resetModules();
  storage = await import("./storage");
  matchLists = await import("./matchLists");
});

afterAll(() => {
  delete process.env.APP_ROOT_DIR;
  delete process.env.APP_DATA_DIR;
  delete process.env.APP_UPLOADS_DIR;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function game(gameId: number, home: string, away: string): ScheduledGame {
  return {
    id: `g${gameId}`,
    gameId,
    time: "",
    minutes: 5,
    division: "",
    stage: "",
    kind: "game",
    home: { label: home, teamId: null, name: "" },
    away: { label: away, teamId: null, name: "" },
    bestOf: 1,
    notes: ""
  };
}

describe("match lists", () => {
  it("links only exact matches on create, and maps a printed name across the list", () => {
    const anarki = storage.createTeamRecord({ canonicalName: "ANARKI LEGION" });
    const spunky = storage.saveTeamRecord({ ...storage.createTeamRecord({ canonicalName: "SPUNKY" }), active: false });

    const list = matchLists.createMatchList({
      name: "Day 1",
      games: [game(1, "Anarki Legion", "Loco Legion"), game(2, "Spunky", "Rank 1"), game(3, "Loco Legion", "3Q")]
    });
    const [g1, g2, g3] = list.games;
    expect(g1.home.teamId).toBe(anarki.id);
    // Close is not enough: "Loco Legion" must not become Anarki Legion.
    expect(g1.away.teamId).toBeNull();
    // Inactive teams are left for the operator to confirm.
    expect(g2.home.teamId).toBeNull();

    // Linking an inactive team switches it back on and remembers the printed name.
    const linked = matchLists.applyTeamMapping(list.id, { action: "link", label: "Spunky", teamId: spunky.id });
    expect(linked.list.games[1].home.teamId).toBe(spunky.id);
    expect(storage.getTeamRecord(spunky.id)).toMatchObject({ active: true });

    // Creating a team maps every game that prints the name.
    const created = matchLists.applyTeamMapping(list.id, { action: "create", label: "Loco Legion" });
    const loco = created.changedTeamIds[0];
    expect(storage.getTeamRecord(loco)?.canonicalName).toBe("Loco Legion");
    expect([created.list.games[0].away.teamId, created.list.games[2].home.teamId]).toEqual([loco, loco]);

    const text = matchLists.applyTeamMapping(list.id, { action: "text", label: "3Q" });
    expect(text.list.games[2].away).toEqual({ label: "3Q", teamId: null, name: "3Q" });
    expect(g3.id).toBe(text.list.games[2].id);

    expect(() => matchLists.applyTeamMapping(list.id, { action: "text", label: "Rank 1" })).toThrow(matchLists.MatchListError);
  });

  it("never links on a name the matcher only derives, like a last word", () => {
    storage.createTeamRecord({ canonicalName: "CHAOS BANDITS" });
    const list = matchLists.createMatchList({ name: "Derived", games: [game(1, "Bandits", "Legion")] });
    expect(list.games[0].home.teamId).toBeNull();
    expect(list.games[0].away.teamId).toBeNull();
    matchLists.deleteMatchList(list.id);
  });

  it("adding a name that is already in Teams reuses that team", () => {
    const list = matchLists.createMatchList({ name: "Twins", games: [game(1, "Mischief", "Spartan")] });
    const first = matchLists.applyTeamMapping(list.id, { action: "create", label: "Mischief" });
    const again = matchLists.applyTeamMapping(list.id, { action: "create", label: "Mischief" });
    expect(again.changedTeamIds).toEqual(first.changedTeamIds);
    expect(storage.listTeamRecords().filter((team) => team.canonicalName === "Mischief")).toHaveLength(1);
    matchLists.deleteMatchList(list.id);
  });

  it("a list made from a PDF the second time links the names learned the first time", () => {
    const list = matchLists.createMatchList({ name: "Day 2", games: [game(1, "Spunky", "Loco Legion")] });
    expect(list.games[0].home.teamId).not.toBeNull();
    expect(list.games[0].away.teamId).not.toBeNull();
  });

  it("keeps lists and the active list in the operations data, and forgets the active one when deleted", () => {
    const [first] = storage.getMatchListsState().lists;
    matchLists.setActiveMatchList(first.id);
    expect(storage.getOperationsState().matchLists.activeListId).toBe(first.id);
    matchLists.deleteMatchList(first.id);
    expect(storage.getMatchListsState().activeListId).toBeNull();
    expect(storage.getMatchListsState().lists.map((list) => list.name)).toEqual(["Day 2"]);
  });
});

describe("results on match lists", () => {
  const finished = (matchId: string, home: [string, number], away: [string, number]) => ({
    matchId,
    home: { tabletName: home[0], teamId: null, score: home[1] },
    away: { tabletName: away[0], teamId: null, score: away[1] },
    endedAt: "2026-12-12T03:15:00.000Z"
  });

  it("fills a scheduled game the right way round, appends unknown pairs with the tags above, and corrects by match id", () => {
    const list = matchLists.createMatchList({
      name: "Day 1",
      games: [{ ...game(1, "ALPHA", "BRAVO"), division: "Pro", stage: "Group A" } as ScheduledGame]
    });
    let n = 0;
    const newId = () => `new-${++n}`;

    // The scheduled game, which this match played with BRAVO as home.
    let step = matchLists.applyFinishedMatch(list, finished("m1", ["BRAVO", 1], ["ALPHA", 3]), newId);
    expect(step.games[0].result).toMatchObject({ matchId: "m1", home: 3, away: 1 });

    // Not on the schedule: appended, taking the division and stage of the game before it.
    step = matchLists.applyFinishedMatch({ ...list, games: step.games }, finished("m2", ["CHARLIE", 2], ["DELTA", 2]), newId);
    expect(step.games).toHaveLength(2);
    expect(step.games[1]).toMatchObject({ gameId: 2, division: "Pro", stage: "Group A", home: { label: "CHARLIE" }, result: { home: 2, away: 2 } });

    // The same match ends again with a corrected score: same row.
    step = matchLists.applyFinishedMatch({ ...list, games: step.games }, finished("m2", ["CHARLIE", 3], ["DELTA", 2]), newId);
    expect(step.games).toHaveLength(2);
    expect(step.games[1].result).toMatchObject({ home: 3, away: 2 });
  });

  it("numbers appended games by deck round and pair: the partner's round, else the next one", () => {
    let games = matchLists.createMatchList({ name: "Deck", games: [] }).games;
    const list = () => matchLists.createMatchList({ name: "Deck", games: [] });
    const play = (matchId: string, slot: 1 | 2, partnerMatchId: string | null, teams: [string, string]) => {
      games = matchLists.applyFinishedMatch({ ...list(), games }, { ...finished(matchId, [teams[0], 1], [teams[1], 0]), deck: { slot, partnerMatchId } }, () => matchId).games;
    };
    play("a", 1, "b", ["A", "B"]);
    play("b", 2, "a", ["C", "D"]);
    play("c", 2, "d", ["G", "H"]); // the second pair of the next deck can finish first
    play("d", 1, "c", ["E", "F"]);
    play("e", 1, null, ["I", "J"]);
    expect(games.map((item) => item.gameLabel)).toEqual(["1.1", "1.2", "2.2", "2.1", "3.1"]);
  });

  it("re-imports a schedule file by game id, protecting played games", () => {
    const row = (id: string, gameId: number, home: string, away: string, extra: Partial<ScheduledGame> = {}) =>
      ({ ...game(gameId, home, away), id, ...extra }) as ScheduledGame;
    const result = { matchId: "m", home: 2, away: 1, endedAt: "t", syncedAs: null };
    const current = [
      row("a", 1, "ALPHA", "BRAVO", { result, home: { label: "ALPHA", teamId: "team-a", name: "" } }),
      row("b", 2, "CHARLIE", "DELTA", { turnGroup: "G1" }),
      row("c", 3, "ECHO", "FOXTROT", { result }),
      row("d", 4, "GOLF", "HOTEL")
    ];
    const incoming = [
      row("a", 1, "ALPHA", "BRAVO", { time: "09:30" }), // played: details update, link and result stay
      row("b", 2, "CHARLIE", "INDIA"), // unplayed: teams change
      row("e", 5, "JULIET", "KILO") // new; c (played) and d (not) are dropped by the file
    ];
    const { games, summary } = matchLists.reimportGames(current, incoming);
    expect(games.map((item) => item.id)).toEqual(["a", "b", "c", "e"]);
    expect(games[0]).toMatchObject({ time: "09:30", result, home: { teamId: "team-a" } });
    expect(games[1]).toMatchObject({ turnGroup: "G1", away: { label: "INDIA" } });
    expect(summary).toEqual({ added: ["Game 5"], changed: ["Game 1", "Game 2"], removed: ["Game 4"], keptPlayed: ["Game 3"], teamsKept: [] });

    // Changing a played game's teams keeps its own.
    const again = matchLists.reimportGames(games, [row("a", 1, "ZULU", "BRAVO"), ...games.slice(1)]);
    expect(again.games[0].home.label).toBe("ALPHA");
    expect(again.summary.teamsKept).toEqual(["Game 1"]);
  });

  it("writes a result onto the game picked on the deck, filling in placeholder teams, or onto a new game", () => {
    const list = matchLists.createMatchList({ name: "Picked", games: [game(1, "ALPHA", "BRAVO"), game(2, "Winner G1", "Winner G9")] });
    const [first, second] = list.games;
    let step = matchLists.applyFinishedMatch(list, { ...finished("m1", ["ALPHA", 2], ["BRAVO", 1]), rowId: second.id }, () => "new");
    expect(step.gameId).toBe(second.id);
    expect(step.games[1]).toMatchObject({ home: { label: "ALPHA" }, away: { label: "BRAVO" }, result: { home: 2, away: 1 } });
    expect(step.games[0].result).toBeNull();

    // "" means not on the schedule: a new game, even though game 1 plays these teams.
    step = matchLists.applyFinishedMatch({ ...list, games: step.games }, { ...finished("m2", ["ALPHA", 0], ["BRAVO", 0]), rowId: "" }, () => "new");
    expect(step.gameId).toBe("new");
    expect(step.games.find((item) => item.id === first.id)?.result).toBeNull();
  });

  it("keeps results through a whole-list save made from an older copy", () => {
    const list = matchLists.createMatchList({ name: "Day 2", games: [game(1, "ALPHA", "BRAVO")] });
    const stale = list.games;
    matchLists.setGameResult(list.id, list.games[0].id, { home: 3, away: 1 });
    const recorded = matchLists.applyFinishedMatch(storage.getMatchListsState().lists.find((item) => item.id === list.id)!, finished("m9", ["X", 1], ["Y", 0]), () => "added");
    storage.saveMatchListsState({
      ...storage.getMatchListsState(),
      lists: storage.getMatchListsState().lists.map((item) => (item.id === list.id ? { ...item, games: recorded.games } : item))
    });

    const saved = matchLists.updateMatchList(list.id, { name: "Day 2", games: stale.map((item) => ({ ...item, stage: "Final" })) });
    expect(saved.games.map((item) => [item.stage, item.result?.home ?? null])).toEqual([
      ["Final", 3],
      ["", 1]
    ]);
  });

  it("starts a list for the day when none is active", () => {
    matchLists.setActiveMatchList(null);
    const list = matchLists.recordFinishedMatch(finished("m10", ["ALPHA", 1], ["BRAVO", 0]));
    expect(list.name).toMatch(/^Results /);
    expect(storage.getMatchListsState().activeListId).toBe(list.id);
    expect(list.games[0].result).toMatchObject({ home: 1, away: 0 });
  });
});

describe("removed results", () => {
  it("are remembered for the website until it deletes them, and recording the match again cancels that", () => {
    const list = matchLists.createMatchList({ name: "Day 3", games: [game(1, "ALPHA", "BRAVO"), game(2, "CHARLIE", "DELTA")] });
    let current = matchLists.setGameResult(list.id, list.games[0].id, { home: 1, away: 0 });
    const first = current.games[0].result!.matchId;
    current = matchLists.setGameResult(list.id, list.games[1].id, { home: 2, away: 2 });
    const second = current.games[1].result!.matchId;

    current = matchLists.setGameResult(list.id, list.games[0].id, { home: 2, away: 0 });
    expect(current.deletedResults).toEqual([]);
    current = matchLists.clearGameResult(list.id, list.games[0].id);
    current = matchLists.deleteGame(list.id, list.games[1].id);
    expect(current.deletedResults.map((item) => item.matchId)).toEqual([first, second]);

    matchLists.markDeletionSynced(list.id, first);
    expect(storage.getMatchListsState().lists.find((item) => item.id === list.id)!.deletedResults.map((item) => item.matchId)).toEqual([second]);
  });

  it("records a game under the field that played it, and resets what was sent when a list moves to another event", () => {
    const finished = (matchId: string, home: [string, number], away: [string, number]) => ({
      matchId,
      home: { tabletName: home[0], teamId: null, score: home[1] },
      away: { tabletName: away[0], teamId: null, score: away[1] },
      endedAt: "2026-12-12T03:15:00.000Z"
    });
    const list = matchLists.createMatchList({
      name: "Fields",
      games: [{ ...game(1, "ALPHA", "BRAVO"), field: "Field A" } as ScheduledGame]
    });
    const played = { ...finished("m1", ["ALPHA", 3], ["BRAVO", 1]), field: "Field B", rowId: list.games[0].id };
    let step = matchLists.applyFinishedMatch(list, played, () => "x");
    expect(step.games[0]).toMatchObject({ field: "Field B", result: { matchId: "m1" } });
    step = matchLists.applyFinishedMatch({ ...list, games: step.games }, { ...finished("m2", ["CHARLIE", 1], ["DELTA", 0]), field: "Field B" }, () => "x");
    expect(step.games[1].field).toBe("Field B");

    const saved = storage.getMatchListsState().lists.find((item) => item.id === list.id)!;
    storage.saveMatchListsState({
      ...storage.getMatchListsState(),
      lists: storage.getMatchListsState().lists.map((item) =>
        item.id === list.id ? { ...saved, games: step.games.map((g) => (g.result ? { ...g, result: { ...g.result, syncedAs: "sent" } } : g)), scheduleSentHash: "h" } : item
      )
    });
    matchLists.setListEvent(list.id, "event-1");
    let stored = storage.getMatchListsState().lists.find((item) => item.id === list.id)!;
    expect(stored).toMatchObject({ eventId: "event-1", scheduleSentHash: "h" });
    matchLists.setListEvent(list.id, "event-2");
    stored = storage.getMatchListsState().lists.find((item) => item.id === list.id)!;
    expect(stored).toMatchObject({ eventId: "event-2", scheduleSentHash: null });
    expect(stored.games.every((g) => !g.result || g.result.syncedAs === null)).toBe(true);
  });
});
