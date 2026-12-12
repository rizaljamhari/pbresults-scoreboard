import { describe, expect, it } from "vitest";
import { mergeCrewMatchLists, mergeCrewSettings, mergeCrewTeams } from "./crew";
import { matchListSchema, scheduledGameSchema, type MatchList } from "./matchList";
import { defaultSettings, teamRecordSchema } from "./theme";

const at = "2026-12-12T10:00:00.000Z";

function row(id: string, home: string, away: string, matchId?: string) {
  return scheduledGameSchema.parse({
    id,
    gameId: 1,
    kind: "game",
    home: { label: home, teamId: null, name: "" },
    away: { label: away, teamId: null, name: "" },
    result: matchId ? { matchId, home: 3, away: 1, endedAt: at } : null
  });
}

function list(id: string, games: ReturnType<typeof row>[], extra: Partial<MatchList> = {}): MatchList {
  return matchListSchema.parse({ id, name: `List ${id}`, createdAt: at, updatedAt: at, games, ...extra });
}

describe("mergeCrewMatchLists", () => {
  it("takes the master's lists but keeps results and lists only this machine has", () => {
    const local = {
      activeListId: "day1",
      lists: [
        list("day1", [row("g1", "ALPHA", "BRAVO", "m-local"), row("g2", "CHARLIE", "DELTA", "m-both")], {
          deletedResults: [{ matchId: "m-gone", deletedAt: at }]
        }),
        list("here", [row("h1", "X", "Y", "m-here")]),
        list("empty", [row("e1", "X", "Y")])
      ]
    };
    const incoming = [list("day1", [row("g1", "ALPHA", "BRAVO"), row("g2", "CHARLIE", "DELTA", "m-both"), row("g3", "ECHO", "FOX")])];

    const { state, kept } = mergeCrewMatchLists(local, incoming);

    expect(state.activeListId).toBe("day1");
    expect(state.lists.map((item) => [item.id, item.onlyHere])).toEqual([
      ["day1", false],
      ["here", true]
    ]);
    const day1 = state.lists[0];
    expect(day1.games.map((game) => [game.id, game.result?.matchId ?? null])).toEqual([
      ["g1", "m-local"],
      ["g2", "m-both"],
      ["g3", null]
    ]);
    expect(day1.deletedResults.map((item) => item.matchId)).toEqual(["m-gone"]);
    expect(kept).toHaveLength(2);
  });

  it("adds a local result as its own game when the master played that game differently", () => {
    const local = { activeListId: null, lists: [list("day1", [row("g1", "ALPHA", "BRAVO", "m-local")])] };
    const incoming = [list("day1", [row("g1", "ALPHA", "BRAVO", "m-master")])];
    const games = mergeCrewMatchLists(local, incoming).state.lists[0].games;
    expect(games.map((game) => game.result?.matchId)).toEqual(["m-master", "m-local"]);
  });

  it("drops an active list the master no longer has", () => {
    const local = { activeListId: "old", lists: [list("old", [])] };
    expect(mergeCrewMatchLists(local, [list("day1", [])]).state.activeListId).toBeNull();
  });
});

describe("mergeCrewTeams", () => {
  it("keeps the tablet names this machine linked", () => {
    const team = (names: string[]) => teamRecordSchema.parse({ id: "t1", canonicalName: "Alpha", liveMatchNames: names, createdAt: at, updatedAt: at });
    expect(mergeCrewTeams([team(["ALPHA"])], [team(["ALPHA", "ALPHA PB"])])[0].liveMatchNames).toEqual(["ALPHA", "ALPHA PB"]);
  });
});

describe("mergeCrewSettings", () => {
  it("keeps this machine's own settings", () => {
    const local = { ...defaultSettings, upstreamBaseUrl: "http://10.0.0.5", pollIntervalMs: 1000 };
    const merged = mergeCrewSettings(local, { upstreamBaseUrl: "http://master", pollIntervalMs: 500, publishedThemeId: "theme-x" });
    expect(merged.upstreamBaseUrl).toBe("http://10.0.0.5");
    expect(merged.pollIntervalMs).toBe(1000);
    expect(merged.publishedThemeId).toBe("theme-x");
  });
});
