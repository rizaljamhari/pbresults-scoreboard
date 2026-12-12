import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchListSchema, scheduledGameSchema } from "../shared/matchList";

let tempRoot = "";
let dataDir = "";
let storage: typeof import("./storage");
let crew: typeof import("./crewSync");
let lists: typeof import("./matchLists");

const at = "2026-12-12T10:00:00.000Z";

/** An in-memory malaysiapb.com crew API: one master key and one follower key. */
function fakeSite() {
  const files = new Map<string, Buffer>();
  const snapshots: Array<{ version: number; pushedAt: string; files: unknown[]; document: unknown }> = [];
  const roles: Record<string, "master" | "follower"> = { "mpbn_master": "master", "mpbn_follower": "follower" };
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const role = roles[String((init?.headers as Record<string, string>).authorization).replace("Bearer ", "")];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (!role) return json({ message: "unknown key" }, 401);
    const latest = snapshots.at(-1) ?? null;
    const route = `${init?.method ?? "GET"} ${url.pathname}`;
    if (route === "GET /api/crew/me") {
      return json({ crew: { id: "c1", name: "MPL crew" }, role, latest: latest && { version: latest.version, pushedAt: latest.pushedAt, rollbackOf: null } });
    }
    if (route === "POST /api/crew/files/missing") {
      const { hashes } = JSON.parse(String(init!.body)) as { hashes: string[] };
      return json({ missing: hashes.filter((hash) => !files.has(hash)) });
    }
    if (route.startsWith("PUT /api/crew/files/")) {
      const body = Buffer.from(init!.body as Uint8Array);
      if (createHash("sha256").update(body).digest("hex") !== url.pathname.split("/").pop()) return json({}, 400);
      files.set(url.pathname.split("/").pop()!, body);
      return json({}, 201);
    }
    if (route === "POST /api/crew/snapshots") {
      if (role !== "master") return json({}, 403);
      const body = JSON.parse(String(init!.body)) as { files: Array<{ sha256: string }>; document: unknown };
      const missing = body.files.filter((file) => !files.has(file.sha256)).map((file) => file.sha256);
      if (missing.length) return json({ missing }, 409);
      snapshots.push({ version: snapshots.length + 1, pushedAt: at, ...body });
      return json({ version: snapshots.length, pushedAt: at }, 201);
    }
    if (route === "GET /api/crew/snapshots/latest") return latest ? json({ ...latest, rollbackOf: null }) : json({}, 404);
    if (route.startsWith("GET /api/crew/files/")) {
      const file = files.get(url.pathname.split("/").pop()!);
      return file ? new Response(new Uint8Array(file)) : json({}, 404);
    }
    return json({}, 404);
  });
  return { fetch, files, snapshots };
}

function makeCrew(site: ReturnType<typeof fakeSite>, clockRunning = false) {
  return new crew.CrewSync({
    filePath: path.join(tempRoot, "secrets", "crew.json"),
    cacheDir: path.join(tempRoot, "crew-cache"),
    siteUrl: () => "https://malaysiapb.test",
    clockRunning: () => clockRunning,
    afterBackup: (task) => task(),
    onApplied: () => undefined,
    onChange: () => undefined,
    fetch: site.fetch as unknown as typeof fetch
  });
}

function game(id: string, matchId?: string) {
  return scheduledGameSchema.parse({
    id,
    gameId: 1,
    kind: "game",
    home: { label: "ALPHA", teamId: null, name: "" },
    away: { label: "BRAVO", teamId: null, name: "" },
    result: matchId ? { matchId, home: 2, away: 1, endedAt: at } : null
  });
}

function setLists(listsIn: Array<{ id: string; games: ReturnType<typeof game>[] }>, activeListId: string | null) {
  storage.saveMatchListsState({
    activeListId,
    lists: listsIn.map((item) => matchListSchema.parse({ ...item, name: `List ${item.id}`, createdAt: at, updatedAt: at }))
  });
}

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pbresults-crew-"));
  dataDir = path.join(tempRoot, "data");
  process.env.APP_ROOT_DIR = tempRoot;
  process.env.APP_DATA_DIR = dataDir;
  process.env.APP_UPLOADS_DIR = path.join(dataDir, "uploads");
  vi.resetModules();
  storage = await import("./storage");
  crew = await import("./crewSync");
  lists = await import("./matchLists");
});

beforeEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(dataDir, "uploads"), { recursive: true });
});

afterAll(() => {
  delete process.env.APP_ROOT_DIR;
  delete process.env.APP_DATA_DIR;
  delete process.env.APP_UPLOADS_DIR;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("crew sync", () => {
  it("pushes the master's setup and applies it on a follower, keeping the follower's own results and settings", async () => {
    const site = fakeSite();
    // The master: a team with a logo, a list with one game played.
    const team = storage.createTeamRecord({ canonicalName: "Alpha" });
    const logo = await sharp({ create: { width: 4, height: 4, channels: 4, background: "#f00" } }).png().toBuffer();
    await storage.attachTeamLogo(team.id, logo, "alpha.png", "image/png");
    storage.updateSettings({ ...storage.getSettings(), upstreamBaseUrl: "http://master.local" });
    setLists([{ id: "day1", games: [game("g1", "m-master"), game("g2")] }], "day1");

    const master = makeCrew(site);
    await master.saveKey("mpbn_master");
    await master.push();
    expect(site.snapshots).toHaveLength(1);
    const masterAssets = (await storage.readAssetFiles()).length;
    expect(site.files.size).toBe(masterAssets);
    expect(master.status()).toMatchObject({ role: "master", crewName: "MPL crew", localVersion: 1 });
    // A second push sends no file again.
    site.fetch.mockClear();
    await master.push();
    expect(site.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);

    // The follower: empty but for its own result, its own feed address and a tablet name it linked.
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.mkdirSync(path.join(dataDir, "uploads"), { recursive: true });
    const own = storage.createTeamRecord({ canonicalName: "Alpha" });
    storage.saveTeamRecord({ ...own, id: team.id, liveMatchNames: ["ALPHA F2"] });
    storage.updateSettings({ ...storage.getSettings(), upstreamBaseUrl: "http://field2.local" });
    setLists([{ id: "day1", games: [game("g1"), game("g2", "m-follower")] }], "day1");

    const follower = makeCrew(site);
    await follower.saveKey("mpbn_follower");
    expect(follower.locked()).toBe(true);
    await expect(follower.push()).rejects.toThrow(/Only the master/);
    await follower.pull();
    expect(follower.status().pending).toMatchObject({ version: 2 });
    await follower.apply(false);

    expect(storage.getSettings().upstreamBaseUrl).toBe("http://field2.local");
    const teams = storage.listTeamRecords();
    expect(teams.map((item) => [item.id, item.liveMatchNames.includes("ALPHA F2")])).toEqual([[team.id, true]]);
    expect(await storage.readAssetFiles()).toHaveLength(masterAssets);
    expect(fs.existsSync(path.join(tempRoot, "crew-cache"))).toBe(false);
    const day1 = storage.getMatchListsState().lists[0];
    expect(day1.games.map((item) => item.result?.matchId ?? null)).toEqual(["m-master", "m-follower"]);
    expect(follower.status()).toMatchObject({ localVersion: 2, locked: true, pending: null });
  });

  it("waits for a break unless forced", async () => {
    const site = fakeSite();
    const master = makeCrew(site);
    await master.saveKey("mpbn_master");
    await master.push();
    const follower = makeCrew(site, true);
    await follower.saveKey("mpbn_follower");
    await follower.pull();
    await expect(follower.apply(false)).rejects.toThrow(/clock is running/);
    await follower.apply(true);
    expect(follower.status().pending).toBeNull();
  });

  it("says when the key is refused", async () => {
    await expect(makeCrew(fakeSite()).saveKey("mpbn_unknown")).rejects.toThrow(/refused the node key/);
  });
});

describe("follower lock", () => {
  it("refuses setup changes but not operations", () => {
    const locked = (method: string, url: string) => crew.isLockedSetupRoute(method, url);
    expect(locked("PUT", "/api/themes/abc")).toBe(true);
    expect(locked("POST", "/api/teams")).toBe(true);
    expect(locked("POST", "/api/assets?x=1")).toBe(true);
    expect(locked("PUT", "/api/match-lists/day1")).toBe(true);
    expect(locked("POST", "/api/match-lists/import")).toBe(true);
    expect(locked("GET", "/api/themes")).toBe(false);
    expect(locked("POST", "/api/teams/match-test")).toBe(false);
    expect(locked("PUT", "/api/match-lists/active")).toBe(false);
    expect(locked("PUT", "/api/match-lists/day1/games/g1/result")).toBe(false);
    expect(locked("POST", "/api/match-lists/day1/team-mapping")).toBe(false);
    expect(locked("POST", "/api/manual/action")).toBe(false);
  });

  it("lets a follower change only its own settings", () => {
    const current = { upstreamBaseUrl: "a", publishedThemeId: "t1" };
    expect(crew.changesSharedSettings(current, { ...current, upstreamBaseUrl: "b" })).toBe(false);
    expect(crew.changesSharedSettings(current, { ...current, publishedThemeId: "t2" })).toBe(true);
  });
});

describe("results read back from the site", () => {
  it("puts each result on its game, else adds it, and never twice", () => {
    setLists([{ id: "day1", games: [game("g1"), game("g2")] }], "day1");
    const result = (matchId: string, gameId: string | null) => ({
      matchId,
      gameId,
      left: { name: "ALPHA", tabletName: "ALPHA", score: 4 },
      right: { name: "BRAVO", tabletName: "BRAVO", score: 0 },
      endedAt: at
    });
    const first = lists.mergeSiteResults("day1", [result("m1", "g2"), result("m2", "elsewhere")], []);
    expect(first.added).toBe(2);
    expect(first.list.games.map((item) => [item.id, item.result?.matchId ?? null])).toEqual([
      ["g1", null],
      ["g2", "m1"],
      [first.list.games[2].id, "m2"]
    ]);
    expect(first.list.games[1].result?.syncedAs).toBeTruthy();
    expect(lists.mergeSiteResults("day1", [result("m1", "g2")], []).added).toBe(0);
  });
});
