import { normalizeLiveState } from "../shared/normalize.js";
import type { NormalizedLiveState } from "../shared/theme.js";
import { getApplicableTeamResolutionOverrides, getSettings, listTeamRecords } from "./storage.js";

function extractDisplayNames(raw: unknown) {
  const payload = (raw as { mainGame?: Array<{ name?: string }> } | null) ?? null;
  return {
    left: payload?.mainGame?.[0]?.name ?? "",
    right: payload?.mainGame?.[1]?.name ?? ""
  };
}

/** Polls only while switched on and PBResults is the score source; manual scoring needs no feed. */
function pollingWanted() {
  const settings = getSettings();
  return settings.pollEnabled && settings.liveSource === "pbresults";
}

/** The feed is wanted and the operator chose the tablet's push stream over polling. */
function streamWanted() {
  return pollingWanted() && getSettings().liveTransport === "stream";
}

/** Asking the tablet for its state also proves the socket is alive; no answer for this long means it is gone. */
const STREAM_HEARTBEAT_MS = 2_000;
const STREAM_SILENCE_LIMIT_MS = 8_000;
const STREAM_RECONNECT_MS = 2_000;

function clockRunning(state: NormalizedLiveState) {
  return state.gameTimer.state === 2 || state.breakTimer.state === 2;
}

/** The tablet's WebSocket sits beside `/live` on the same host and port. */
export function streamUrlFor(upstreamBaseUrl: string) {
  const url = new URL("/stream", upstreamBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * The tablet sends `hey` on connect, then `{"action":"state","state":"<the /live JSON as text>"}` on every change.
 * Returns the `/live` payload, or null for anything else.
 */
export function parseStreamMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") {
    return null;
  }
  try {
    const message = JSON.parse(data) as { action?: unknown; state?: unknown };
    if (message?.action !== "state") {
      return null;
    }
    const state = typeof message.state === "string" ? (JSON.parse(message.state) as unknown) : message.state;
    return state && typeof state === "object" && !Array.isArray(state) ? (state as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type PollState = {
  raw: unknown;
  normalized: NormalizedLiveState;
};

type LivePollListener = (state: PollState) => void;

const emptyState = normalizeLiveState(null, {
  sourceStatus: "idle",
  fetchedAt: null,
  errorMessage: null
});

class LivePoller {
  private state: PollState = { raw: null, normalized: emptyState };
  private started = false;
  private timeoutId: NodeJS.Timeout | null = null;
  private polling = false;
  private runImmediatelyAfterPoll = false;
  private listeners = new Set<LivePollListener>();
  private lastActivitySourceStatus: NormalizedLiveState["sourceStatus"] = "idle";
  private socket: WebSocket | null = null;
  private socketUrl: string | null = null;
  private lastStreamMessageAt = 0;
  private lastStreamText: string | null = null;
  private heartbeatId: NodeJS.Timeout | null = null;
  private reconnectId: NodeJS.Timeout | null = null;

  start() {
    if (this.started) {
      return;
    }
    this.started = true;
    if (!pollingWanted()) {
      this.setPausedState();
      return;
    }
    if (streamWanted()) {
      this.openStream();
      return;
    }
    this.scheduleNext(0);
  }

  stop() {
    this.started = false;
    this.runImmediatelyAfterPoll = false;
    if (this.timeoutId) {
      clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    this.closeStream();
  }

  reconfigure() {
    if (!this.started) {
      return;
    }

    if (streamWanted()) {
      this.runImmediatelyAfterPoll = false;
      if (this.timeoutId) {
        clearTimeout(this.timeoutId);
        this.timeoutId = null;
      }
      this.openStream();
      return;
    }
    this.closeStream();

    if (!pollingWanted()) {
      this.runImmediatelyAfterPoll = false;
      if (this.timeoutId) {
        clearTimeout(this.timeoutId);
        this.timeoutId = null;
      }
      if (this.polling) {
        return;
      }
      this.setPausedState();
      return;
    }

    if (this.polling) {
      this.runImmediatelyAfterPoll = true;
      if (this.timeoutId) {
        clearTimeout(this.timeoutId);
        this.timeoutId = null;
      }
      return;
    }

    this.scheduleNext(0);
  }

  refreshNow() {
    if (!this.started || getSettings().liveSource === "manual") {
      return;
    }

    if (streamWanted()) {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send("state");
      } else {
        this.openStream();
      }
      return;
    }

    if (this.polling) {
      this.runImmediatelyAfterPoll = true;
      if (this.timeoutId) {
        clearTimeout(this.timeoutId);
        this.timeoutId = null;
      }
      return;
    }

    if (!pollingWanted()) {
      this.polling = true;
      void this.poll(true).finally(() => {
        this.polling = false;
        if (!pollingWanted()) {
          this.setPausedState();
        }
      });
      return;
    }

    this.scheduleNext(0);
  }

  getState(): PollState {
    return this.state;
  }

  subscribe(listener: LivePollListener) {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private scheduleNext(delayMs: number) {
    if (!this.started) {
      return;
    }
    if (!pollingWanted() || streamWanted()) {
      this.timeoutId = null;
      return;
    }

    if (this.timeoutId) {
      clearTimeout(this.timeoutId);
    }

    this.timeoutId = setTimeout(() => {
      this.timeoutId = null;
      void this.tick();
    }, delayMs);
  }

  private async tick() {
    if (this.polling) {
      return;
    }

    const startedAt = Date.now();
    this.polling = true;
    try {
      await this.poll();
    } finally {
      this.polling = false;
      if (!this.started) {
        return;
      }

      if (!pollingWanted()) {
        this.setPausedState();
        return;
      }

      const elapsedMs = Date.now() - startedAt;
      const nextDelayMs = this.runImmediatelyAfterPoll ? 0 : Math.max(0, getSettings().pollIntervalMs - elapsedMs);
      this.runImmediatelyAfterPoll = false;
      this.scheduleNext(nextDelayMs);
    }
  }

  private async poll(ignorePollEnabled = false) {
    const { upstreamBaseUrl } = getSettings();
    if (!pollingWanted() && !ignorePollEnabled) {
      this.setPausedState();
      return;
    }
    const url = new URL("/live", upstreamBaseUrl).toString();
    try {
      const response = await fetch(url, { headers: { accept: "application/json" } });
      if (!response.ok) {
        throw new Error(`Upstream responded with ${response.status}`);
      }
      this.applyRaw((await response.json()) as unknown);
    } catch (error) {
      this.applyError(error instanceof Error ? error.message : "Unknown upstream error");
    }
  }

  private applyRaw(raw: unknown) {
    const teams = listTeamRecords();
    const overrideNames = extractDisplayNames(raw);
    const overrides = getApplicableTeamResolutionOverrides(overrideNames.left, overrideNames.right);
    this.state = {
      raw,
      normalized: normalizeLiveState(raw as Record<string, unknown>, {
        sourceStatus: "ok",
        fetchedAt: new Date().toISOString(),
        errorMessage: null,
        previousPeriod: this.state.normalized.period,
        teams,
        teamOverrides: overrides
      })
    };
    this.lastActivitySourceStatus = "ok";
    this.emit();
  }

  private applyError(message: string) {
    const teams = listTeamRecords();
    const overrideNames = extractDisplayNames(this.state.raw);
    const overrides = getApplicableTeamResolutionOverrides(overrideNames.left, overrideNames.right);
    this.state = {
      raw: this.state.raw,
      normalized: normalizeLiveState((this.state.raw as Record<string, unknown> | null) ?? null, {
        sourceStatus: "error",
        fetchedAt: this.state.normalized.fetchedAt,
        errorMessage: message,
        previousPeriod: this.state.normalized.period,
        teams,
        teamOverrides: overrides
      })
    };
    this.lastActivitySourceStatus = "error";
    this.emit();
  }

  private openStream() {
    const url = streamUrlFor(getSettings().upstreamBaseUrl);
    if (this.socketUrl === url && (this.socket || this.reconnectId)) {
      return;
    }
    this.closeStream();
    this.socketUrl = url;

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      this.applyError(error instanceof Error ? error.message : "Could not open the PBResults stream");
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    this.lastStreamMessageAt = Date.now();

    socket.addEventListener("open", () => {
      if (this.socket === socket) {
        socket.send("state");
      }
    });
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) {
        return;
      }
      this.lastStreamMessageAt = Date.now();
      const raw = parseStreamMessage(event.data);
      if (!raw) {
        return;
      }
      // Overlays count a running clock down from `fetchedAt`. A heartbeat reply repeating the last tick must not
      // re-stamp it, or the clock jumps back: the stutter this mode exists to avoid.
      const text = JSON.stringify(raw);
      if (text === this.lastStreamText && this.state.normalized.sourceStatus === "ok" && clockRunning(this.state.normalized)) {
        return;
      }
      this.lastStreamText = text;
      this.applyRaw(raw);
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) {
        this.dropStream("Lost the PBResults stream. Reconnecting…");
      }
    });

    // The tablet answers `state` with its current state; silence means the connection died without closing.
    this.heartbeatId = setInterval(() => {
      if (this.socket !== socket) {
        return;
      }
      if (Date.now() - this.lastStreamMessageAt > STREAM_SILENCE_LIMIT_MS) {
        this.dropStream("The PBResults stream stopped answering. Reconnecting…");
        return;
      }
      if (socket.readyState === WebSocket.OPEN) {
        socket.send("state");
      }
    }, STREAM_HEARTBEAT_MS);
  }

  /** Shows the error, keeps the last state on screen, and tries again shortly. */
  private dropStream(message: string) {
    const url = this.socketUrl;
    this.closeStream();
    this.socketUrl = url;
    this.applyError(message);
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.reconnectId) {
      clearTimeout(this.reconnectId);
    }
    this.reconnectId = setTimeout(() => {
      this.reconnectId = null;
      this.socketUrl = null;
      if (this.started && streamWanted()) {
        this.openStream();
      }
    }, STREAM_RECONNECT_MS);
  }

  private closeStream() {
    const socket = this.socket;
    this.socket = null;
    this.socketUrl = null;
    this.lastStreamText = null;
    if (this.heartbeatId) {
      clearInterval(this.heartbeatId);
      this.heartbeatId = null;
    }
    if (this.reconnectId) {
      clearTimeout(this.reconnectId);
      this.reconnectId = null;
    }
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      socket.close();
    }
  }

  private emit() {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private setPausedState() {
    const teams = listTeamRecords();
    const overrideNames = extractDisplayNames(this.state.raw);
    const overrides = getApplicableTeamResolutionOverrides(overrideNames.left, overrideNames.right);
    this.state = {
      raw: this.state.raw,
      normalized: normalizeLiveState((this.state.raw as Record<string, unknown> | null) ?? null, {
        sourceStatus: "paused",
        fetchedAt: this.state.normalized.fetchedAt,
        errorMessage: null,
        previousPeriod: this.state.normalized.period,
        teams,
        teamOverrides: overrides
      })
    };
    this.lastActivitySourceStatus = "paused";
    this.emit();
  }
}

export const livePoller = new LivePoller();
