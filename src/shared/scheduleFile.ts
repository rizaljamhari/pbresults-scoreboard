import { z } from "zod";
import type { ScheduledGame } from "./matchList.js";

/**
 * The JSON schedule format, version 1. Stable: other tools write it, so fields are only ever added, never renamed or
 * re-typed; a breaking change gets version 2. Documented in docs/api-reference.md ("Schedule JSON").
 */
export const SCHEDULE_FILE_FORMAT = "pbresults-scoreboard.schedule";

const text = (max: number) => z.string().trim().max(max).default("");

const scheduleFileGameSchema = z.object({
  /** Stable id: the same game keeps it in every later version of the file, so re-importing updates it in place. */
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._:-]+$/, "Use letters, digits, dot, dash, underscore or colon"),
  kind: z.enum(["game", "break"]).default("game"),
  /** As people write it: "12" or "1.2". Breaks have none. */
  number: z
    .union([z.string().trim().max(12), z.number().int().min(0).max(999999)])
    .nullable()
    .default(null)
    .transform((value) => (value === null ? "" : String(value))),
  time: text(10),
  minutes: z.number().int().min(0).max(600).nullable().default(null),
  division: text(60),
  stage: text(80),
  /** The field it is played on ("Field B"), as the site event names its fields. Optional: one field leaves it out. */
  field: text(40),
  home: text(80),
  away: text(80),
  bestOf: z.union([z.literal(1), z.literal(3), z.literal(5)]).default(1),
  notes: text(200)
});

export const scheduleFileSchema = z
  .object({
    format: z.literal(SCHEDULE_FILE_FORMAT),
    version: z.literal(1),
    /** The list's name, e.g. "MPL Leg 1 · Day 1". */
    name: text(80),
    /** The day, "YYYY-MM-DD". Optional. */
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Write the date as YYYY-MM-DD")
      .nullable()
      .default(null),
    games: z.array(scheduleFileGameSchema).min(1).max(500)
  })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.games.forEach((game, index) => {
      if (seen.has(game.id)) ctx.addIssue({ code: "custom", path: ["games", index, "id"], message: `Game id "${game.id}" is used twice` });
      seen.add(game.id);
      if (game.kind === "game" && (!game.home || !game.away)) {
        ctx.addIssue({ code: "custom", path: ["games", index], message: `Game "${game.id}" needs a home and an away team (a placeholder like "Winner G12" is fine)` });
      }
    });
  });

export type ScheduleFile = z.infer<typeof scheduleFileSchema>;

/** Reads a schedule file; the error names the first problem with its place in the file. */
export function parseScheduleFile(input: unknown): ScheduleFile {
  const parsed = scheduleFileSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue.path.length ? ` (at ${issue.path.join(".")})` : "";
  throw new Error(`Not a valid schedule file: ${issue.message}${where}.`);
}

/**
 * The file's games as list games, keeping their ids. A whole-number game number is the schedule number; any other
 * ("1.2") becomes the label, with the game's place in the file as its number so the order still holds.
 */
export function scheduleFileGames(file: ScheduleFile): ScheduledGame[] {
  let position = 0;
  return file.games.map((game) => {
    const isGame = game.kind === "game";
    if (isGame) position += 1;
    const whole = /^\d+$/.test(game.number);
    const side = (label: string) => ({ label, teamId: null, name: "" });
    return {
      id: game.id,
      gameId: isGame ? (whole ? Number(game.number) : position) : null,
      gameLabel: isGame && !whole ? game.number : "",
      time: game.time,
      minutes: game.minutes,
      division: game.division,
      stage: game.stage,
      field: isGame ? game.field : "",
      kind: game.kind,
      home: side(isGame ? game.home : ""),
      away: side(isGame ? game.away : ""),
      bestOf: game.bestOf,
      notes: game.notes,
      turnGroup: null,
      result: null
    };
  });
}
