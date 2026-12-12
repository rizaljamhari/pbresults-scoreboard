import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import { gameTitle, listDivisions, listFields, onField, type MatchList, type MatchListsState, type ScheduledGame } from "../shared/matchList.js";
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
 * Live scores and results for malaysiapb.com. The machine holds one push key, which decides the event and the field
 * (the site says which, GET /api/live/me). A match list belongs to one event: only lists of the key's event are sent,
 * so a list from an earlier event never reaches a new one. A list with no event yet takes the key's when it is active.
 *
 * Finished matches are recorded on the active list whether or not publishing is on. While the operator has Publish
 * on, every change goes to the site (each clock tick, plus a heartbeat when nothing changes), and every stored result
 * the site has not accepted in its current form is sent, with its own list's key, as is every result removed here.
 * Live states are never retried; the next one replaces them. sendResults sends one list's results without Publish.
 */

const HEARTBEAT_MS = 10_000;
const RESULT_RETRY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 5_000;

const siteKeySchema = z.object({
  event: z.object({ id: z.string().min(1), name: z.string() }),
  field: z.string().nullable().default(null),
  fields: z.array(z.string()).default([])
});
type SiteKey = z.infer<typeof siteKeySchema>;

/** Stored in secrets/ like the ngrok token: outside data/, so keys never reach exports or backups. */
const secretFileSchema = z.object({
  version: z.literal(1),
  protection: z.literal("none"),
  url: z.string().url().default(DEFAULT_WEBSITE_URL),
  /** This machine's push key. */
  key: z.string().min(1).nullable().default(null),
  /** The site's last answer about the key, so the event and field are known offline. */
  site: siteKeySchema.nullable().default(null),
  /** Before one key per machine: push key by match list id. Read once to move to `key`. */
  keys: z.record(z.string(), z.string().min(1)).default({}),
  updatedAt: z.string()
});
type WebsiteConfig = { url: string; key: string | null; site: SiteKey | null };

export function readWebsiteConfig(filePath: string): WebsiteConfig & { legacyKeys: Record<string, string> } {
  try {
    const parsed = secretFileSchema.safeParse(JSON.parse(fs.readFileSync(filePath, "utf8")));
    if (parsed.success) return { url: parsed.data.url, key: parsed.data.key, site: parsed.data.site, legacyKeys: parsed.data.keys };
  } catch {
    // No file yet, or unreadable: no key.
  }
  return { url: DEFAULT_WEBSITE_URL, key: null, site: null, legacyKeys: {} };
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
  /** Marks a list as belonging to a site event. */
  setListEvent: (listId: string, eventId: string) => void;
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
  private keyError: string | null = null;
  private notice: string | null = null;
  /** Lists that held the machine's key before one key per machine: they join its event once the site answers. */
  private carriedLists: string[] = [];

  constructor(private readonly options: Options) {
    const { legacyKeys, ...config } = readWebsiteConfig(options.filePath);
    this.config = config;
    this.seq = this.now();
    this.ids = new MatchIds(options.newId ?? randomUUID);
    if (!config.key && Object.keys(legacyKeys).length) this.carryLegacyKeys(legacyKeys);
  }

  /** The update to one key per machine: the active list's key (else the first) becomes the machine's. */
  private carryLegacyKeys(keys: Record<string, string>) {
    const lists = this.options.getLists();
    const key = (lists.activeListId && keys[lists.activeListId]) || Object.values(keys)[0];
    this.carriedLists = Object.entries(keys)
      .filter(([, value]) => value === key)
      .map(([listId]) => listId);
    const dropped = Object.values(keys).filter((value) => value !== key).length;
    const name = (id: string) => lists.lists.find((list) => list.id === id)?.name ?? "a list";
    this.notice = `Push keys now belong to this machine, not to each list. The key of “${name(this.carriedLists[0])}” is this machine's key.${
      dropped ? ` ${dropped === 1 ? "1 other list's key was" : `${dropped} other lists' keys were`} removed; paste a key again to use another event.` : ""
    }`;
    this.saveConfig({ ...this.config, key });
  }

  /** Asks the site which event and field the key belongs to. Lists that held the key before join that event. */
  async refreshKey() {
    const key = this.config.key;
    if (!key) return;
    try {
      const site = await this.me(key);
      if (this.config.key !== key) return;
      this.saveConfig({ ...this.config, site });
      this.keyError = null;
      for (const listId of this.carriedLists.splice(0)) this.options.setListEvent(listId, site.event.id);
      this.claimActiveList();
    } catch (error) {
      this.keyError = (error as Error).message;
    }
    this.emit();
    void this.syncResults();
  }

  status(): WebsiteStatus {
    const lists = this.options.getLists();
    const active = lists.activeListId ? lists.lists.find((list) => list.id === lists.activeListId) : undefined;
    const key = this.config.key;
    const site = this.config.site;
    return {
      publishing: this.publishing,
      activeListId: active?.id ?? null,
      activeListName: active?.name ?? null,
      hasKey: Boolean(key),
      keyHint: key ? key.slice(-4) : null,
      event: site?.event ?? null,
      field: site?.field ?? null,
      fields: site?.fields ?? [],
      keyError: this.keyError,
      notice: this.notice,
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
      if (!rows.has(pair.matchId)) claim(pair.matchId, (list && scheduledRowFor(list, pair.a, pair.b, taken, this.field())?.id) ?? null, true);
    }
    const divided = list ? listDivisions(list).length > 1 : false;
    const fielded = list ? listFields(list).length > 1 : false;
    return pairs.map((pair) => {
      const { rowId, auto } = rows.get(pair.matchId)!;
      const game = rowId ? list?.games.find((item) => item.id === rowId) : undefined;
      return {
        matchId: pair.matchId,
        home: pair.a.tabletName,
        away: pair.b.tabletName,
        rowId,
        title: game ? gameTitle(game, divided, fielded) : null,
        auto,
        otherField: Boolean(game && !onField(game, this.field()))
      };
    });
  }

  /** Saves this machine's key once the site knows it; refused keys are not saved. Unreachable: saved, checked later. */
  async saveKey(pushKey: string) {
    let site: SiteKey | null = null;
    try {
      site = await this.me(pushKey);
      this.keyError = null;
    } catch (error) {
      if (error instanceof KeyRefused) throw error;
      this.keyError = (error as Error).message;
    }
    if (this.publishing && pushKey !== this.config.key) this.stop();
    this.saveConfig({ ...this.config, key: pushKey, site });
    this.carriedLists = [];
    this.notice = null;
    this.claimActiveList();
    this.lastError = null;
    this.lastSentText = null;
    this.emit();
    this.pushLatest();
    void this.syncResults();
  }

  removeKey() {
    this.stop();
    this.saveConfig({ ...this.config, key: null, site: null });
    this.keyError = null;
    this.emit();
  }

  /** Uses a list with the key's event, e.g. one made for another event earlier. */
  attachList(listId: string) {
    const eventId = this.config.site?.event.id;
    if (!eventId) throw new Error("Paste this machine's push key first.");
    this.options.setListEvent(listId, eventId);
    this.emit();
    void this.syncResults();
  }

  dismissNotice() {
    this.notice = null;
    this.emit();
  }

  /** This machine's field, from its key. */
  field() {
    return this.config.site?.field ?? null;
  }

  saveUrl(url: string) {
    this.saveConfig({ ...this.config, url: url.replace(/\/+$/, "") });
    this.lastSentText = null;
    this.emit();
  }

  start() {
    if (!this.config.key) throw new Error("This machine has no malaysiapb.com push key. Add it on Matches.");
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
    const key = this.config.key;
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
    this.claimActiveList();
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
    const found = finishedMatch(live, this.ids, this.iso());
    if (!found) return;
    const match = { ...found, field: this.field() };
    const rowId = this.deck().find((entry) => entry.matchId === match.matchId)?.rowId;
    this.options.onFinished(rowId === null || rowId === undefined ? match : { ...match, rowId });
    this.listsChanged();
  }

  /** A list is sent when it belongs to the key's event; the active list joins it when it has no event yet. */
  private sendable(list: MatchList) {
    const eventId = this.config.site?.event.id;
    if (!this.config.key || !eventId) return false;
    return (list.eventId ?? (this.options.getLists().activeListId === list.id ? eventId : null)) === eventId;
  }

  /** The active list joins the key's event when it has none yet. */
  private claimActiveList() {
    const eventId = this.config.site?.event.id;
    const lists = this.options.getLists();
    const active = lists.lists.find((list) => list.id === lists.activeListId);
    if (eventId && active && active.eventId === null) this.options.setListEvent(active.id, eventId);
  }

  private requireSendable(listId: string) {
    const list = this.options.getLists().lists.find((item) => item.id === listId);
    if (!this.config.key) throw new Error("This machine has no malaysiapb.com push key.");
    if (!this.config.site) throw new Error(this.keyError ?? "malaysiapb.com has not confirmed the push key yet.");
    if (!list || !this.sendable(list)) throw new Error("This list belongs to another malaysiapb.com event. Use it with this event first.");
  }

  /** Sends the newest state unless it is what the site already has; `heartbeat` resends it anyway. */
  private pushLatest(heartbeat = false) {
    if (!this.publishing) return;
    const key = this.config.key;
    if (!key) {
      this.setConnection("error", "This machine has no push key. Add it on Matches.");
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
    const key = this.config.key;
    if (!key) return [];
    return this.options.getLists().lists.flatMap((list) => {
      if ((onlyListId && list.id !== onlyListId) || !this.sendable(list)) return [];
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
    this.requireSendable(listId);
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
    const key = this.config.key;
    if (!key || !list.scheduleSentHash || list.eventId !== this.config.site?.event.id) return;
    void this.post({ v: 1, kind: "schedule-deleted", seq: ++this.seq, sentAt: this.iso(), scheduleId: list.id }, key).catch(() => undefined);
  }

  /**
   * Sends one list's results now, without the live score and without Publish on: for corrections after the day.
   * `everything` sends every result again, for when the website's copy was changed or removed there.
   */
  async sendResults(listId: string, everything: boolean): Promise<{ sent: number }> {
    this.requireSendable(listId);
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
    this.requireSendable(listId);
    const response = await this.get("/api/live/results", this.config.key!);
    return z.object({ results: z.array(siteResultSchema) }).parse(await response.json()).results;
  }

  private async me(key: string): Promise<SiteKey> {
    return siteKeySchema.parse(await (await this.get("/api/live/me", key)).json());
  }

  private async get(route: string, key: string) {
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.config.url}${route}`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 4)
      });
    } catch {
      throw new Error(`Can't reach ${new URL(this.config.url).host}. Check the internet connection.`);
    }
    if (response.status === 401 || response.status === 403) throw new KeyRefused();
    if (!response.ok) throw new Error(`malaysiapb.com answered ${response.status}.`);
    return response;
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
      JSON.stringify({ version: 1, protection: "none", url: config.url, key: config.key, site: config.site, updatedAt: this.iso() }, null, 2)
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

export class KeyRefused extends Error {
  constructor() {
    super("malaysiapb.com refused the push key. Check it on the event's admin page.");
  }
}

function scheduleHash(schedule: unknown) {
  return createHash("sha256").update(JSON.stringify(schedule)).digest("hex");
}
