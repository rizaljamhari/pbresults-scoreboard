import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  CREW_SNAPSHOT_FORMAT,
  LOCAL_SETTING_KEYS,
  crewSnapshotDocumentSchema,
  mergeCrewMatchLists,
  mergeCrewSettings,
  mergeCrewTeams,
  type CrewSnapshotDocument,
  type CrewStatus
} from "../shared/crew.js";
import { runtimeBuild } from "./buildInfo.js";
import { writeSecretFile } from "./remoteAccessSecrets.js";
import {
  commitAppData,
  getMatchListsState,
  getOperationsState,
  getSettings,
  listTeamRecords,
  listThemes,
  readAssetFiles,
  type DecodedAsset
} from "./storage.js";

/**
 * Crew sync through malaysiapb.com. The master pushes a snapshot of its setup (Push to nodes); a follower pulls the
 * latest one, sees what it changes, and applies it after a safety backup. Asset files travel by SHA-256, so only new
 * ones are uploaded or downloaded.
 */

const JSON_TIMEOUT_MS = 20_000;
const FILE_TIMEOUT_MS = 5 * 60_000;

/** Stored in secrets/ like the push keys: the node key never reaches exports or backups. */
const crewFileSchema = z.object({
  version: z.literal(1),
  protection: z.literal("none"),
  key: z.string().min(1),
  crewName: z.string().nullable().default(null),
  role: z.enum(["master", "follower"]).nullable().default(null),
  localVersion: z.number().nullable().default(null),
  localAt: z.string().nullable().default(null),
  unlocked: z.boolean().default(false),
  updatedAt: z.string()
});
type CrewConfig = z.infer<typeof crewFileSchema>;

export const crewKeyInputSchema = z.object({
  key: z.string().trim().min(1, "Paste the node key from the crew's page on malaysiapb.com.").max(500)
});

const meSchema = z.object({
  crew: z.object({ id: z.string(), name: z.string() }),
  role: z.enum(["master", "follower"]),
  latest: z.object({ version: z.number(), pushedAt: z.string(), rollbackOf: z.number().nullable().default(null) }).nullable()
});
const latestSchema = z.object({
  version: z.number(),
  pushedAt: z.string(),
  rollbackOf: z.number().nullable().default(null),
  files: z.array(z.object({ sha256: z.string(), size: z.number(), contentType: z.string() })),
  document: z.unknown()
});

export class CrewError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400
  ) {
    super(message);
  }
}

type Pending = { version: number; pushedAt: string; document: CrewSnapshotDocument; changes: string[]; kept: string[] };

type Options = {
  filePath: string;
  cacheDir: string;
  siteUrl: () => string;
  /** A match clock is running on this machine's deck. */
  clockRunning: () => boolean;
  /** Runs the task after a safety backup of this machine's data. */
  afterBackup: <T>(task: () => Promise<T>) => Promise<T>;
  /** Everything was replaced: reload what depends on it. */
  onApplied: () => void;
  onChange: () => void;
  fetch?: typeof fetch;
};

export class CrewSync {
  private config: CrewConfig | null;
  private latest: CrewStatus["latest"] = null;
  private busy: string | null = null;
  private progress: CrewStatus["progress"] = null;
  private pending: Pending | null = null;
  private lastError: string | null = null;

  constructor(private readonly options: Options) {
    this.config = readCrewConfig(options.filePath);
  }

  status(): CrewStatus {
    const config = this.config;
    return {
      configured: Boolean(config),
      keyHint: config ? config.key.slice(-4) : null,
      crewName: config?.crewName ?? null,
      role: config?.role ?? null,
      latest: this.latest,
      localVersion: config?.localVersion ?? null,
      localAt: config?.localAt ?? null,
      locked: this.locked(),
      busy: this.busy,
      progress: this.progress,
      pending: this.pending ? { version: this.pending.version, changes: this.pending.changes, kept: this.pending.kept } : null,
      lastError: this.lastError
    };
  }

  /** A follower's setup is read-only until unlocked; the next pull locks it again. */
  locked() {
    return this.config?.role === "follower" && !this.config.unlocked;
  }

  /** Saves a node key after the site confirms it, with the crew and role it belongs to. */
  async saveKey(key: string) {
    return this.task("Checking the key", async () => {
      const me = await this.me(key);
      const same = this.config?.key === key;
      this.save({
        version: 1,
        protection: "none",
        key,
        crewName: me.crew.name,
        role: me.role,
        localVersion: same ? (this.config?.localVersion ?? null) : null,
        localAt: same ? (this.config?.localAt ?? null) : null,
        unlocked: false,
        updatedAt: new Date().toISOString()
      });
      this.latest = me.latest;
    });
  }

  removeKey() {
    this.config = null;
    this.latest = null;
    this.pending = null;
    fs.rmSync(this.options.filePath, { force: true });
    this.emit();
  }

  /** Asks the site for this key's crew, role and latest version. */
  async refresh() {
    return this.task("Checking malaysiapb.com", async () => {
      const config = this.requireConfig();
      const me = await this.me(config.key);
      this.latest = me.latest;
      if (me.role !== config.role || me.crew.name !== config.crewName) this.save({ ...config, role: me.role, crewName: me.crew.name });
    });
  }

  setUnlocked(unlocked: boolean) {
    const config = this.requireConfig();
    if (config.role !== "follower") throw new CrewError("Only a follower is locked.");
    this.save({ ...config, unlocked });
    this.emit();
  }

  /** Master: uploads the asset files the site lacks, then the snapshot document. */
  async push() {
    return this.task("Pushing to nodes", async () => {
      const config = this.requireConfig();
      if (config.role !== "master") throw new CrewError("Only the master pushes. This machine's key is a follower key.", 403);
      const files = uniqueBy(await readAssetFiles(), (file) => file.sha256);
      const document = buildSnapshotDocument(files);
      const listed = files.map((file) => ({ sha256: file.sha256, size: file.size, contentType: file.asset.mimeType }));
      const { missing } = z
        .object({ missing: z.array(z.string()) })
        .parse(await this.json(config.key, "POST", "/api/crew/files/missing", { hashes: listed.map((file) => file.sha256) }));
      const upload = async (hashes: string[]) => {
        const wanted = files.filter((file) => hashes.includes(file.sha256));
        this.progress = { done: 0, total: wanted.reduce((sum, file) => sum + file.size, 0) };
        for (const file of wanted) {
          await this.request(config.key, "PUT", `/api/crew/files/${file.sha256}`, {
            body: await fsp.readFile(file.filePath),
            contentType: file.asset.mimeType,
            timeout: FILE_TIMEOUT_MS
          });
          this.progress = { done: this.progress!.done + file.size, total: this.progress!.total };
          this.emit();
        }
      };
      await upload(missing);
      let response = await this.request(config.key, "POST", "/api/crew/snapshots", { json: { files: listed, document }, allow: [409] });
      if (response.status === 409) {
        // The site lost a file since we asked (e.g. a cleanup): send those and try once more.
        await upload(z.object({ missing: z.array(z.string()) }).parse(await response.json()).missing);
        response = await this.request(config.key, "POST", "/api/crew/snapshots", { json: { files: listed, document } });
      }
      const pushed = z.object({ version: z.number(), pushedAt: z.string() }).parse(await response.json());
      this.save({ ...config, localVersion: pushed.version, localAt: pushed.pushedAt });
      this.latest = { version: pushed.version, pushedAt: pushed.pushedAt, rollbackOf: null };
    });
  }

  /** Follower: downloads the latest snapshot and the files this machine lacks, then holds it for a preview. */
  async pull() {
    return this.task("Pulling from the master", async () => {
      const config = this.requireConfig();
      const latest = latestSchema.parse(await this.json(config.key, "GET", "/api/crew/snapshots/latest"));
      const parsed = crewSnapshotDocumentSchema.safeParse(latest.document);
      if (!parsed.success) throw new CrewError("The master's snapshot is from a newer scoreboard version. Update this machine first.");
      const document = parsed.data;
      this.latest = { version: latest.version, pushedAt: latest.pushedAt, rollbackOf: latest.rollbackOf };
      const have = new Set((await readAssetFiles()).map((file) => file.sha256));
      await fsp.mkdir(this.options.cacheDir, { recursive: true });
      const needed = latest.files.filter((file) => !have.has(file.sha256) && !fs.existsSync(this.cachePath(file.sha256)));
      this.progress = { done: 0, total: needed.reduce((sum, file) => sum + file.size, 0) };
      for (const file of needed) {
        const response = await this.request(config.key, "GET", `/api/crew/files/${file.sha256}`, { timeout: FILE_TIMEOUT_MS });
        const buffer = Buffer.from(await response.arrayBuffer());
        if (sha256(buffer) !== file.sha256) throw new CrewError("A downloaded file was damaged on the way. Pull again.");
        const target = this.cachePath(file.sha256);
        await fsp.writeFile(`${target}.part`, buffer);
        await fsp.rename(`${target}.part`, target);
        this.progress = { done: this.progress.done + file.size, total: this.progress.total };
        this.emit();
      }
      const local = getMatchListsState();
      const { kept } = mergeCrewMatchLists(local, document.matchLists);
      this.pending = {
        version: latest.version,
        pushedAt: latest.pushedAt,
        document,
        changes: [
          count(document.themes.length, "theme"),
          count(document.teams.length, "team"),
          count(document.assets.length, "image or file", "images and files"),
          count(document.matchLists.length, "match list"),
          "settings (except this machine's own)"
        ],
        kept
      };
    });
  }

  /** Follower: replaces this machine's setup with the pulled snapshot, keeping its own results and tablet links. */
  async apply(force: boolean) {
    const pending = this.pending;
    if (!pending) throw new CrewError("Pull from the master first.");
    if (this.options.clockRunning() && !force) {
      throw new CrewError("A match clock is running. Apply in a break, or choose Apply anyway.", 409);
    }
    return this.task("Applying the master's setup", async () => {
      const config = this.requireConfig();
      const { document } = pending;
      const local = new Map((await readAssetFiles()).map((file) => [file.sha256, file.filePath]));
      // shortcut: every asset is read into memory, like a backup restore; stream from disk if crews outgrow that.
      const assets: DecodedAsset[] = [];
      for (const item of document.assets) {
        const source = local.get(item.sha256) ?? this.cachePath(item.sha256);
        assets.push({ asset: item.asset, fileName: item.fileName, buffer: await fsp.readFile(source) });
      }
      const operations = getOperationsState();
      await this.options.afterBackup(() =>
        commitAppData({
          settings: mergeCrewSettings(getSettings(), document.settings),
          themes: document.themes,
          teams: mergeCrewTeams(document.teams, listTeamRecords()),
          operations: { ...operations, matchLists: mergeCrewMatchLists(operations.matchLists, document.matchLists).state },
          assets
        })
      );
      this.save({ ...config, localVersion: pending.version, localAt: pending.pushedAt, unlocked: false });
      this.pending = null;
      await fsp.rm(this.options.cacheDir, { recursive: true, force: true });
      this.options.onApplied();
    });
  }

  discardPending() {
    this.pending = null;
    this.emit();
  }

  private async me(key: string) {
    return meSchema.parse(await this.json(key, "GET", "/api/crew/me"));
  }

  private async json(key: string, method: string, route: string, body?: unknown) {
    return (await this.request(key, method, route, body === undefined ? {} : { json: body })).json();
  }

  private async request(
    key: string,
    method: string,
    route: string,
    options: { json?: unknown; body?: Buffer; contentType?: string; timeout?: number; allow?: number[] }
  ) {
    const url = this.options.siteUrl();
    const headers: Record<string, string> = { authorization: `Bearer ${key}` };
    if (options.json !== undefined) headers["content-type"] = "application/json";
    if (options.contentType) headers["content-type"] = options.contentType;
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${url}${route}`, {
        method,
        headers,
        body: options.json !== undefined ? JSON.stringify(options.json) : options.body && new Uint8Array(options.body),
        signal: AbortSignal.timeout(options.timeout ?? JSON_TIMEOUT_MS)
      });
    } catch {
      throw new CrewError(`Can't reach ${new URL(url).host}. Check the internet connection.`, 502);
    }
    if (response.ok || options.allow?.includes(response.status)) return response;
    if (response.status === 401) throw new CrewError("malaysiapb.com refused the node key. It may have been revoked; check the crew's page.", 502);
    if (response.status === 403) throw new CrewError("This node key cannot do that: only the master's key pushes.", 502);
    if (response.status === 404 && route.endsWith("/latest")) throw new CrewError("The master has not pushed anything yet.", 404);
    if (response.status === 413) throw new CrewError("Too large for malaysiapb.com: the crew's storage or a file is over the limit.", 502);
    throw new CrewError(`malaysiapb.com answered ${response.status}.`, 502);
  }

  /** One crew action at a time; its error is kept for the status line and thrown to the caller. */
  private async task(label: string, run: () => Promise<void>) {
    if (this.busy) throw new CrewError(`Wait: ${this.busy.toLowerCase()}.`, 409);
    this.busy = label;
    this.lastError = null;
    this.emit();
    try {
      await run();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.busy = null;
      this.progress = null;
      this.emit();
    }
    return this.status();
  }

  private requireConfig() {
    if (!this.config) throw new CrewError("Paste a node key first.");
    return this.config;
  }

  private save(config: CrewConfig) {
    writeSecretFile(this.options.filePath, JSON.stringify({ ...config, updatedAt: new Date().toISOString() }, null, 2));
    this.config = config;
  }

  private cachePath(hash: string) {
    return path.join(this.options.cacheDir, hash);
  }

  private emit() {
    this.options.onChange();
  }
}

export function readCrewConfig(filePath: string): CrewConfig | null {
  try {
    const parsed = crewFileSchema.safeParse(JSON.parse(fs.readFileSync(filePath, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** This machine's setup as a snapshot document, without its own per-machine settings. */
export function buildSnapshotDocument(files: Array<{ asset: DecodedAsset["asset"]; fileName: string; sha256: string }>): CrewSnapshotDocument {
  const settings: Record<string, unknown> = { ...getSettings() };
  for (const key of LOCAL_SETTING_KEYS) delete settings[key];
  return crewSnapshotDocumentSchema.parse({
    format: CREW_SNAPSHOT_FORMAT,
    version: 1,
    appVersion: runtimeBuild.info.appVersion,
    settings,
    themes: listThemes(),
    teams: listTeamRecords(),
    assets: files.map((file) => ({ asset: file.asset, fileName: file.fileName, sha256: file.sha256 })),
    matchLists: getMatchListsState().lists.filter((list) => !list.onlyHere)
  });
}

function sha256(buffer: Buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function uniqueBy<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(key(item)) && Boolean(seen.add(key(item))));
}

function count(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Setup changes a locked follower refuses (the master manages them): themes, teams, assets and match list setup.
 * Operations stay open: scoring, results, the active list and linking a tablet name to a team. Settings are checked in
 * their own route, since a follower may still change its per-machine ones.
 */
export function isLockedSetupRoute(method: string, url: string) {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  const route = url.split("?")[0];
  if (/^\/api\/(themes|assets)(\/|$)/.test(route)) return true;
  if (/^\/api\/teams(\/|$)/.test(route)) return route !== "/api/teams/match-test";
  if (/^\/api\/match-lists(\/|$)/.test(route)) {
    return !(route === "/api/match-lists/active" || /\/games\/[^/]+\/result$/.test(route) || /\/team-mapping$/.test(route));
  }
  return false;
}

/** True when the new settings change something the master manages. */
export function changesSharedSettings(current: Record<string, unknown>, next: Record<string, unknown>) {
  const own = new Set<string>(LOCAL_SETTING_KEYS);
  return Object.keys({ ...current, ...next }).some((key) => !own.has(key) && JSON.stringify(current[key]) !== JSON.stringify(next[key]));
}
