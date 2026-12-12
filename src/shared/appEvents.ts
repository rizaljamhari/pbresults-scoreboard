import { z } from "zod";
import { normalizedLiveStateSchema, operatorTextStateSchema } from "./theme.js";
import { overlayStateSchema } from "./overlayHealth.js";
import { rehearsalStatusSchema } from "./rehearsal.js";
import { scoreboardStateSchema } from "./scoreboard.js";
import { manualMatchViewSchema } from "./manualMatch.js";

export const appResourceDomains = ["settings", "themes", "assets", "teams", "backups", "remoteAccess", "matchLists", "website", "crew"] as const;
export type AppResourceDomain = (typeof appResourceDomains)[number];

export const appChangedEventTypes = [
  "settings.changed",
  "themes.changed",
  "theme.published",
  "assets.changed",
  "teams.changed",
  "backups.changed",
  "remote-access.changed",
  "match-lists.changed",
  "website.changed",
  "crew.changed"
] as const;
export type AppChangedEventType = (typeof appChangedEventTypes)[number];

export const appRealtimeEventTypes = ["live.state", "operator-text.state", "overlay.state", "rehearsal.state", "overlay.cue", "pitside.cue", "scoreboard.state", "manual.state"] as const;
export type AppRealtimeEventType = (typeof appRealtimeEventTypes)[number];

export const appEventTypeToDomain: Record<AppChangedEventType, AppResourceDomain> = {
  "settings.changed": "settings",
  "themes.changed": "themes",
  "theme.published": "settings",
  "assets.changed": "assets",
  "teams.changed": "teams",
  "backups.changed": "backups",
  "remote-access.changed": "remoteAccess",
  "match-lists.changed": "matchLists",
  "website.changed": "website",
  "crew.changed": "crew"
};

/** An Operations command to every pit TV: play a test moment, clear the current one, or show the edge guides. */
export const pitsideCueSchema = z.discriminatedUnion("cue", [
  z.object({ cue: z.literal("test"), moment: z.enum(["base", "towel", "winner", "timeout"]), side: z.enum(["left", "right"]).default("left") }),
  z.object({ cue: z.literal("clear") }),
  z.object({ cue: z.literal("guides"), show: z.boolean() })
]);
export type PitsideCue = z.infer<typeof pitsideCueSchema>;

export const appResourceRevisionsSchema = z.object({
  settings: z.number().int().nonnegative(),
  themes: z.number().int().nonnegative(),
  assets: z.number().int().nonnegative(),
  teams: z.number().int().nonnegative(),
  backups: z.number().int().nonnegative().default(0),
  remoteAccess: z.number().int().nonnegative().default(0),
  matchLists: z.number().int().nonnegative().default(0),
  website: z.number().int().nonnegative().default(0),
  crew: z.number().int().nonnegative().default(0)
});

const appEventCommonSchema = z.object({
  protocol: z.literal(1),
  instanceId: z.string().min(1),
  sequence: z.number().int().nonnegative(),
  occurredAt: z.string().datetime()
});

export const appEventSnapshotSchema = appEventCommonSchema.extend({
  type: z.literal("system.snapshot"),
  revisions: appResourceRevisionsSchema,
  runtime: z.object({
    appVersion: z.string().min(1),
    releaseTag: z.string().nullable()
  }),
  liveState: normalizedLiveStateSchema.optional(),
  operatorTextState: operatorTextStateSchema.optional(),
  overlayState: overlayStateSchema.optional(),
  rehearsal: rehearsalStatusSchema.optional(),
  scoreboardState: scoreboardStateSchema.optional(),
  manualMatch: manualMatchViewSchema.optional()
});

const changedEventFields = {
  revision: z.number().int().positive(),
  resourceIds: z.array(z.string().min(1)).max(100).optional()
};

export const appChangedEventSchema = z.discriminatedUnion("type", [
  appEventCommonSchema.extend({ type: z.literal("settings.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("themes.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("theme.published"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("assets.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("teams.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("backups.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("remote-access.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("match-lists.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("website.changed"), ...changedEventFields }),
  appEventCommonSchema.extend({ type: z.literal("crew.changed"), ...changedEventFields })
]);

export const appRealtimeEventSchema = z.discriminatedUnion("type", [
  appEventCommonSchema.extend({
    type: z.literal("live.state"),
    state: normalizedLiveStateSchema
  }),
  appEventCommonSchema.extend({
    type: z.literal("operator-text.state"),
    state: operatorTextStateSchema
  }),
  appEventCommonSchema.extend({
    type: z.literal("overlay.state"),
    state: overlayStateSchema
  }),
  appEventCommonSchema.extend({
    type: z.literal("rehearsal.state"),
    state: rehearsalStatusSchema
  }),
  /** A one-off instruction to every overlay, e.g. play the entrance again. Not replayed on reconnect. */
  appEventCommonSchema.extend({
    type: z.literal("overlay.cue"),
    cue: z.literal("entrance"),
    token: z.number().int().nonnegative()
  }),
  /** A one-off command to every pit TV. Not replayed on reconnect; a TV that is offline misses it. */
  appEventCommonSchema.extend({
    type: z.literal("pitside.cue"),
    command: pitsideCueSchema
  }),
  /** The operator showed or hid the scoreboard. Overlays animate to the new state. */
  appEventCommonSchema.extend({
    type: z.literal("scoreboard.state"),
    state: scoreboardStateSchema
  }),
  /** Manual scoring changed: teams, phase or what Undo would reverse. Clocks and scores also reach the overlay as live.state. */
  appEventCommonSchema.extend({
    type: z.literal("manual.state"),
    state: manualMatchViewSchema
  })
]);

export const appEventSchema = z.discriminatedUnion("type", [
  appEventSnapshotSchema,
  ...appChangedEventSchema.options,
  ...appRealtimeEventSchema.options
]);

export type AppResourceRevisions = z.infer<typeof appResourceRevisionsSchema>;
export type AppEventSnapshot = z.infer<typeof appEventSnapshotSchema>;
export type AppChangedEvent = z.infer<typeof appChangedEventSchema>;
export type AppRealtimeEvent = z.infer<typeof appRealtimeEventSchema>;
export type AppEvent = z.infer<typeof appEventSchema>;
export type RuntimeIdentity = AppEventSnapshot["runtime"];

export const initialAppResourceRevisions: AppResourceRevisions = {
  settings: 0,
  themes: 0,
  assets: 0,
  teams: 0,
  backups: 0,
  remoteAccess: 0,
  matchLists: 0,
  website: 0,
  crew: 0
};

export function parseAppEventMessage(eventType: string, data: string): AppEvent | null {
  try {
    const parsed = appEventSchema.parse(JSON.parse(data));
    return parsed.type === eventType ? parsed : null;
  } catch {
    return null;
  }
}
