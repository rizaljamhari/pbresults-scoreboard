import { describe, expect, it } from "vitest";
import { isoDateFrom } from "./matchList";
import { parseScheduleFile, scheduleFileGames } from "./scheduleFile";

const file = (games: unknown[]) => ({ format: "pbresults-scoreboard.schedule", version: 1, name: "Day 1", games });

describe("schedule JSON", () => {
  it("keeps ids, takes whole numbers as the game number and others as its label", () => {
    const games = scheduleFileGames(
      parseScheduleFile(
        file([
          { id: "g1", number: 12, home: "ALPHA", away: "BRAVO", time: "09:00" },
          { id: "lunch", kind: "break", notes: "Lunch", minutes: 30 },
          { id: "g2", number: "1.2", home: "CHARLIE", away: "DELTA", bestOf: 3, field: "Field B" }
        ])
      )
    );
    expect(games.map((game) => [game.id, game.gameId, game.gameLabel, game.kind])).toEqual([
      ["g1", 12, "", "game"],
      ["lunch", null, "", "break"],
      ["g2", 2, "1.2", "game"]
    ]);
    expect(games[2]).toMatchObject({ bestOf: 3, field: "Field B", home: { label: "CHARLIE", teamId: null } });
    expect(games[0].field).toBe("");
  });

  it("says what is wrong and where", () => {
    expect(() => parseScheduleFile({ format: "other", version: 1, games: [] })).toThrow(/Not a valid schedule file/);
    expect(() => parseScheduleFile(file([{ id: "g1", home: "A", away: "B" }, { id: "g1", home: "C", away: "D" }]))).toThrow(/used twice/);
    expect(() => parseScheduleFile(file([{ id: "g1", home: "A" }]))).toThrow(/home and an away team/);
    expect(() => parseScheduleFile(file([{ id: "bad id", home: "A", away: "B" }]))).toThrow(/games\.0\.id/);
  });

  it("reads a list's day from an ISO date or a schedule's date line", () => {
    expect(isoDateFrom("2026-12-12")).toBe("2026-12-12");
    expect(isoDateFrom("Saturday, 5 December 2026")).toBe("2026-12-05");
    expect(isoDateFrom("")).toBeNull();
    expect(isoDateFrom("Day 1")).toBeNull();
  });
});
