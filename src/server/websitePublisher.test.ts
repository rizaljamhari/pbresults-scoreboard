import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeLiveState, type RawLiveState } from "../shared/normalize";
import { scheduledGameSchema, type MatchListsState } from "../shared/matchList";
import { MatchIds, buildWebsiteState, deckPairs, finishedMatch, type WebsitePush } from "../shared/website";
import { WebsitePublisher } from "./websitePublisher";

function live(raw: RawLiveState, sourceStatus: "ok" | "error" = "ok") {
  return normalizeLiveState(raw, { sourceStatus, fetchedAt: new Date().toISOString() });
}

const team = (name: string, score = 0) => ({ name, score });
const playing = (main: [string, string], scores: [number, number] = [0, 0], extra: Partial<RawLiveState> = {}): RawLiveState => ({
  state: "RUNNING",
  period: "GAME",
  gameTimer: { value: 300, state: 2 },
  breakTimer: { value: 0, state: 0 },
  mainGame: [team(main[0], scores[0]), team(main[1], scores[1])],
  secondGame: false,
  ...extra
});

describe("match ids", () => {
  it("keep one id per pair while it swaps between main and second, and a new id for a new pair", () => {
    let n = 0;
    const ids = new MatchIds(() => `id-${++n}`);
    const first = live(playing(["AAA", "BBB"], [0, 0], { secondGame: [team("CCC"), team("DDD")] }));
    ids.update(deckPairs(first));
    const a = buildWebsiteState(first, ids, []);
    expect(a.main?.matchId).toBe("id-1");
    expect(a.second?.matchId).toBe("id-2");

    // The pairs swap for the next point.
    const swapped = live(playing(["DDD", "CCC"], [0, 0], { secondGame: [team("BBB"), team("AAA")] }));
    ids.update(deckPairs(swapped));
    const b = buildWebsiteState(swapped, ids, []);
    expect(b.main?.matchId).toBe("id-2");
    expect(b.second?.matchId).toBe("id-1");
    // C-D arrived second on the deck, so it is pair 2 whichever slot it is in now.
    expect(finishedMatch(swapped, ids, "t")?.deck).toEqual({ slot: 2, partnerMatchId: "id-1" });

    // A-B finished and left; E-F arrives on the deck alone.
    const next = live(playing(["EEE", "FFF"]));
    ids.update(deckPairs(next));
    const c = buildWebsiteState(next, ids, []);
    expect(c.main?.matchId).toBe("id-3");
    expect(c.second).toBeNull();
  });

  it("stores home and away by where the teams started, not where they ended", () => {
    const ids = new MatchIds(() => "id");
    // Sides switched: the feed lists BBB first because it is on the left now; AAA started there.
    const ended = live(playing(["BBB", "AAA"], [1, 3], { state: "END", period: "BREAK", sidesSwitched: 1 }));
    ids.update(deckPairs(ended));
    expect(finishedMatch(ended, ids, "t")).toMatchObject({ home: { tabletName: "AAA", score: 3 }, away: { tabletName: "BBB", score: 1 } });
    const straight = live(playing(["AAA", "BBB"], [3, 1], { state: "END", period: "BREAK", sidesSwitched: 0 }));
    expect(finishedMatch(straight, ids, "t")).toMatchObject({ home: { tabletName: "AAA" }, away: { tabletName: "BBB" } });
  });

  it("has no main pair until both teams are named", () => {
    const ids = new MatchIds(() => "id");
    for (const names of [["", ""], ["AAA", ""]] as Array<[string, string]>) {
      const state = live(playing(names));
      ids.update(deckPairs(state));
      expect(buildWebsiteState(state, ids, []).main).toBeNull();
    }
  });
});

describe("WebsitePublisher", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const me = { event: { id: "e1", name: "MPL Leg 1" }, field: null as string | null, fields: [] as string[] };

  function setup(respond: () => Response = () => new Response(null, { status: 204 }), legacy?: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "website-"));
    dirs.push(dir);
    if (legacy) {
      fs.writeFileSync(path.join(dir, "website.json"), JSON.stringify({ version: 1, protection: "none", keys: legacy, updatedAt: "" }));
    }
    const pushes: Array<{ key: string; push: WebsitePush }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/api/live/me")) return new Response(JSON.stringify(me));
      pushes.push({ key: (init?.headers as Record<string, string>).authorization, push: JSON.parse(String(init?.body)) as WebsitePush });
      return respond();
    });
    // Lists in memory; a finished match becomes a game on the active list, as the server's recorder does.
    const lists: MatchListsState = {
      activeListId: "day1",
      lists: [{ id: "day1", name: "Day 1", sourceFileName: null, date: null, draft: true, scheduleSentHash: null, onlyHere: false, eventId: null, backToBackGroups: [], createdAt: "", updatedAt: "", games: [], deletedResults: [] }]
    };
    let n = 0;
    const publisher = new WebsitePublisher({
      filePath: path.join(dir, "website.json"),
      getTeams: () => [],
      getLists: () => lists,
      onFinished: (match) => {
        const list = lists.lists[0];
        const game = scheduledGameSchema.parse({
          id: `g${list.games.length + 1}`,
          division: "Pro",
          home: { label: match.home.tabletName },
          away: { label: match.away.tabletName }
        });
        list.games.push({ ...game, result: { matchId: match.matchId, home: match.home.score, away: match.away.score, endedAt: match.endedAt, syncedAs: null } });
      },
      markSynced: (_listId, gameId, sentAs, stillCurrent) => {
        const game = lists.lists[0].games.find((item) => item.id === gameId);
        if (game?.result && stillCurrent(game)) game.result.syncedAs = sentAs;
      },
      markDeletionSynced: (_listId, matchId) => {
        lists.lists[0].deletedResults = lists.lists[0].deletedResults.filter((item) => item.matchId !== matchId);
      },
      markScheduleSynced: (_listId, hash) => {
        lists.lists[0].scheduleSentHash = hash;
      },
      forgetSynced: () => {
        for (const game of lists.lists[0].games) if (game.result) game.result.syncedAs = null;
      },
      setListEvent: (listId, eventId) => {
        const list = lists.lists.find((item) => item.id === listId);
        if (list) list.eventId = eventId;
      },
      onChange: () => undefined,
      fetch: fetchMock as unknown as typeof fetch,
      newId: () => `m${++n}`
    });
    return { publisher, pushes, fetchMock, lists };
  }

  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const kinds = (pushes: Array<{ push: WebsitePush }>) => pushes.map((item) => item.push.kind);

  it("matches each pair on the deck to its next unplayed game, and lets the operator pick another", () => {
    const { publisher, lists } = setup();
    const row = (id: string, home: string, away: string, gameId: number) => scheduledGameSchema.parse({ id, gameId, home: { label: home }, away: { label: away } });
    lists.lists[0].games = [row("g1", "ALPHA", "BRAVO", 1), row("g2", "CHARLIE", "DELTA", 2), row("g3", "BRAVO", "ALPHA", 3), row("g4", "Winner G1", "Winner G2", 4)];
    const finished: Array<{ matchId: string; rowId?: string }> = [];
    const onFinished = vi.fn((match: { matchId: string; rowId?: string }) => finished.push(match));
    (publisher as unknown as { options: { onFinished: typeof onFinished } }).options.onFinished = onFinished;

    publisher.onState(live(playing(["ALPHA", "BRAVO"], [0, 0], { secondGame: [team("CHARLIE"), team("DELTA")] })), null);
    expect(publisher.status().deck).toEqual([
      { matchId: "m1", home: "ALPHA", away: "BRAVO", rowId: "g1", title: "Game 1", auto: true, otherField: false },
      { matchId: "m2", home: "CHARLIE", away: "DELTA", rowId: "g2", title: "Game 2", auto: true, otherField: false }
    ]);

    // The operator says the main pair is playing game 4 (its teams are placeholders); the result goes there.
    publisher.pickRow("m1", "g4");
    expect(publisher.status().deck[0]).toMatchObject({ rowId: "g4", title: "Game 4", auto: false });
    publisher.onState(live(playing(["ALPHA", "BRAVO"], [3, 1], { state: "END", period: "BREAK", secondGame: [team("CHARLIE"), team("DELTA")] })), null);
    expect(finished).toEqual([expect.objectContaining({ matchId: "m1", rowId: "g4" })]);

    // Back to automatic; a pair that leaves the deck forgets its pick.
    publisher.pickRow("m1", null);
    expect(publisher.status().deck[0]).toMatchObject({ rowId: "g1", auto: true });
    publisher.pickRow("m2", "");
    expect(publisher.status().deck[1]).toMatchObject({ rowId: "", title: null, auto: false });
    publisher.onState(live(playing(["ECHO", "FOXTROT"])), null);
    expect(publisher.status().deck).toEqual([{ matchId: "m3", home: "ECHO", away: "FOXTROT", rowId: null, title: null, auto: true, otherField: false }]);
    expect(() => publisher.pickRow("m2", "g2")).toThrow(/no longer on the deck/);
  });

  it("sends a list's schedule once it is out of draft, even without publishing, and the game ids with live and results", async () => {
    const { publisher, pushes, lists } = setup();
    const list = lists.lists[0];
    list.date = "2026-12-12";
    list.games = [
      scheduledGameSchema.parse({ id: "g1", gameId: 1, gameLabel: "1.1", time: "9:05", home: { label: "AAA" }, away: { label: "BBB" } }),
      scheduledGameSchema.parse({ id: "lunch", kind: "break", time: "12:00", notes: "Lunch" }),
      scheduledGameSchema.parse({ id: "g2", gameId: 2, time: "13:10 pm", home: { label: "Winner G1" }, away: { label: "CCC" } })
    ];
    await publisher.saveKey("k");
    publisher.saveUrl("https://example.test");
    await settle();
    expect(kinds(pushes)).toEqual([]); // a draft
    expect(publisher.status().unsentSchedules).toEqual(["day1"]);

    // Send schedule sends a draft on demand.
    expect(await publisher.sendSchedule("day1")).toEqual({ sent: true });
    const schedule = pushes[0].push;
    expect(schedule).toMatchObject({ kind: "schedule", scheduleId: "day1", name: "Day 1", date: "2026-12-12" });
    expect(schedule.kind === "schedule" && schedule.games).toEqual([
      expect.objectContaining({ gameId: "g1", gameNumber: "1.1", time: "09:05", home: { name: "AAA", tabletName: "AAA" }, homeLabel: "" }),
      expect.objectContaining({ gameId: "lunch", kind: "break", gameNumber: null, time: "12:00", home: null, notes: "Lunch" }),
      expect.objectContaining({ gameId: "g2", time: "", home: null, homeLabel: "Winner G1", away: { name: "CCC", tabletName: "CCC" } })
    ]);
    expect(publisher.status().unsentSchedules).toEqual([]);

    // Out of draft: an edit goes by itself, without Publish.
    list.draft = false;
    list.games[0].time = "09:30";
    publisher.listsChanged();
    await settle();
    expect(kinds(pushes)).toEqual(["schedule", "schedule"]);
    publisher.listsChanged();
    await settle();
    expect(pushes).toHaveLength(2);

    // Publishing: the live pair and the result carry the scheduled game's id.
    publisher.start();
    publisher.onState(live(playing(["AAA", "BBB"])), null);
    await settle();
    const state = pushes.filter((item) => item.push.kind === "state").at(-1)!.push;
    expect(state.kind === "state" && state.state.main).toMatchObject({ gameId: "g1" });
    list.games[0].result = { matchId: "m1", home: 2, away: 1, endedAt: "t", syncedAs: null };
    publisher.listsChanged();
    await settle();
    const result = pushes.find((item) => item.push.kind === "result")!.push;
    expect(result.kind === "result" && result.result).toMatchObject({ gameId: "g1", gameNumber: "1.1" });

    // Deleting the list removes its schedule from the site; the key stays with the machine.
    publisher.listDeleted(list);
    await settle();
    expect(pushes.at(-1)?.push).toMatchObject({ kind: "schedule-deleted", scheduleId: "day1" });
    expect(publisher.status().hasKey).toBe(true);
  });

  it("needs a key, learns its event from the site, and keeps the key out of its status", async () => {
    const { publisher, lists } = setup();
    expect(() => publisher.start()).toThrow(/no malaysiapb.com push key/);
    publisher.saveUrl("https://example.test/");
    await publisher.saveKey("secret-key-1234");
    expect(publisher.status()).toMatchObject({ hasKey: true, keyHint: "1234", event: { name: "MPL Leg 1" }, url: "https://example.test", activeListName: "Day 1" });
    expect(JSON.stringify(publisher.status())).not.toContain("secret-key");
    // The active list joined the key's event.
    expect(lists.lists[0].eventId).toBe("e1");
  });

  it("refuses a key the site does not know", async () => {
    const { publisher, fetchMock } = setup();
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 401 }));
    await expect(publisher.saveKey("bad")).rejects.toThrow(/refused the push key/);
    expect(publisher.status().hasKey).toBe(false);
  });

  it("never sends a list that belongs to another event", async () => {
    const { publisher, pushes, lists } = setup();
    lists.lists[0].eventId = "old-event";
    lists.lists[0].draft = false;
    lists.lists[0].games = [scheduledGameSchema.parse({ id: "g1", gameId: 1, home: { label: "AAA" }, away: { label: "BBB" } })];
    await publisher.saveKey("k");
    await settle();
    expect(pushes).toHaveLength(0);
    await expect(publisher.sendSchedule("day1")).rejects.toThrow(/another malaysiapb.com event/);
    publisher.attachList("day1");
    await settle();
    expect(kinds(pushes)).toEqual(["schedule"]);
  });

  it("moves per-list keys from before to one machine key", async () => {
    const { publisher, lists } = setup(undefined, { day1: "key-a", day0: "key-b" });
    expect(publisher.status()).toMatchObject({ hasKey: true, keyHint: "ey-a" });
    expect(publisher.status().notice).toMatch(/1 other list's key was removed/);
    await publisher.refreshKey();
    expect(lists.lists[0].eventId).toBe("e1");
  });

  it("prefers this field's game on the deck and sends each game's field", async () => {
    me.field = "Field B";
    me.fields = ["Field A", "Field B"];
    try {
      const { publisher, pushes, lists } = setup();
      const row = (id: string, field: string) => scheduledGameSchema.parse({ id, gameId: 1, field, home: { label: "AAA" }, away: { label: "BBB" } });
      lists.lists[0].games = [row("a1", "Field A"), row("b1", "Field B")];
      await publisher.saveKey("k");
      publisher.onState(live(playing(["AAA", "BBB"])), null);
      expect(publisher.status().deck[0]).toMatchObject({ rowId: "b1", title: "Field B · Game 1", otherField: false });
      lists.lists[0].games[1].result = { matchId: "m1", home: 1, away: 0, endedAt: "t", syncedAs: null };
      publisher.onState(live(playing(["AAA", "BBB"])), null);
      expect(publisher.status().deck[0]).toMatchObject({ rowId: "b1" }); // its own result keeps it
      lists.lists[0].games[1].result!.matchId = "earlier";
      publisher.onState(live(playing(["AAA", "BBB"])), null);
      expect(publisher.status().deck[0]).toMatchObject({ rowId: "a1", otherField: true });

      await publisher.sendSchedule("day1");
      const schedule = pushes.find((item) => item.push.kind === "schedule")!.push;
      expect(schedule.kind === "schedule" && schedule.games.map((game) => game.field)).toEqual(["Field A", "Field B"]);
    } finally {
      me.field = null;
      me.fields = [];
    }
  });

  it("records results while off, sends each change once while on, the stored result, and offline on stop", async () => {
    const { publisher, pushes, fetchMock, lists } = setup();
    await publisher.saveKey("k");
    publisher.saveUrl("https://example.test");
    publisher.onState(live(playing(["AAA", "BBB"])), { raw: true });
    publisher.onState(live(playing(["AAA", "BBB"], [3, 1], { state: "END", period: "BREAK", gameTimer: { value: 0, state: 0 } })), null);
    await settle();
    expect(pushes).toHaveLength(0);
    expect(lists.lists[0].games[0].result).toMatchObject({ matchId: "m1", home: 3, away: 1 });
    expect(publisher.status().unsentResults).toBe(1);

    publisher.start();
    await settle();
    expect(kinds(pushes).sort()).toEqual(["result", "state"]);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain("https://example.test/api/live/push");
    expect(pushes[0].key).toBe("Bearer k");
    const result = pushes.find((item) => item.push.kind === "result")!.push;
    expect(result.kind === "result" && result.result).toMatchObject({ matchId: "m1", division: "Pro", gameNumber: null, left: { name: "AAA", score: 3 } });
    expect(publisher.status().unsentResults).toBe(0);

    publisher.onState(live(playing(["AAA", "BBB"], [3, 1], { state: "END", period: "BREAK", gameTimer: { value: 0, state: 0 } })), null);
    await settle();
    expect(pushes).toHaveLength(2);

    // An edit on Matches makes the result differ from what the site has: sent again.
    lists.lists[0].games[0].stage = "Final";
    publisher.listsChanged();
    await settle();
    expect(kinds(pushes)).toEqual(expect.arrayContaining(["result", "result"]));
    expect(pushes.filter((item) => item.push.kind === "result")).toHaveLength(2);

    publisher.stop();
    await settle();
    expect(pushes.at(-1)?.push.kind).toBe("offline");
    expect(publisher.status().connection).toBe("off");
  });

  it("records nothing for a result already on screen at start, and stops sending while the feed is down", async () => {
    const { publisher, pushes, lists } = setup();
    await publisher.saveKey("k");
    publisher.onState(live(playing(["AAA", "BBB"], [3, 1], { state: "END", period: "BREAK" })), null);
    publisher.start();
    await settle();
    expect(kinds(pushes)).toEqual(["state"]);
    expect(lists.lists[0].games).toHaveLength(0);

    publisher.onState(live(playing(["AAA", "BBB"], [3, 2]), "error"), null);
    await settle();
    expect(pushes).toHaveLength(1);
  });

  it("sends a list's results and deletions on demand without Publish, and resends everything when asked", async () => {
    const { publisher, pushes, lists } = setup();
    await publisher.saveKey("k");
    publisher.onState(live(playing(["AAA", "BBB"])), null);
    publisher.onState(live(playing(["AAA", "BBB"], [3, 1], { state: "END", period: "BREAK" })), null);
    lists.lists[0].deletedResults.push({ matchId: "old", deletedAt: "t" });

    expect(await publisher.sendResults("day1", false)).toEqual({ sent: 2 });
    expect(kinds(pushes)).toEqual(["result", "result-deleted"]);
    expect(publisher.status()).toMatchObject({ publishing: false, unsentResults: 0 });
    expect(await publisher.sendResults("day1", false)).toEqual({ sent: 0 });
    expect(await publisher.sendResults("day1", true)).toEqual({ sent: 1 });
    await expect(publisher.sendResults("other", false)).rejects.toThrow(/another malaysiapb.com event/);
  });

  it("keeps a result unsent and reports the error when the site cannot be reached", async () => {
    const { publisher } = setup(() => {
      throw new Error("offline");
    });
    await publisher.saveKey("k");
    publisher.saveUrl("https://example.test");
    publisher.onState(live(playing(["AAA", "BBB"])), null);
    publisher.start();
    publisher.onState(live(playing(["AAA", "BBB"], [2, 2], { state: "END", period: "BREAK" })), null);
    await settle();
    expect(publisher.status()).toMatchObject({ connection: "error", unsentResults: 1 });
    expect(publisher.status().lastError).toMatch(/Can't reach example.test/);
    publisher.stop();
    publisher.dispose();
  });
});
