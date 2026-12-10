import { useEffect, useReducer, useRef } from "react";
import { useAppEvents } from "../../appEvents";
import { isTimeoutJump, teamEventSide } from "../momentTriggers";
import type { NormalizedLiveState } from "../../../shared/theme";

/**
 * Pit TV moments: what to play full screen, detected from consecutive live states. Nothing is stored; a TV that
 * loads or reconnects mid-event plays nothing. See docs/pitside-view-technical-plan.md, section 3.4.
 */

export type ScreenSide = "left" | "right";
/** The team as it was when the moment happened; the board may move on (the fields swap) while it plays. */
export type MomentTeam = { name: string; logoAssetId: string | null };

export type PitsideMoment =
  | { kind: "base" | "towel"; side: ScreenSide; team: MomentTeam; id: number }
  | { kind: "winner"; side: ScreenSide; team: MomentTeam; final: [number, number]; id: number }
  | { kind: "timeout"; id: number };

export type MomentKind = PitsideMoment["kind"];

export const MOMENT_DURATION_MS: Record<MomentKind, number> = { base: 4500, towel: 4000, winner: 5500, timeout: 3200 };
const PRIORITY: Record<MomentKind, number> = { winner: 4, base: 3, towel: 2, timeout: 1 };

let nextId = 1;

function teamOn(live: NormalizedLiveState, side: ScreenSide): MomentTeam {
  const team = side === "left" ? live.displayLeftTeam : live.displayRightTeam;
  const match = side === "left" ? live.displayLeftTeamMatch : live.displayRightTeamMatch;
  return { name: team.name, logoAssetId: match.team?.logoAssetId ?? match.team?.alternateLogoAssetId ?? null };
}

function samePair(a: NormalizedLiveState, b: NormalizedLiveState) {
  const one = [a.displayLeftTeam.name, a.displayRightTeam.name].sort().join("|");
  return one === [b.displayLeftTeam.name, b.displayRightTeam.name].sort().join("|");
}

/** A finished match: END during the break. The token changes only when a different result appears. */
function completedToken(live: NormalizedLiveState) {
  if (live.state !== "END" || live.period !== "BREAK") return null;
  return `${live.round}|${live.displayLeftTeam.name}|${live.displayRightTeam.name}|${live.displayLeftTeam.score}|${live.displayRightTeam.score}`;
}

/** The moments that happened between two consecutive live states from the feed. */
export function detectMoments(previous: NormalizedLiveState, live: NormalizedLiveState): PitsideMoment[] {
  const moments: PitsideMoment[] = [];

  // Towel and base fire when the event starts, never again while it holds.
  const side = live.teamEvent !== previous.teamEvent ? teamEventSide(live.teamEvent, live.sidesSwitched) : null;
  if (side) {
    const kind = live.teamEvent === "base-home" || live.teamEvent === "base-away" ? "base" : "towel";
    moments.push({ kind, side, team: teamOn(live, side), id: nextId++ });
  }

  const finished = completedToken(live);
  if (finished && finished !== completedToken(previous)) {
    const left = live.displayLeftTeam.score;
    const right = live.displayRightTeam.score;
    if (left !== right) {
      const winner: ScreenSide = left > right ? "left" : "right";
      moments.push({ kind: "winner", side: winner, team: teamOn(live, winner), final: [Math.max(left, right), Math.min(left, right)], id: nextId++ });
    }
  }

  // The deck's two matches take turns every point; a clock jump between two different games is not a timeout.
  if (!finished && samePair(previous, live) && isTimeoutJump(previous, live, 0)) {
    moments.push({ kind: "timeout", id: nextId++ });
  }

  return moments;
}

/** An Operations test: the real teams on that side, or a placeholder when no match is on. */
export function testMoment(live: NormalizedLiveState | null, kind: MomentKind, side: ScreenSide): PitsideMoment {
  const id = nextId++;
  if (kind === "timeout") return { kind, id };
  const team = live?.[side === "left" ? "displayLeftTeam" : "displayRightTeam"].name.trim() ? teamOn(live, side) : { name: side === "left" ? "TEAM A" : "TEAM B", logoAssetId: null };
  if (kind !== "winner") return { kind, side, team, id };
  const scores = live ? [live.displayLeftTeam.score, live.displayRightTeam.score] : [];
  const final: [number, number] = scores.length && scores[0] !== scores[1] ? [Math.max(...scores), Math.min(...scores)] : [2, 1];
  return { kind, side, team, final, id };
}

export type MomentQueue = { current: PitsideMoment | null; next: PitsideMoment | null };

/**
 * One moment plays at a time. Higher or equal priority cuts the current one short; lower is dropped. The winner
 * that ends a match on a base hit waits for the base animation, so the deciding point plays base then winner.
 */
export function offerMoment(queue: MomentQueue, moment: PitsideMoment): MomentQueue {
  const { current } = queue;
  if (!current) return { current: moment, next: null };
  if (moment.kind === "winner" && current.kind === "base") return { current, next: moment };
  if (PRIORITY[moment.kind] >= PRIORITY[current.kind]) {
    const keep = queue.next && PRIORITY[queue.next.kind] > PRIORITY[moment.kind] ? queue.next : null;
    return { current: moment, next: keep };
  }
  return queue;
}

export function finishMoment(queue: MomentQueue): MomentQueue {
  return { current: queue.next, next: null };
}

type Action = { type: "offer"; moment: PitsideMoment } | { type: "finish"; id: number } | { type: "clear" };

function reduce(queue: MomentQueue, action: Action): MomentQueue {
  if (action.type === "offer") return offerMoment(queue, action.moment);
  if (action.type === "finish") return queue.current?.id === action.id ? finishMoment(queue) : queue;
  return { current: null, next: null };
}

const EMPTY: MomentQueue = { current: null, next: null };

/**
 * The moment to play now, or null. Detection runs on every live state; playing is off when `enabled` is false.
 * Operations test and clear cues work either way: a test is the operator checking the screen.
 */
export function usePitsideMoments(live: NormalizedLiveState | null, enabled: boolean) {
  const [queue, dispatch] = useReducer(reduce, EMPTY);
  const previousRef = useRef<NormalizedLiveState | null>(null);

  useEffect(() => {
    // Only feed states count: a dropped or paused feed neither fires nor resets what came before.
    if (!live || live.sourceStatus !== "ok") return;
    const previous = previousRef.current;
    previousRef.current = live;
    if (!previous || !enabled) return;
    for (const moment of detectMoments(previous, live)) dispatch({ type: "offer", moment });
  }, [live, enabled]);

  useEffect(() => {
    if (!enabled) dispatch({ type: "clear" });
  }, [enabled]);

  const events = useAppEvents();
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(
    () =>
      events?.subscribePitsideCue((command) => {
        if (command.cue === "clear") dispatch({ type: "clear" });
        else if (command.cue === "test") dispatch({ type: "offer", moment: testMoment(liveRef.current, command.moment, command.side) });
      }),
    [events]
  );

  const current = queue.current;
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => dispatch({ type: "finish", id: current.id }), MOMENT_DURATION_MS[current.kind]);
    return () => window.clearTimeout(timer);
  }, [current]);

  return current;
}
