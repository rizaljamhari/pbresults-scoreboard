import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import { gameTitle, listDivisions, type MatchList, type MatchListsState, type ScheduledGame } from "../shared/matchList.js";
import type { NormalizedLiveState, TeamRecord } from "../shared/theme.js";
import {
  DEFAULT_WEBSITE_URL,
  MatchIds,
  buildWebsiteState,
  completedMatchToken,
  deckPairs,
  deckTeams,
  finishedMatch,
  scheduledRowFor,
  siteResultSchema,
  websiteResultFor,
  websiteScheduleFor,
  type FinishedMatch,
  type SiteResult,
  type WebsitePush,
  type WebsiteStatus
} from "../shared/website.js";
import { writeSecretFile } from "./remoteAccessSecrets.js";

/**
 * Live scores and results for malaysiapb.com. Each match list (an event day) can hold a push key, which decides the
 * event on the site; the active list's key carries the live score.
 *
 * Finished matches are recorded on the active list whether or not publishing is on. While the operator has Publish
 * on, every change goes to the site (each clock tick, plus a heartbeat when nothing changes), and every stored result
 * the site has not accepted in its current form is sent, with its own list's key, as is every result removed here.
 * Live states are never retried; the next one replaces them. sendResults sends one list's results without Publish.
 */

const HEARTBEAT_MS = 10_000;
const RESULT_RETRY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 5_000;

/** Stored in secrets/ like the ngrok token: outside data/, so keys never reach exports or backups. */
const secretFileSchema = z.object({
  version: z.literal(1),
  protection: z.literal("none"),
  url: z.string().url().default(DEFAULT_WEBSITE_URL),
  /** Push key by match list id. */
  keys: z.record(z.string(), z.string().min(1)).default({}),
  updatedAt: z.string()
});
type WebsiteConfig = { url: string; keys: Record<string, string> };

export function readWebsiteConfig(filePath: string): WebsiteConfig {
  try {
    const parsed = secretFileSchema.safeParse(JSON.parse(fs.readFileSync(filePath, "utf8")));
    if (parsed.success) return { url: parsed.data.url, keys: parsed.data.keys };
  } catch {
    // No file yet, or unreadable: no keys.
  }
  return { url: DEFAULT_WEBSITE_URL, keys: {} };
}

export const websiteKeyInputSchema = z.object({
  pushKey: z.string().trim().min(1, "Paste the push key from the event's admin page on malaysiapb.com.").max(500)
});
export const websiteUrlInputSchema = z.object({ url: z.string().trim().url("Enter a full address, like https://malaysiapb.com.") });

type Options = {
  filePath: string;
  getTeams: () => TeamRecord[];
  getLists: () => MatchListsState;
  /** Write a finished match onto the active list. */
  onFinished: (match: FinishedMatch) => void;
  /** Note what the site accepted, unless the game changed meanwhile. */
  markSynced: (listId: string, gameId: string, sentAs: string, stillCurrent: (game: ScheduledGame) => boolean) => void;
  /** The site deleted a removed result. */
  markDeletionSynced: (listId: string, matchId: string) => void;
  /** The site accepted this version of a list's schedule (its hash). */
  markScheduleSynced: (listId: string, hash: string) => void;
  /** Mark a list's results as not sent, so all of them go again. */
  forgetSynced: (listId: string) => void;
  onChange: (status: WebsiteStatus) => void;
  /** The active list's game manual scoring has loaded, if any: the main pair is playing it. */
  loadedRow?: () => string | null;
  /** False on a crew follower: the master owns the schedules. */
  sendsSchedules?: () => boolean;
  fetch?: typeof fetch;
  now?: () => number;
  newId?: () => string;
};

export class WebsitePublisher {
  private config: WebsiteConfig;
  private publishing = false;
  private connection: WebsiteStatus["connection"] = "off";
  private lastError: string | null = null;
  private seq: number;
  private ids: MatchIds;
  private latest: { live: NormalizedLiveState; raw: unknown } | null = null;
  private lastSentText: string | null = null;
  private lastSentAt = 0;
  private sending = false;
  private sendAgain = false;
  /** undefined until the first live state: a result already on screen at start was not seen finishing. */
  private lastResultToken: string | null | undefined = undefined;
  private heartbeatId: NodeJS.Timeout | null = null;
  private retryId: NodeJS.Timeout | null = null;
  private syncing = false;
  private syncAgain = false;
  private lastStatusText = "";
  /** The operator's choice of game for a pair on the deck, by match id ("" = not on the schedule). */
  private picks = new Map<string, string>();

  constructor(private readonly options: Options) {
    this.config = readWebsiteConfig(options.filePath);
    this.seq = this.now();
    this.ids = new MatchIds(options.newId ?? randomUUID);
  }

  status(): WebsiteStatus {
    const lists = this.options.getLists();
    const active = lists.activeListId ? lists.lists.find((list) => list.id === lists.activeListId) : undefined;
    const activeKey = active ? this.config.keys[active.id] : undefined;
    return {
      publishing: this.publishing,
      activeListId: active?.id ?? null,
      activeListName: active?.name ?? null,
      hasKey: Boolean(activeKey),
      keyHint: activeKey ? activeKey.slice(-4) : null,
      keyHints: Object.fromEntries(Object.entries(this.config.keys).map(([listId, key]) => [listId, key.slice(-4)])),
      url: this.config.url,
      connection: this.connection,
      lastError: this.lastError,
      unsentResults: this.unsent().filter((item) => item.kind !== "schedule").length,
      unsentSchedules: this.unsent(undefined, true)
        .filter((item) => item.kind === "schedule")
        .map((item) => item.listId),
      deck: this.deck()
    };
  }

  /** The operator picks the game a pair on the deck is playing: a row id, "" for none, or null to match it again. */
  pickRow(matchId: string, rowId: string | null) {
    if (!this.deck().some((entry) => entry.matchId === matchId)) throw new Error("That pair is no longer on the deck.");
    if (rowId === null) this.picks.delete(matchId);
    else this.picks.set(matchId, rowId);
    this.emit();
  }

  /**
   * Each pair on the deck with the active list's game it is playing: the operator's pick, else the game manual scoring
   * loaded (main pair), else the game it already has a result on (a best-of between sets), else the first unplayed
   * game in schedule order with these teams that the other pair has not got.
   */
  private deck(): WebsiteStatus["deck"] {
    const live = this.latest?.live;
    if (!live || live.sourceStatus !== "ok") return [];
    const lists = this.options.getLists();
    const list = lists.lists.find((item) => item.id === lists.activeListId) ?? null;
    const pairs = deckTeams(live, this.ids, this.options.getTeams());
    const rows = new Map<string, { rowId: string | null; auto: boolean }>();
    const taken = new Set<string>();
    const claim = (matchId: string, rowId: string | null, auto: boolean) => {
      rows.set(matchId, { rowId, auto });
      if (rowId) taken.add(rowId);
    };
    for (const pair of pairs) {
      const pick = this.picks.get(pair.matchId);
      if (pick !== undefined) claim(pair.matchId, pick, false);
    }
    const loaded = this.options.loadedRow?.() ?? null;
    if (loaded && pairs[0] && !rows.has(pairs[0].matchId) && !taken.has(loaded)) claim(pairs[0].matchId, loaded, true);
    for (const pair of pairs) {
      if (rows.has(pair.matchId)) continue;
      const own = list?.games.find((game) => game.result?.matchId === pair.matchId);
      if (own) claim(pair.matchId, own.id, true);
    }
    for (const pair of pairs) {
      if (!rows.has(pair.matchId)) claim(pair.matchId, (list && scheduledRowFor(list, pair.a, pair.b, taken)?.id) ?? null, true);
    }
    const divided = list ? listDivisions(list).length > 1 : false;
    return pairs.map((pair) => {
      const { rowId, auto } = rows.get(pair.matchId)!;
      const game = rowId ? list?.games.find((item) => item.id === rowId) : undefined;
      return { matchId: pair.matchId, home: pair.a.tabletName, away: pair.b.tabletName, rowId, title: game ? gameTitle(game, divided) : null, auto };
    });
  }

  saveKey(listId: string, pushKey: string) {
    this.saveConfig({ ...this.config, keys: { ...this.config.keys, [listId]: pushKey } });
    this.lastError = null;
    this.lastSentText = null;
    this.emit();
    this.pushLatest();
    void this.syncResults();
  }

  removeKey(listId: string) {
    if (this.publishing && this.options.getLists().activeListId === listId) this.stop();
    const keys = { ...this.config.keys };
    delete keys[listId];
    this.saveConfig({ ...this.config, keys });
    this.emit();
  }

  saveUrl(url: string) {
    this.saveConfig({ ...this.config, url: url.replace(/\/+$/, "") });
    this.lastSentText = null;
    this.emit();
  }

  start() {
    const status = this.status();
    if (!status.activeListId) throw new Error("Make a match list active on Matches first: its push key decides the event.");
    if (!status.hasKey) throw new Error(`“${status.activeListName}” has no malaysiapb.com push key. Add it on Matches.`);
    if (this.publishing) return;
    this.publishing = true;
    this.connection = "waiting";
    this.lastError = null;
    this.lastSentText = null;
    this.heartbeatId = setInterval(() => {
      if (this.now() - this.lastSentAt >= HEARTBEAT_MS) this.pushLatest(true);
    }, 1_000);
    this.emit();
    this.pushLatest();
    void this.syncResults();
  }

  /** Stops publishing; the site hides the card. Stored results wait for the next start. */
  stop() {
    if (!this.publishing) return;
    const key = this.activeKey();
    this.publishing = false;
    this.connection = "off";
    this.lastError = null;
    this.clearTimers();
    this.emit();
    if (key) void this.post({ v: 1, kind: "offline", seq: ++this.seq, sentAt: this.iso() }, key).catch(() => undefined);
  }

  /** A new state from the active score source (the PBResults feed or manual scoring, never rehearsal). */
  onState(live: NormalizedLiveState, raw: unknown) {
    this.latest = { live, raw };
    if (live.sourceStatus !== "ok") return;
    this.ids.update(deckPairs(live));
    const onDeck = new Set(deckPairs(live).map((key) => this.ids.get(key)));
    for (const matchId of this.picks.keys()) if (!onDeck.has(matchId)) this.picks.delete(matchId);
    this.detectResult(live);
    this.pushLatest();
    this.emit();
  }

  /** Match lists changed (an edit, a new active list): send what the site does not have yet. */
  listsChanged() {
    this.emit();
    void this.syncResults();
  }

  dispose() {
    this.clearTimers();
  }

  private detectResult(live: NormalizedLiveState) {
    const token = completedMatchToken(live);
    const first = this.lastResultToken === undefined;
    if (token === this.lastResultToken) return;
    this.lastResultToken = token;
    if (!token || first) return;
    const match = finishedMatch(live, this.ids, this.iso());
    if (!match) return;
    const rowId = this.deck().find((entry) => entry.matchId === match.matchId)?.rowId;
    this.options.onFinished(rowId === null || rowId === undefined ? match : { ...match, rowId });
    this.listsChanged();
  }

  private activeKey() {
    const { activeListId } = this.options.getLists();
    return activeListId ? (this.config.keys[activeListId] ?? null) : null;
  }

  /** Sends the newest state unless it is what the site already has; `heartbeat` resends it anyway. */
  private pushLatest(heartbeat = false) {
    if (!this.publishing) return;
    const key = this.activeKey();
    if (!key) {
      this.setConnection("error", "The active match list has no push key. Add it on Matches.");
      return;
    }
    // A feed that stopped answering sends nothing, so the site shows the card as paused rather than a frozen clock.
    if (!this.latest || this.latest.live.sourceStatus !== "ok") {
      this.setConnection(this.connection === "error" ? "error" : "waiting", this.lastError);
      return;
    }
    if (this.sending) {
      this.sendAgain = true;
      return;
    }
    const { live, raw } = this.latest;
    const rows = new Map(this.deck().flatMap((entry) => (entry.rowId ? [[entry.matchId, entry.rowId] as const] : [])));
    const state = buildWebsiteState(live, this.ids, this.options.getTeams(), rows);
    const text = JSON.stringify(state);
    if (!heartbeat && text === this.lastSentText) return;
    this.sending = true;
    this.lastSentAt = this.now();
    void this.post({ v: 1, kind: "state", seq: ++this.seq, sentAt: this.iso(), state, raw }, key)
      .then(() => {
        this.lastSentText = text;
        this.setConnection("ok", null);
      })
      .catch((error: Error) => {
        this.lastSentText = null;
        this.setConnection("error", error.message);
      })
      .finally(() => {
        this.sending = false;
        if (this.sendAgain) {
          this.sendAgain = false;
          this.pushLatest();
        }
      });
  }

  /**
   * What the site does not have yet, in lists with a key (or just `onlyListId`): the schedule when it changed and the
   * list is not a draft (or `drafts` too), then results whose current form it has not accepted, then results removed
   * here. The schedule goes first so the site knows a game before its result.
   */
  private unsent(onlyListId?: string, drafts = false) {
    const teams = this.options.getTeams();
    return this.options.getLists().lists.flatMap((list) => {
      const key = this.config.keys[list.id];
      if (!key || (onlyListId && list.id !== onlyListId)) return [];
      const schedule = websiteScheduleFor(list, teams);
      const hash = scheduleHash(schedule);
      const schedules =
        list.games.length && hash !== list.scheduleSentHash && (drafts || !list.draft) && this.options.sendsSchedules?.() !== false ? [{ kind: "schedule" as const, listId: list.id, key, schedule, hash }] : [];
      const results = list.games.flatMap((game) => {
        const result = websiteResultFor(game, teams);
        const text = result ? JSON.stringify(result) : null;
        return result && text !== game.result?.syncedAs ? [{ kind: "result" as const, listId: list.id, gameId: game.id, key, result, text: text! }] : [];
      });
      const deletions = list.deletedResults.map((item) => ({ kind: "delete" as const, listId: list.id, key, matchId: item.matchId }));
      return [...schedules, ...results, ...deletions];
    });
  }

  /** Sends one list's schedule now, draft or not, replacing the site's copy. */
  async sendSchedule(listId: string): Promise<{ sent: boolean }> {
    if (!this.config.keys[listId]) throw new Error("This list has no malaysiapb.com push key.");
    if (this.options.sendsSchedules?.() === false) throw new Error("This machine follows a master: the master sends the schedule.");
    const item = this.unsent(listId, true).find((entry) => entry.kind === "schedule");
    try {
      if (item) await this.sendItem(item);
    } finally {
      this.emit();
    }
    return { sent: Boolean(item) };
  }

  /** A match list is being deleted: the site drops its schedule (results stay there), and its key is forgotten. */
  listDeleted(list: MatchList) {
    const key = this.config.keys[list.id];
    if (!key) return;
    if (list.scheduleSentHash) {
      void this.post({ v: 1, kind: "schedule-deleted", seq: ++this.seq, sentAt: this.iso(), scheduleId: list.id }, key).catch(() => undefined);
    }
    this.removeKey(list.id);
  }

  /**
   * Sends one list's results now, without the live score and without Publish on: for corrections after the day.
   * `everything` sends every result again, for when the website's copy was changed or removed there.
   */
  async sendResults(listId: string, everything: boolean): Promise<{ sent: number }> {
    if (!this.config.keys[listId]) throw new Error("This list has no malaysiapb.com push key.");
    if (everything) this.options.forgetSynced(listId);
    let sent = 0;
    try {
      for (const item of this.unsent(listId)) {
        await this.sendItem(item);
        sent += 1;
      }
    } finally {
      this.emit();
    }
    return { sent };
  }

  /** Every result the site has for this list's event, from any machine (the push key reads its own event). */
  async readResults(listId: string): Promise<SiteResult[]> {
    const key = this.config.keys[listId];
    if (!key) throw new Error("This list has no malaysiapb.com push key.");
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.config.url}/api/live/results`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 4)
      });
    } catch {
      throw new Error(`Can't reach ${new URL(this.config.url).host}. Check the internet connection.`);
    }
    if (response.status === 401 || response.status === 403) throw new Error("malaysiapb.com refused the push key. Check it on Matches.");
    if (!response.ok) throw new Error(`malaysiapb.com answered ${response.status}.`);
    return z.object({ results: z.array(siteResultSchema) }).parse(await response.json()).results;
  }

  private async sendItem(item: ReturnType<WebsitePublisher["unsent"]>[number]) {
    if (item.kind === "schedule") {
      await this.post({ v: 1, kind: "schedule", seq: ++this.seq, sentAt: this.iso(), ...item.schedule }, item.key);
      this.options.markScheduleSynced(item.listId, item.hash);
    } else if (item.kind === "result") {
      await this.post({ v: 1, kind: "result", seq: ++this.seq, sentAt: this.iso(), result: item.result }, item.key);
      this.options.markSynced(item.listId, item.gameId, item.text, (game) => JSON.stringify(websiteResultFor(game, this.options.getTeams())) === item.text);
    } else {
      await this.post({ v: 1, kind: "result-deleted", seq: ++this.seq, sentAt: this.iso(), matchId: item.matchId }, item.key);
      this.options.markDeletionSynced(item.listId, item.matchId);
    }
  }

  /** Sends what the site lacks: schedules always (unless drafts), results and deletions only while publishing. */
  private async syncResults() {
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    this.syncing = true;
    try {
      for (const item of this.unsent().filter((entry) => this.publishing || entry.kind === "schedule")) {
        await this.sendItem(item);
        this.emit();
      }
    } catch (error) {
      this.setConnection("error", (error as Error).message);
      if (!this.retryId) {
        this.retryId = setTimeout(() => {
          this.retryId = null;
          void this.syncResults();
        }, RESULT_RETRY_MS);
      }
    } finally {
      this.syncing = false;
      if (this.syncAgain) {
        this.syncAgain = false;
        void this.syncResults();
      }
    }
  }

  private async post(push: WebsitePush, key: string) {
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.config.url}/api/live/push`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(push),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch {
      throw new Error(`Can't reach ${new URL(this.config.url).host}. Check the internet connection.`);
    }
    if (response.status === 401 || response.status === 403) throw new Error("malaysiapb.com refused the push key. Check it on Matches.");
    if (!response.ok) throw new Error(`malaysiapb.com answered ${response.status}.`);
  }

  private saveConfig(config: WebsiteConfig) {
    writeSecretFile(
      this.options.filePath,
      JSON.stringify({ version: 1, protection: "none", url: config.url, keys: config.keys, updatedAt: this.iso() }, null, 2)
    );
    this.config = config;
  }

  private setConnection(connection: WebsiteStatus["connection"], lastError: string | null) {
    this.connection = this.publishing ? connection : "off";
    this.lastError = lastError;
    this.emit();
  }

  /** Announces only real changes, not every tick. */
  private emit() {
    const status = this.status();
    const text = JSON.stringify(status);
    if (text === this.lastStatusText) return;
    this.lastStatusText = text;
    this.options.onChange(status);
  }

  private clearTimers() {
    if (this.heartbeatId) clearInterval(this.heartbeatId);
    if (this.retryId) clearTimeout(this.retryId);
    this.heartbeatId = null;
    this.retryId = null;
  }

  private iso() {
    return new Date(this.now()).toISOString();
  }

  private now() {
    return (this.options.now ?? Date.now)();
  }
}

function scheduleHash(schedule: unknown) {
  return createHash("sha256").update(JSON.stringify(schedule)).digest("hex");
}
