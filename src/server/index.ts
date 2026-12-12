import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import compress from "@fastify/compress";
import { z } from "zod";
import { applyConsoleTitle } from "./consoleTitle.js";
import { livePoller } from "./livePoller.js";
import { operatorTextRuntime } from "./operatorTextRuntime.js";
import { aiAssistantSecretPath, clientDistDir, crewCacheDir, crewSecretPath, logsDir, remoteAccessSecretPath, uploadsDir, websiteSecretPath } from "./runtimePaths.js";
import { CrewError, CrewSync, changesSharedSettings, crewKeyInputSchema, isLockedSetupRoute } from "./crewSync.js";
import { WebsitePublisher, websiteKeyInputSchema, websiteUrlInputSchema } from "./websitePublisher.js";
import { forgetSyncedResults, markDeletionSynced, markResultSynced, markScheduleSynced, mergeSiteResults, recordFinishedMatch, setListEvent } from "./matchLists.js";
import { registerAiRoutes } from "./ai/aiRoutes.js";
import { createAiSettingsStore } from "./ai/aiSettings.js";
import { createChatgptAuth } from "./ai/chatgptAuth.js";
import {
  backfillVisibleContentMetadata,
  clearAllOperatorTextOverrides,
  clearOperatorTextOverride,
  createTeamRecord,
  deleteTheme,
  setThemeArchived,
  addThemeVersion,
  deleteThemeVersion,
  deleteTeamRecord,
  exportAppPackage,
  exportTeamRegistryPackage,
  exportThemePackage,
  getMatchListsState,
  getOperationsState,
  getOperatorTextState,
  getScoreboardState,
  getManualMatchState,
  saveManualMatchState,
  getSettings,
  getTheme,
  getTeamRecord,
  importTeamRegistryPackage,
  importThemePackage,
  listTeamRecords,
  listAssets,
  getUploadVersion,
  listThemes,
  matchTeamInput,
  publishTheme,
  rememberTeamLiveMatchName,
  saveTeamRecord,
  saveOperatorTextOverride,
  setScoreboardVisible,
  saveTeamResolutionOverride,
  saveTheme,
  updateSettings,
  createThemeFromClone,
  clearTeamResolutionOverride
} from "./storage.js";
import { settingsSchema, teamRecordSchema, teamRegistryExportSchema, themeExportSchema, themeSchema } from "../shared/theme.js";
import {
  updateDownloadRequestSchema,
  updateInstallRequestSchema,
  updateRollbackRequestSchema,
  updateSkipRequestSchema
} from "../shared/update.js";
import { runtimeBuild } from "./buildInfo.js";
import { getHealthStatus, runStartupHealthProbe } from "./health.js";
import { UpdateFailure, updateService } from "./updateService.js";
import { AppEventHub } from "./appEventHub.js";
import { registerAppEventRoutes } from "./appEventRoutes.js";
import { OverlayRegistry } from "./overlayRegistry.js";
import { LiveGate } from "./liveGate.js";
import { RehearsalRefusedError, RehearsalRunner } from "./rehearsalRunner.js";
import { behindThreshold, overlayReportSchema } from "../shared/overlayHealth.js";
import { pitsideCueSchema } from "../shared/appEvents.js";
import { fieldView, type MatchListsState } from "../shared/matchList.js";
import { scoreboardVisibilityRequestSchema } from "../shared/scoreboard.js";
import { manualMatchActionSchema } from "../shared/manualMatch.js";
import { ManualActionError, ManualMatchEngine } from "./manualMatch.js";
import { registerAssetRoutes } from "./assetRoutes.js";
import { registerMatchListRoutes } from "./matchListRoutes.js";
import { BackupFailure, backupService } from "./backupService.js";
import { createFileSecretStore } from "./remoteAccessSecrets.js";
import { RemoteAccessService } from "./remoteAccessService.js";
import { createNgrokProvider } from "./ngrokRemoteAccessProvider.js";
import { createLifecycleLog } from "./remoteAccessLog.js";
import { registerRemoteAccessRoutes } from "./remoteAccessRoutes.js";
import { isOnsiteManagementRequest, isRemoteRequest, registerRemoteRequestBoundary, RemoteSessionMarkers } from "./remoteRequestSecurity.js";

const app = Fastify({
  logger: {
    // Request logs carry no headers or bodies today; this keeps it so if that ever changes.
    redact: {
      paths: [
        "req.headers.authorization",
        'req.headers["x-pbresults-remote-session"]',
        "headers.authorization",
        'headers["x-pbresults-remote-session"]',
        "*.authtoken",
        "*.password",
        "*.credentials"
      ],
      censor: "[redacted]"
    }
  },
  bodyLimit: 200 * 1024 * 1024
});

const port = Number(process.env.PORT ?? 3000);
const remoteSessionMarkers = new RemoteSessionMarkers();
const openStreams = new Set<import("node:http").ServerResponse>();
const appEventHub = new AppEventHub({
  logger: {
    warn(message, details) {
      app.log.warn(details ?? {}, message);
    }
  }
});
const remoteAccess = new RemoteAccessService({
  store: createFileSecretStore({ filePath: remoteAccessSecretPath }),
  provider: createNgrokProvider(),
  markers: remoteSessionMarkers,
  port,
  appVersion: runtimeBuild.info.appVersion,
  onChange: () => appEventHub.publish("remote-access.changed"),
  log: createLifecycleLog(path.join(logsDir, "remote-access.log"))
});
// Manual scoring: the operator runs the match by hand when the event has no PBResults feed.
const manualMatch = new ManualMatchEngine({
  load: getManualMatchState,
  save: saveManualMatchState,
  getTeams: listTeamRecords,
  getSettings,
  // This field's games only, so Next match never loads another field's game. Called on actions, after start-up.
  getMatchLists: (): MatchListsState => {
    const state = getMatchListsState();
    const field: string | null = websitePublisher.field();
    return { ...state, lists: state.lists.map((list) => fieldView(list, field)) };
  },
  onMatchChange: (view) => appEventHub.publishManualMatchState(view)
});
const manualScoring = () => getSettings().liveSource === "manual";
/** The active score source's state: the PBResults feed or manual scoring. */
const sourceState = () => (manualScoring() ? manualMatch.getState() : livePoller.getState().normalized);
// What the overlay and admin see: the active source, or rehearsal frames while a rehearsal runs.
const liveGate = new LiveGate(sourceState, (state) => appEventHub.publishLiveState(state));
const rehearsal = new RehearsalRunner({
  gate: liveGate,
  getFeedState: sourceState,
  getContext: () => {
    const publishedId = getSettings().publishedThemeId;
    const theme = publishedId ? getTheme(publishedId) : null;
    return theme ? { theme, teams: listTeamRecords(), assets: listAssets() } : null;
  },
  onChange: (status) => appEventHub.publishRehearsalState(status)
});
// Live scores on malaysiapb.com: the real source only, never rehearsal frames.
const websitePublisher = new WebsitePublisher({
  filePath: websiteSecretPath,
  getTeams: listTeamRecords,
  getLists: getMatchListsState,
  onFinished: (match) => {
    const list = recordFinishedMatch(match);
    appEventHub.publish("match-lists.changed", [list.id]);
  },
  markSynced: (listId, gameId, sentAs, stillCurrent) => {
    markResultSynced(listId, gameId, sentAs, stillCurrent);
    appEventHub.publish("match-lists.changed", [listId]);
  },
  markDeletionSynced: (listId, matchId) => {
    markDeletionSynced(listId, matchId);
    appEventHub.publish("match-lists.changed", [listId]);
  },
  markScheduleSynced: (listId, hash) => {
    markScheduleSynced(listId, hash);
    appEventHub.publish("match-lists.changed", [listId]);
  },
  forgetSynced: (listId) => {
    forgetSyncedResults(listId);
    appEventHub.publish("match-lists.changed", [listId]);
  },
  onChange: () => appEventHub.publish("website.changed"),
  setListEvent: (listId, eventId) => {
    setListEvent(listId, eventId);
    appEventHub.publish("match-lists.changed", [listId]);
  },
  sendsSchedules: (): boolean => crewSync.status().role !== "follower",
  loadedRow: () => (manualScoring() ? (manualMatch.getView().schedule?.gameKey ?? null) : null)
});
// Crew sync through malaysiapb.com: the master pushes its setup, followers pull it.
const crewSync = new CrewSync({
  filePath: crewSecretPath,
  cacheDir: crewCacheDir,
  siteUrl: (): string => websitePublisher.status().url,
  clockRunning: () => {
    const live = sourceState();
    return live.sourceStatus === "ok" && (live.gameTimer.state === 2 || live.secondGameTimer?.state === 2);
  },
  afterBackup: (task) => backupService.runAfterSafetyBackup(task),
  onApplied: () => {
    publishFullRestore();
    websitePublisher.listsChanged();
  },
  onChange: () => appEventHub.publish("crew.changed")
});
const unsubscribeLiveEventBridge = livePoller.subscribe(({ normalized, raw }) => {
  if (manualScoring()) return;
  liveGate.feedChanged(normalized);
  rehearsal.onFeed(normalized);
  websitePublisher.onState(normalized, raw);
});
const unsubscribeManualEventBridge = manualMatch.subscribe((state) => {
  if (!manualScoring()) return;
  liveGate.feedChanged(state);
  rehearsal.onFeed(state);
  websitePublisher.onState(state, null);
});
/** After the score source may have changed: run the right one and put its state on screen. */
function reconfigureLiveSource() {
  livePoller.reconfigure();
  manualMatch.setActive(manualScoring());
  liveGate.feedChanged(sourceState());
  websitePublisher.onState(sourceState(), manualScoring() ? null : livePoller.getState().raw);
}
const unsubscribeOperatorTextEventBridge = operatorTextRuntime.subscribe((state) => {
  appEventHub.publishOperatorTextState(state);
});
backupService.onChange(() => appEventHub.publish("backups.changed"));
const overlayRegistry = new OverlayRegistry({
  getServerView: () => {
    const settings = getSettings();
    const published = settings.publishedThemeId ? getTheme(settings.publishedThemeId) : null;
    return {
      publishedThemeId: settings.publishedThemeId,
      publishedThemeUpdatedAt: published?.updatedAt ?? null,
      appVersion: runtimeBuild.info.appVersion,
      // Manual scoring publishes every second, like a feed polled each second.
      behindThresholdMs: behindThreshold(settings.liveSource === "manual" ? 1_000 : settings.pollIntervalMs)
    };
  },
  getServerLiveFetchedAt: () => liveGate.current().fetchedAt,
  getThemeName: (themeId) => getTheme(themeId)?.name ?? null,
  onChange: (state) => appEventHub.publishOverlayState(state)
});
overlayRegistry.startTicking();
let shuttingDown = false;
let visibleContentBackfillRunning = false;
let visibleContentBackfillRequested = false;

function scheduleVisibleContentBackfill() {
  visibleContentBackfillRequested = true;
  if (visibleContentBackfillRunning || shuttingDown) {
    return;
  }

  visibleContentBackfillRunning = true;
  void (async () => {
    try {
      while (visibleContentBackfillRequested && !shuttingDown) {
        visibleContentBackfillRequested = false;
        const startedAt = Date.now();
        const result = await backfillVisibleContentMetadata();
        app.log.info(
          {
            scanned: result.scanned,
            trimmed: result.trimmed,
            fullFrame: result.fullFrame,
            empty: result.empty,
            unsupported: result.unsupported,
            failed: result.failed,
            durationMs: Date.now() - startedAt
          },
          "Asset visible-content analysis completed"
        );
        if (result.changedAssetIds.length > 0) {
          appEventHub.publish("assets.changed", result.changedAssetIds);
        }
      }
    } catch (error) {
      app.log.warn({ error }, "Asset visible-content analysis failed");
    } finally {
      visibleContentBackfillRunning = false;
      if (visibleContentBackfillRequested && !shuttingDown) {
        scheduleVisibleContentBackfill();
      }
    }
  })();
}

/** The update coordinator gives the old server 20 seconds to exit; stay well inside that whatever hangs. */
const shutdownDeadlineMs = 10_000;

async function gracefulShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => process.exit(1), shutdownDeadlineMs).unref();
  // First: revoke remote access and close the tunnel, before the slower shutdown backup.
  await remoteAccess.shutdown().catch((error) => app.log.warn({ code: (error as { code?: string }).code }, "Remote access shutdown failed"));
  updateService.stop();
  unsubscribeLiveEventBridge();
  unsubscribeManualEventBridge();
  manualMatch.stop();
  unsubscribeOperatorTextEventBridge();
  livePoller.stop();
  await runShutdownBackup();
  overlayRegistry.stop();
  rehearsal.dispose();
  websitePublisher.dispose();
  appEventHub.close();
  for (const stream of openStreams) {
    if (!stream.destroyed) {
      stream.write("retry: 2000\n\n");
      stream.end();
    }
  }
  await app.close();
  // An ngrok session is a native handle that can keep the event loop alive; never rely on it draining.
  process.exit(0);
}

const shutdownBackupTimeoutMs = 3000;

/** Best effort: a closing console window gives the process only a few seconds, and the next startup backs up anyway. */
async function runShutdownBackup() {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), shutdownBackupTimeoutMs);
  });
  try {
    const outcome = await Promise.race([backupService.createBackup("shutdown", { skipIfUnchanged: true }), timeout]);
    if (outcome === "timeout") {
      app.log.warn("Shutdown backup did not finish in time");
    }
  } catch (error) {
    app.log.warn({ error }, "Shutdown backup failed");
  } finally {
    clearTimeout(timer);
  }
}

function sendBackupFailure(reply: FastifyReply, error: unknown) {
  if (error instanceof BackupFailure) {
    return reply.code(error.statusCode).send({ message: error.message });
  }
  return reply.code(400).send({ message: error instanceof Error ? error.message : "Backup operation failed" });
}

function publishFullRestore() {
  manualMatch.reload();
  reconfigureLiveSource();
  appEventHub.publishManualMatchState(manualMatch.getView());
  operatorTextRuntime.emitCurrent();
  appEventHub.publish("settings.changed");
  appEventHub.publish("themes.changed");
  appEventHub.publish("assets.changed");
  appEventHub.publish("teams.changed");
  appEventHub.publish("match-lists.changed");
  scheduleVisibleContentBackfill();
}

const onsitePorts: ReadonlySet<number> = new Set([port]);
/** In development the Vite client proxies /api and rewrites Host, so its pages carry an Origin on another port. */
const devClientOrigins: ReadonlySet<string> = new Set(
  process.env.APP_CLIENT_PORT ? ["localhost", "127.0.0.1", "[::1]"].map((host) => `http://${host}:${Number(process.env.APP_CLIENT_PORT)}`) : []
);

function isOnsiteRequest(request: FastifyRequest) {
  return isOnsiteManagementRequest(request, onsitePorts);
}

function requireLocalUpdateRequest(request: FastifyRequest, reply: FastifyReply) {
  if (isOnsiteRequest(request)) return true;
  reply.code(403).send({
    code: "UPDATE_LOCAL_REQUEST_REQUIRED",
    message: "Software update controls are available only from the local computer."
  });
  return false;
}

/** Restoring replaces every setting, theme, team, and asset, so it stays with the scoreboard computer. */
function requireLocalRestoreRequest(request: FastifyRequest, reply: FastifyReply) {
  if (isOnsiteRequest(request)) return true;
  reply.code(403).send({ message: "Backups can be restored only on the scoreboard computer, from localhost." });
  return false;
}

function sendUpdateFailure(reply: FastifyReply, error: unknown) {
  if (error instanceof UpdateFailure) {
    return reply.code(error.statusCode).send({ code: error.code, message: error.message, retryable: error.retryable });
  }
  return reply.code(400).send({ message: error instanceof Error ? error.message : "Invalid update request" });
}

function findPreferredLanAddress() {
  const interfaces = os.networkInterfaces();
  const ipv4Candidates: string[] = [];

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (!entry || entry.family !== "IPv4" || entry.internal) {
        continue;
      }
      if (entry.address.startsWith("169.254.")) {
        continue;
      }
      ipv4Candidates.push(entry.address);
    }
  }

  const privateCandidate =
    ipv4Candidates.find((address) => address.startsWith("192.168.")) ??
    ipv4Candidates.find((address) => address.startsWith("10.")) ??
    ipv4Candidates.find((address) => {
      const match = /^172\.(\d+)\./.exec(address);
      if (!match) {
        return false;
      }
      const secondOctet = Number(match[1]);
      return secondOctet >= 16 && secondOctet <= 31;
    });

  return privateCandidate ?? ipv4Candidates[0] ?? null;
}

// First, so every route and hook after it sees requests already classified as local or remote.
registerRemoteRequestBoundary(app, { markers: remoteSessionMarkers, localOrigins: devClientOrigins });
// A follower's setup is the master's: refuse changes to it while locked.
app.addHook("preHandler", async (request, reply) => {
  if (crewSync.locked() && isLockedSetupRoute(request.method, request.url)) {
    return reply.code(423).send({ message: "The master manages this. Unlock this machine in Settings to change it here." });
  }
});
// Gzip only: much smaller pages and API replies (notably through the remote-access tunnel's quota) for little CPU.
// Images are already compressed and skipped; the hijacked event stream compresses itself, and only when remote.
await app.register(compress, { global: true, encodings: ["gzip"], threshold: 1024 });
await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
await app.register(fastifyStatic, {
  root: uploadsDir,
  prefix: "/uploads/"
});
// An upload's address carries its version (?v=, see shared/assetVersion), so a browser may keep that exact version
// for good and never ask again. Only when the version matches the file as it is now: "Revert to original" brings
// old bytes back under an old version, so a stale or missing ?v= keeps the usual check-every-time caching.
app.addHook("onSend", async (request, reply, payload) => {
  if ((reply.statusCode !== 200 && reply.statusCode !== 304) || !request.url.startsWith("/uploads/")) return payload;
  const url = new URL(request.url, "http://upload.local");
  const requested = url.searchParams.get("v");
  if (!requested) return payload;
  let fileName: string;
  try {
    fileName = decodeURIComponent(url.pathname.slice("/uploads/".length));
  } catch {
    return payload;
  }
  if (fileName.includes("/") || getUploadVersion(fileName) !== requested) return payload;
  reply.header("Cache-Control", "public, max-age=31536000, immutable");
  return payload;
});

livePoller.start();
manualMatch.setActive(manualScoring());
runStartupHealthProbe();

app.get("/api/health", async () => getHealthStatus());

app.get("/api/runtime-info", async () => {
  const preferredHost = findPreferredLanAddress();
  return {
    preferredHost,
    preferredOrigin: preferredHost ? `http://${preferredHost}:${port}` : null,
    appVersion: runtimeBuild.info.appVersion,
    releaseTag: runtimeBuild.info.releaseTag
  };
});

registerAppEventRoutes(app, {
  trackRemoteStream: (sessionId, close) => remoteAccess.trackRemoteStream(sessionId, close),
  hub: appEventHub,
  openStreams,
  getRuntime: () => ({
    appVersion: runtimeBuild.info.appVersion,
    releaseTag: runtimeBuild.info.releaseTag
  }),
  getLiveState: () => liveGate.current(),
  getOperatorTextState: () => operatorTextRuntime.getState(),
  overlays: overlayRegistry,
  getOverlayState: () => overlayRegistry.getState(),
  getRehearsalStatus: () => rehearsal.getStatus(),
  getScoreboardState: () => getScoreboardState(),
  getManualMatch: () => manualMatch.getView()
});

// Rehearsal: test cases on the real overlay before a show. Refused during a match; never saves anything.
app.get("/api/rehearsal", async () => rehearsal.getStatus());
app.post("/api/rehearsal/start", async (request, reply) => {
  const body = (request.body as { autoPlay?: unknown } | undefined) ?? {};
  try {
    return rehearsal.start({ autoPlay: body.autoPlay === true });
  } catch (error) {
    if (error instanceof RehearsalRefusedError) return reply.code(409).send({ message: error.message });
    throw error;
  }
});
app.post("/api/rehearsal/go", async (request, reply) => {
  const to = (request.body as { to?: unknown } | undefined)?.to;
  if (typeof to !== "string" || !to) return reply.code(400).send({ message: "to must be next, prev or a case id" });
  return rehearsal.go(to);
});
app.post("/api/rehearsal/mark", async (request, reply) => {
  const body = (request.body as { caseId?: unknown; result?: unknown; note?: unknown } | undefined) ?? {};
  if (typeof body.caseId !== "string" || (body.result !== "pass" && body.result !== "issue")) {
    return reply.code(400).send({ message: "caseId and result (pass or issue) are required" });
  }
  return rehearsal.mark(body.caseId, body.result, typeof body.note === "string" ? body.note : "");
});
app.post("/api/rehearsal/autoplay", async (request, reply) => {
  const on = (request.body as { on?: unknown } | undefined)?.on;
  if (typeof on !== "boolean") return reply.code(400).send({ message: "on must be true or false" });
  return rehearsal.setAutoPlay(on);
});
app.post("/api/rehearsal/stop", async () => rehearsal.stop("operator"));
app.post("/api/rehearsal/dismiss", async () => rehearsal.dismiss());

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Overlay pages report what they render; a bad or oversized report is dropped, never an error on air.
app.post("/api/overlay/report", { bodyLimit: 4 * 1024 }, async (request, reply) => {
  // A remote browser looking at the overlay is not the overlay vMix shows; keep it out of overlay health.
  if (isRemoteRequest(request)) return reply.code(204).send();
  const body = typeof request.body === "string" ? safeJson(request.body) : request.body;
  const parsed = overlayReportSchema.safeParse(body);
  if (!parsed.success) {
    return reply.code(400).send({ message: "Invalid overlay report" });
  }
  overlayRegistry.report(parsed.data, {
    remoteAddress: request.ip,
    userAgent: String(request.headers["user-agent"] ?? "").slice(0, 300)
  });
  return reply.code(204).send();
});
app.get("/api/overlay/clients", async () => overlayRegistry.getState());
app.get("/api/scoreboard", async () => getScoreboardState());
app.put("/api/scoreboard", async (request) => {
  const { visible } = scoreboardVisibilityRequestSchema.parse(request.body);
  const state = setScoreboardVisible(visible);
  appEventHub.publishScoreboardState(state);
  return state;
});
app.post("/api/pitside/cue", async (request, reply) => {
  const parsed = pitsideCueSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ message: "Invalid pit TV cue" });
  }
  appEventHub.publishPitsideCue(parsed.data);
  return parsed.data;
});
app.post("/api/overlay/entrance", async () => {
  const token = Date.now();
  appEventHub.publishEntranceCue(token);
  return { token };
});

registerRemoteAccessRoutes(app, {
  service: remoteAccess,
  isManagementRequest: isOnsiteRequest,
  isRemoteRequest
});

app.get("/api/update/status", async () => updateService.getStatus());
app.post("/api/update/check", async (request, reply) => {
  if (!requireLocalUpdateRequest(request, reply)) return;
  try {
    return await updateService.check(true);
  } catch (error) {
    return sendUpdateFailure(reply, error);
  }
});
app.post("/api/update/download", async (request, reply) => {
  if (!requireLocalUpdateRequest(request, reply)) return;
  try {
    const body = updateDownloadRequestSchema.parse(request.body);
    return reply.code(202).send(updateService.download(body.version));
  } catch (error) {
    return sendUpdateFailure(reply, error);
  }
});
app.post("/api/update/install", async (request, reply) => {
  if (!requireLocalUpdateRequest(request, reply)) return;
  try {
    const body = updateInstallRequestSchema.parse(request.body);
    return reply.code(202).send(await updateService.install(body.version));
  } catch (error) {
    return sendUpdateFailure(reply, error);
  }
});
app.post("/api/update/skip", async (request, reply) => {
  if (!requireLocalUpdateRequest(request, reply)) return;
  try {
    const body = updateSkipRequestSchema.parse(request.body);
    return updateService.skip(body.version);
  } catch (error) {
    return sendUpdateFailure(reply, error);
  }
});
app.post("/api/update/rollback", async (request, reply) => {
  if (!requireLocalUpdateRequest(request, reply)) return;
  try {
    updateRollbackRequestSchema.parse(request.body);
    return reply.code(202).send(await updateService.rollback());
  } catch (error) {
    return sendUpdateFailure(reply, error);
  }
});
app.post("/api/update/result/dismiss", async (request, reply) => {
  if (!requireLocalUpdateRequest(request, reply)) return;
  return updateService.dismissResult();
});

app.get("/api/live", async () => liveGate.current());
app.get("/api/live/raw", async () => livePoller.getState().raw);

app.get("/api/settings", async () => getSettings());
app.put("/api/settings", async (request, reply) => {
  const settings = settingsSchema.parse(request.body);
  if (crewSync.locked() && changesSharedSettings(getSettings(), settings)) {
    return reply.code(423).send({ message: "The master manages these settings. Unlock this machine in Settings to change them here." });
  }
  const next = updateSettings(settings);
  reconfigureLiveSource();
  updateService.reconfigureAutomaticChecks();
  operatorTextRuntime.emitCurrent();
  appEventHub.publish("settings.changed");
  return reply.send(next);
});
app.post("/api/live/poll/start", async () => {
  const next = updateSettings({
    ...getSettings(),
    pollEnabled: true
  });
  livePoller.reconfigure();
  appEventHub.publish("settings.changed");
  return next;
});
app.post("/api/live/poll/stop", async () => {
  const next = updateSettings({
    ...getSettings(),
    pollEnabled: false
  });
  livePoller.reconfigure();
  appEventHub.publish("settings.changed");
  return next;
});
// Crew sync. The node key is a secret: only this computer may change it, not remote access.
const crewOnsiteOnly = (request: FastifyRequest, reply: FastifyReply) =>
  isOnsiteRequest(request) ? false : (reply.code(403).send({ message: "Change crew sync on the scoreboard computer." }), true);
const crewFailure = (reply: FastifyReply, error: unknown) =>
  reply.code(error instanceof CrewError ? error.statusCode : 500).send({ message: error instanceof Error ? error.message : "Crew sync failed." });
app.get("/api/crew", async () => crewSync.status());
app.put("/api/crew/key", async (request, reply) => {
  if (crewOnsiteOnly(request, reply)) return reply;
  const parsed = crewKeyInputSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ message: parsed.error.issues[0]?.message ?? "Invalid node key." });
  try {
    return await crewSync.saveKey(parsed.data.key);
  } catch (error) {
    return crewFailure(reply, error);
  }
});
app.delete("/api/crew/key", async (request, reply) => {
  if (crewOnsiteOnly(request, reply)) return reply;
  crewSync.removeKey();
  return crewSync.status();
});
app.post("/api/crew/:action", async (request, reply) => {
  if (crewOnsiteOnly(request, reply)) return reply;
  const { action } = request.params as { action: string };
  try {
    if (action === "refresh") return await crewSync.refresh();
    if (action === "push") return await crewSync.push();
    if (action === "pull") return await crewSync.pull();
    if (action === "apply") return await crewSync.apply(z.object({ force: z.boolean().default(false) }).parse(request.body ?? {}).force);
    if (action === "discard") return (crewSync.discardPending(), crewSync.status());
    if (action === "lock" || action === "unlock") return (crewSync.setUnlocked(action === "unlock"), crewSync.status());
  } catch (error) {
    return crewFailure(reply, error);
  }
  return reply.code(404).send({ message: "Unknown crew action." });
});
// Every machine's results for this list's event, read back from malaysiapb.com onto the list.
app.post("/api/website/lists/:listId/results", async (request, reply) => {
  const listId = (request.params as { listId: string }).listId;
  try {
    const results = await websitePublisher.readResults(listId);
    const { added } = mergeSiteResults(listId, results, listTeamRecords());
    if (added) appEventHub.publish("match-lists.changed", [listId]);
    return { added, total: results.length };
  } catch (error) {
    return reply.code(502).send({ message: (error as Error).message });
  }
});
// malaysiapb.com live scores. Keys are secrets: only this computer may change them, not remote access.
app.get("/api/website", async () => websitePublisher.status());
// The game a pair on the deck is playing: { rowId: string } picks one ("" = not on the schedule), null matches again.
app.put("/api/website/deck/:matchId", async (request, reply) => {
  const parsed = z.object({ rowId: z.string().max(100).nullable() }).safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ message: "Invalid game" });
  try {
    websitePublisher.pickRow((request.params as { matchId: string }).matchId, parsed.data.rowId);
  } catch (error) {
    return reply.code(409).send({ message: (error as Error).message });
  }
  return websitePublisher.status();
});
const onsiteOnly = (request: FastifyRequest, reply: FastifyReply) =>
  isOnsiteRequest(request) ? false : (reply.code(403).send({ message: "Change malaysiapb.com push keys on the scoreboard computer." }), true);
// This machine's push key: it decides the event and the field.
app.put("/api/website/key", async (request, reply) => {
  if (onsiteOnly(request, reply)) return reply;
  const parsed = websiteKeyInputSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ message: parsed.error.issues[0]?.message ?? "Invalid push key." });
  try {
    await websitePublisher.saveKey(parsed.data.pushKey);
  } catch (error) {
    return reply.code(400).send({ message: (error as Error).message });
  }
  return websitePublisher.status();
});
app.delete("/api/website/key", async (request, reply) => {
  if (onsiteOnly(request, reply)) return reply;
  websitePublisher.removeKey();
  return websitePublisher.status();
});
app.post("/api/website/key/check", async () => {
  await websitePublisher.refreshKey();
  return websitePublisher.status();
});
app.post("/api/website/notice/dismiss", async () => {
  websitePublisher.dismissNotice();
  return websitePublisher.status();
});
// A list made for another event (or before the key) is used with this key's event from now on.
app.post("/api/website/lists/:listId/attach", async (request, reply) => {
  try {
    websitePublisher.attachList((request.params as { listId: string }).listId);
  } catch (error) {
    return reply.code(409).send({ message: (error as Error).message });
  }
  return websitePublisher.status();
});
// Sends one list's results now, without Publish and without the live score; `all` resends every result.
app.post("/api/website/lists/:listId/send", async (request, reply) => {
  const listId = (request.params as { listId: string }).listId;
  const { all } = z.object({ all: z.boolean().default(false) }).parse(request.body ?? {});
  try {
    return await websitePublisher.sendResults(listId, all);
  } catch (error) {
    return reply.code(502).send({ message: (error as Error).message });
  }
});
// Sends one list's schedule now, draft or not.
app.post("/api/website/lists/:listId/schedule", async (request, reply) => {
  try {
    return await websitePublisher.sendSchedule((request.params as { listId: string }).listId);
  } catch (error) {
    return reply.code(502).send({ message: (error as Error).message });
  }
});
app.put("/api/website/url", async (request, reply) => {
  if (onsiteOnly(request, reply)) return reply;
  const parsed = websiteUrlInputSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ message: parsed.error.issues[0]?.message ?? "Invalid address." });
  websitePublisher.saveUrl(parsed.data.url);
  return websitePublisher.status();
});
app.post("/api/website/publish/start", async (_request, reply) => {
  try {
    websitePublisher.start();
  } catch (error) {
    return reply.code(409).send({ message: (error as Error).message });
  }
  return websitePublisher.status();
});
app.post("/api/website/publish/stop", async () => {
  websitePublisher.stop();
  return websitePublisher.status();
});
app.post("/api/live/poll/refresh", async () => {
  livePoller.refreshNow();
  return { ok: true };
});
// Manual scoring. Refused during a rehearsal, whose frames hold the screen: an action would change nothing visible.
app.get("/api/manual", async () => manualMatch.getView());
app.post("/api/manual/action", async (request, reply) => {
  if (rehearsal.running) {
    return reply.code(409).send({ message: "Manual scoring is paused during a rehearsal. Stop the rehearsal first.", code: "REHEARSAL_RUNNING" });
  }
  const parsed = manualMatchActionSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ message: "Invalid manual scoring action", issues: parsed.error.issues });
  }
  try {
    const view = manualMatch.apply(parsed.data);
    appEventHub.publishManualMatchState(view);
    return view;
  } catch (error) {
    if (error instanceof ManualActionError) return reply.code(409).send({ message: error.message });
    throw error;
  }
});
app.get("/api/operations", async () => getOperationsState());
app.get("/api/operations/text-fields", async () => getOperatorTextState());
app.put("/api/operations/text/:themeId/:componentId", async (request, reply) => {
  const { themeId, componentId } = request.params as { themeId: string; componentId: string };
  const value = (request.body as { value?: unknown } | undefined)?.value;
  if (typeof value !== "string") {
    return reply.code(400).send({ message: "value must be a string" });
  }
  try {
    const override = saveOperatorTextOverride(themeId, componentId, value);
    operatorTextRuntime.emitCurrent();
    return override;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update operator text";
    const status = message.startsWith("Published theme changed") ? 409 : message.includes("not found") ? 404 : 400;
    return reply.code(status).send({ message });
  }
});
app.delete("/api/operations/text/:themeId/:componentId", async (request, reply) => {
  const { themeId, componentId } = request.params as { themeId: string; componentId: string };
  try {
    clearOperatorTextOverride(themeId, componentId);
    operatorTextRuntime.emitCurrent();
    return reply.code(204).send();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to reset operator text";
    const status = message.startsWith("Published theme changed") ? 409 : message.includes("not found") ? 404 : 400;
    return reply.code(status).send({ message });
  }
});
app.post("/api/operations/text/:themeId/reset", async (request, reply) => {
  const { themeId } = request.params as { themeId: string };
  try {
    clearAllOperatorTextOverrides(themeId);
    operatorTextRuntime.emitCurrent();
    return reply.code(204).send();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to reset operator text";
    return reply.code(message.startsWith("Published theme changed") ? 409 : 400).send({ message });
  }
});
// During a rehearsal the names on screen are test data: a pick would save a test name as a real team's name.
const REHEARSAL_PICK_REFUSAL = {
  message: "Team picks are paused during a rehearsal: the names on screen are test data. Stop the rehearsal to pick real teams.",
  code: "REHEARSAL_RUNNING"
};

app.post("/api/operations/resolve", async (request, reply) => {
  if (rehearsal.running) return reply.code(409).send(REHEARSAL_PICK_REFUSAL);
  const body = ((request.body as { teamId?: string; rawInputName?: string; remember?: boolean; forceReassign?: boolean } | undefined) ?? {});
  if (!body.teamId?.trim() || !body.rawInputName?.trim()) {
    return reply.code(400).send({ message: "teamId and rawInputName are required" });
  }
  const selectedTeam = getTeamRecord(body.teamId);
  if (!selectedTeam) {
    return reply.code(404).send({ message: "Team not found" });
  }
  if (!selectedTeam.active) {
    return reply.code(400).send({ message: "Inactive teams cannot be used for live resolution" });
  }
  try {
    const remembered = body.remember ? rememberTeamLiveMatchName(body.teamId, body.rawInputName, { forceReassign: body.forceReassign }) : null;
    const override = saveTeamResolutionOverride(body.rawInputName, body.teamId);
    livePoller.reconfigure();
    if (body.remember) {
      appEventHub.publish("teams.changed", [body.teamId, remembered?.reassignedFromTeam?.id ?? ""]);
    }
    return reply.code(201).send({
      override,
      rememberedTeam: remembered?.team ?? null,
      reassignedFromTeam: remembered?.reassignedFromTeam ?? null
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Team not found";
    if (error instanceof Error && "code" in error) {
      const details = error as Error & {
        code: string;
        conflictTeamId?: string;
        conflictTeamName?: string;
        conflictType?: "reassignable" | "blocked";
      };
      return reply.code(409).send({
        message,
        code: details.code,
        conflictTeamId: details.conflictTeamId ?? null,
        conflictTeamName: details.conflictTeamName ?? null,
        conflictType: details.conflictType ?? null
      });
    }
    return reply.code(404).send({ message });
  }
});
app.delete("/api/operations/resolve/:side", async (request, reply) => {
  if (rehearsal.running) return reply.code(409).send(REHEARSAL_PICK_REFUSAL);
  const rawInputName = typeof (request.query as { rawInputName?: string } | undefined)?.rawInputName === "string"
    ? ((request.query as { rawInputName?: string }).rawInputName ?? "")
    : "";
  if (!rawInputName.trim()) {
    return reply.code(400).send({ message: "rawInputName is required" });
  }
  clearTeamResolutionOverride(rawInputName);
  livePoller.reconfigure();
  return reply.code(204).send();
});
app.get("/api/app/export", async () => exportAppPackage());
app.post("/api/app/import", async (request, reply) => {
  if (!requireLocalRestoreRequest(request, reply)) return;
  try {
    const restored = await backupService.restorePackage(request.body);
    publishFullRestore();
    return reply.code(201).send(restored);
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
});
app.get("/api/backups", async () => backupService.getStatus());
app.post("/api/backups", async (_request, reply) => {
  try {
    await backupService.createBackup("manual");
    return reply.code(201).send(backupService.getStatus());
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
});
app.post("/api/backups/inspect", async (request, reply) => {
  try {
    return backupService.inspectPackage(request.body);
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
});
app.post("/api/backups/:file/inspect", async (request, reply) => {
  try {
    return await backupService.inspectFile((request.params as { file: string }).file);
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
});
app.post("/api/backups/:file/restore", async (request, reply) => {
  if (!requireLocalRestoreRequest(request, reply)) return;
  try {
    const restored = await backupService.restoreFile((request.params as { file: string }).file);
    publishFullRestore();
    return reply.code(201).send(restored);
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
});
app.put("/api/backups/config", async (request, reply) => {
  if (!isOnsiteRequest(request)) {
    return reply.code(403).send({ message: "Backup folders can be changed only from the scoreboard computer." });
  }
  const body = (request.body as { extraFolder?: unknown; retainAutomatic?: unknown } | undefined) ?? {};
  try {
    return backupService.updateConfig({
      extraFolder: typeof body.extraFolder === "string" ? body.extraFolder : null,
      retainAutomatic: typeof body.retainAutomatic === "number" ? body.retainAutomatic : NaN
    });
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
});
app.get("/api/teams/export", async () => exportTeamRegistryPackage());
app.post("/api/teams/import", async (request, reply) => {
  const pkg = teamRegistryExportSchema.parse(request.body);
  let restored;
  try {
    restored = await backupService.runAfterSafetyBackup(() => importTeamRegistryPackage(pkg));
  } catch (error) {
    return sendBackupFailure(reply, error);
  }
  livePoller.reconfigure();
  appEventHub.publish("teams.changed");
  appEventHub.publish("assets.changed");
  scheduleVisibleContentBackfill();
  return reply.code(201).send(restored);
});

app.get("/api/teams", async () => listTeamRecords());
app.post("/api/teams/match-test", async (request, reply) => {
  const body = (request.body as { inputName?: string } | undefined) ?? {};
  if (!body.inputName?.trim()) {
    return reply.code(400).send({ message: "inputName is required" });
  }
  return matchTeamInput(body.inputName);
});
app.post("/api/teams", async (request, reply) => {
  const body = (
    request.body as
      | Partial<{ canonicalName: string; scoreboardDisplayName: string; shortName: string; aliases: string[]; notes: string; active: boolean }>
      | undefined
  ) ?? {};
  const team = createTeamRecord(body);
  livePoller.reconfigure();
  appEventHub.publish("teams.changed", [team.id]);
  return reply.code(201).send(team);
});
app.get("/api/teams/:id", async (request, reply) => {
  const team = getTeamRecord((request.params as { id: string }).id);
  if (!team) {
    return reply.code(404).send({ message: "Team not found" });
  }
  return team;
});
app.put("/api/teams/:id", async (request, reply) => {
  const team = teamRecordSchema.parse(request.body);
  if (team.id !== (request.params as { id: string }).id) {
    return reply.code(400).send({ message: "Team id mismatch" });
  }
  const saved = saveTeamRecord(team);
  livePoller.reconfigure();
  appEventHub.publish("teams.changed", [saved.id]);
  return saved;
});
app.delete("/api/teams/:id", async (request, reply) => {
  const teamId = (request.params as { id: string }).id;
  deleteTeamRecord(teamId);
  livePoller.reconfigure();
  appEventHub.publish("teams.changed", [teamId]);
  return reply.code(204).send();
});
app.get("/api/themes", async () => listThemes());
app.post("/api/themes", async (request, reply) => {
  const body = (request.body as { cloneFromId?: string; name?: string } | undefined) ?? {};
  const theme = createThemeFromClone(body.cloneFromId, body.name);
  appEventHub.publish("themes.changed", [theme.id]);
  return reply.code(201).send(theme);
});

app.get("/api/themes/:id", async (request, reply) => {
  const theme = getTheme((request.params as { id: string }).id);
  if (!theme) {
    return reply.code(404).send({ message: "Theme not found" });
  }
  return theme;
});

app.put("/api/themes/:id", async (request, reply) => {
  const theme = themeSchema.parse(request.body);
  if (theme.id !== (request.params as { id: string }).id) {
    return reply.code(400).send({ message: "Theme id mismatch" });
  }
  const saved = saveTheme(theme);
  operatorTextRuntime.emitCurrent();
  appEventHub.publish("themes.changed", [saved.id]);
  return saved;
});

app.delete("/api/themes/:id", async (request, reply) => {
  const themeId = (request.params as { id: string }).id;
  const wasPublished = getSettings().publishedThemeId === themeId;
  deleteTheme(themeId);
  operatorTextRuntime.emitCurrent();
  appEventHub.publish("themes.changed", [themeId]);
  if (wasPublished) {
    appEventHub.publish("settings.changed");
  }
  return reply.code(204).send();
});

const themeVersionBodySchema = z.object({ name: z.string().trim().min(1).max(60), theme: z.record(z.string(), z.unknown()) });

/** Keeps a named version of the theme: usually the editor's draft. Doesn't change the theme or what's on air. */
app.post("/api/themes/:id/versions", async (request, reply) => {
  const themeId = (request.params as { id: string }).id;
  const body = themeVersionBodySchema.safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({ message: "A version needs a name and the theme to keep" });
  }
  try {
    const theme = addThemeVersion(themeId, body.data.name, body.data.theme);
    appEventHub.publish("themes.changed", [theme.id]);
    return reply.code(201).send(theme);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not keep the version";
    return reply.code(message === "Theme not found" ? 404 : error instanceof z.ZodError ? 400 : 409).send({ message });
  }
});

app.delete("/api/themes/:id/versions/:versionId", async (request, reply) => {
  const { id, versionId } = request.params as { id: string; versionId: string };
  try {
    const theme = deleteThemeVersion(id, versionId);
    appEventHub.publish("themes.changed", [theme.id]);
    return theme;
  } catch (error) {
    return reply.code(404).send({ message: error instanceof Error ? error.message : "Theme not found" });
  }
});

app.post("/api/themes/:id/archive", async (request, reply) => {
  const themeId = (request.params as { id: string }).id;
  const archived = (request.body as { archived?: unknown } | undefined)?.archived;
  if (typeof archived !== "boolean") {
    return reply.code(400).send({ message: "archived must be true or false" });
  }
  try {
    const theme = setThemeArchived(themeId, archived);
    appEventHub.publish("themes.changed", [theme.id]);
    return theme;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not archive the theme";
    return reply.code(message === "Theme not found" ? 404 : 409).send({ message });
  }
});

app.post("/api/themes/:id/publish", async (request, reply) => {
  try {
    const theme = publishTheme((request.params as { id: string }).id);
    // A rehearsal tests the theme that was on air; its expectations no longer apply to a different one.
    if (rehearsal.running && rehearsal.getStatus().themeId !== theme.id) rehearsal.stop("theme-changed");
    operatorTextRuntime.emitCurrent();
    appEventHub.publish("theme.published", [theme.id]);
    return theme;
  } catch (error) {
    return reply.code(404).send({ message: error instanceof Error ? error.message : "Theme not found" });
  }
});

app.get("/api/themes/:id/export", async (request, reply) => {
  try {
    const pkg = await exportThemePackage((request.params as { id: string }).id);
    reply.header("content-type", "application/json");
    reply.header("content-disposition", `attachment; filename="${pkg.theme.name.replace(/\s+/g, "-").toLowerCase()}.theme.json"`);
    return pkg;
  } catch (error) {
    return reply.code(404).send({ message: error instanceof Error ? error.message : "Theme not found" });
  }
});

app.post("/api/themes/import", async (request, reply) => {
  const pkg = themeExportSchema.parse(request.body);
  const imported = await importThemePackage(pkg);
  appEventHub.publish("themes.changed", [imported.id]);
  appEventHub.publish("assets.changed");
  scheduleVisibleContentBackfill();
  return reply.code(201).send(imported);
});

registerMatchListRoutes(app, {
  hub: appEventHub,
  onTeamsChanged: () => livePoller.reconfigure(),
  onListsChanged: () => websitePublisher.listsChanged(),
  onListDeleted: (list) => websitePublisher.listDeleted(list)
});
// Schedules changed while the server was off (or never sent) go out now, once the site confirmed the key.
websitePublisher.listsChanged();
void websitePublisher.refreshKey();

registerAssetRoutes(app, {
  hub: appEventHub,
  onTeamsChanged: () => livePoller.reconfigure()
});

const chatgptAuth = createChatgptAuth();
registerAiRoutes(app, {
  settings: createAiSettingsStore({ filePath: aiAssistantSecretPath, chatgptAuth }),
  chatgptAuth,
  port,
  isManagementRequest: isOnsiteRequest
});

const clientRoot = clientDistDir;
const clientIndex = path.join(clientRoot, "index.html");
if (fs.existsSync(clientRoot)) {
  await app.register(fastifyStatic, {
    root: clientRoot,
    decorateReply: false
  });
  // Vite names built files by content hash, so a cached copy can never be stale: keep it for good. index.html is
  // still revalidated on every load, which is how browsers find a new build's new file names. (An onSend hook,
  // because @fastify/static applies its own Cache-Control after its setHeaders option.)
  app.addHook("onSend", async (request, reply, payload) => {
    if (reply.statusCode === 200 && request.url.startsWith("/assets/")) {
      reply.header("Cache-Control", "public, max-age=31536000, immutable");
    }
    return payload;
  });

  app.setNotFoundHandler((request, reply) => {
    // A missing built file is a 404, never the app page: that would be cached for good under an asset URL.
    if (request.url.startsWith("/api/") || request.url.startsWith("/uploads/") || request.url.startsWith("/assets/")) {
      return reply.code(404).send({ message: "Not found" });
    }
    return reply.type("text/html").send(fs.readFileSync(clientIndex, "utf8"));
  });
} else {
  app.get("/", async () => ({
    message: "Client build not found. Run `pnpm build` and `pnpm start`, or use `pnpm dev` for development."
  }));
}

updateService.configureLifecycle({ port, shutdown: gracefulShutdown });
backupService.cleanupInterrupted();
applyConsoleTitle(getSettings());
await app.listen({ port, host: "0.0.0.0" });
void backupService.createBackup("startup", { skipIfUnchanged: true }).catch((error) => {
  app.log.warn({ error }, "Startup backup failed");
});
scheduleVisibleContentBackfill();
updateService.startAutomaticChecks();

process.on("SIGINT", () => void gracefulShutdown());
process.on("SIGTERM", () => void gracefulShutdown());
process.on("SIGHUP", () => void gracefulShutdown());
