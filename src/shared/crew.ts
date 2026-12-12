import { z } from "zod";
import { matchListSchema, type MatchList, type MatchListsState } from "./matchList.js";
import { assetSchema, settingsSchema, teamRecordSchema, type AppSettings, type TeamRecord } from "./theme.js";

/**
 * Crew sync: one master scoreboard pushes its setup to malaysiapb.com, follower scoreboards pull it. The site keeps the
 * snapshot document and the asset files (by SHA-256) of each crew; node keys (mpbn_…) say which crew and role.
 */

/** Settings that belong to one machine and never travel in a snapshot. */
export const LOCAL_SETTING_KEYS = [
  "upstreamBaseUrl",
  "pollEnabled",
  "pollIntervalMs",
  "liveTransport",
  "liveSource",
  "reduceMotion",
  "updateCheckEnabled",
  "updateCheckIntervalHours",
  "updateAutoDownload"
] as const satisfies ReadonlyArray<keyof AppSettings>;

export const CREW_SNAPSHOT_FORMAT = "pbresults-scoreboard.crew-snapshot";

export const crewSnapshotFileSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().min(0),
  contentType: z.string().max(100)
});

export const crewSnapshotDocumentSchema = z.object({
  format: z.literal(CREW_SNAPSHOT_FORMAT),
  version: z.literal(1),
  appVersion: z.string(),
  /** The master's settings without its machine's own (LOCAL_SETTING_KEYS). */
  settings: settingsSchema.partial(),
  themes: z.array(z.unknown()),
  teams: z.array(teamRecordSchema),
  /** Asset records with the file each one points to. */
  assets: z.array(z.object({ asset: assetSchema, fileName: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
  matchLists: z.array(matchListSchema)
});

export type CrewSnapshotDocument = z.infer<typeof crewSnapshotDocumentSchema>;
export type CrewSnapshotFile = z.infer<typeof crewSnapshotFileSchema>;

export const crewStatusSchema = z.object({
  /** A node key is saved on this machine. */
  configured: z.boolean(),
  keyHint: z.string().nullable(),
  crewName: z.string().nullable(),
  role: z.enum(["master", "follower"]).nullable(),
  /** The site's latest version, as last seen. */
  latest: z.object({ version: z.number(), pushedAt: z.string(), rollbackOf: z.number().nullable() }).nullable(),
  /** The version this machine pushed (master) or applied (follower) last. */
  localVersion: z.number().nullable(),
  localAt: z.string().nullable(),
  /** Follower: setup is read-only unless unlocked (until the next pull). */
  locked: z.boolean(),
  busy: z.string().nullable(),
  /** Pull: bytes downloaded so far and in total, while downloading. */
  progress: z.object({ done: z.number(), total: z.number() }).nullable(),
  /** A downloaded snapshot waiting to be applied, with what it changes. */
  pending: z
    .object({
      version: z.number(),
      changes: z.array(z.string()),
      kept: z.array(z.string())
    })
    .nullable(),
  lastError: z.string().nullable()
});

export type CrewStatus = z.infer<typeof crewStatusSchema>;

/** The snapshot's settings over this machine's own. */
export function mergeCrewSettings(local: AppSettings, incoming: Partial<AppSettings>): AppSettings {
  const own = Object.fromEntries(LOCAL_SETTING_KEYS.map((key) => [key, local[key]]));
  return settingsSchema.parse({ ...local, ...incoming, ...own });
}

/** The master's teams, plus the tablet names this machine linked to them (so the operator never links one twice). */
export function mergeCrewTeams(incoming: TeamRecord[], local: TeamRecord[]): TeamRecord[] {
  const learned = new Map(local.map((team) => [team.id, team.liveMatchNames]));
  return incoming.map((team) => {
    const extra = (learned.get(team.id) ?? []).filter((name) => !team.liveMatchNames.includes(name));
    return extra.length ? { ...team, liveMatchNames: [...team.liveMatchNames, ...extra] } : team;
  });
}

/**
 * The master's match lists, without losing anything this machine played: a result the master's copy lacks (by match
 * id) stays, on the same game when the master still has it unplayed, else as an extra game; a list only this machine
 * has stays when it holds results (marked onlyHere). The active list stays this machine's choice.
 */
export function mergeCrewMatchLists(local: MatchListsState, incoming: MatchList[]): { state: MatchListsState; kept: string[] } {
  const kept: string[] = [];
  const incomingIds = new Set(incoming.map((list) => list.id));
  const lists = incoming.map((list) => {
    const mine = local.lists.find((item) => item.id === list.id);
    if (!mine) return { ...list, onlyHere: false };
    const known = new Set(list.games.flatMap((game) => (game.result ? [game.result.matchId] : [])));
    let games = list.games;
    for (const game of mine.games) {
      if (!game.result || known.has(game.result.matchId)) continue;
      const same = games.find((item) => item.id === game.id);
      games = same && !same.result ? games.map((item) => (item.id === game.id ? { ...item, result: game.result } : item)) : [...games, game];
      kept.push(`a result on “${list.name}”`);
    }
    const tombstones = [...list.deletedResults, ...mine.deletedResults.filter((item) => !list.deletedResults.some((other) => other.matchId === item.matchId))];
    return { ...list, games, deletedResults: tombstones, onlyHere: false };
  });
  for (const mine of local.lists) {
    if (incomingIds.has(mine.id) || !mine.games.some((game) => game.result)) continue;
    lists.push({ ...mine, onlyHere: true });
    kept.push(`the list “${mine.name}”, only on this machine`);
  }
  const activeListId = lists.some((list) => list.id === local.activeListId) ? local.activeListId : null;
  return { state: { activeListId, lists }, kept };
}
