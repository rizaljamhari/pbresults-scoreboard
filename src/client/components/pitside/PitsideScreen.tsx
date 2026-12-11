import { Fragment, useEffect, useRef, useState, type CSSProperties } from "react";
import { PitsideName, useMatchedNameSize } from "./PitsideName";
import { PitsideMomentLayer, type PitsideEffects, type PitsideEventWords } from "./PitsideMomentLayer";
import type { PitsideMoment } from "./pitsideMoments";
import { teamEventSide } from "../momentTriggers";
import { matchTeamName } from "../../../shared/teamMatching";
import { formatClock } from "../../../shared/normalize";
import type { AppSettings, NormalizedLiveState, StoredAsset, TeamRecord } from "../../../shared/theme";

export type PitsideScreenProps = {
  live: NormalizedLiveState | null;
  /** The scoreboard has been unreachable long enough to say so (the page applies the grace period). */
  reconnecting: boolean;
  settings: Pick<AppSettings, "pitsideLogoAssetId" | "pitsideLeftColor" | "pitsideRightColor" | "pitsideCredit" | "pitsideCreditLogoAssetIds" | "pitsideClockDuringAnimations">;
  /** The full-screen moment playing now, if any (from usePitsideMoments). */
  moment?: PitsideMoment | null;
  /** The on-air theme's event card words (eventWordsFromTheme); the pit TV's own words without a theme. */
  eventWords?: PitsideEventWords;
  /** Animation quality; the page passes the setting or the screen's ?fx= override. */
  effects?: PitsideEffects;
  /** The on-air theme's event logo, used unless the Pit TV setting overrides it. */
  themeEventLogoAssetId: string | null;
  assets: StoredAsset[];
  teams: TeamRecord[];
};

type Side = { name: string; score: number; logoUrl: string | null };

/** The pit TV screen at 1920×1080: pure rendering from live state and settings. See docs/pitside-view-technical-plan.md. */
export function PitsideScreen({ live, reconnecting, settings, themeEventLogoAssetId, assets, teams, moment = null, eventWords, effects = "best" }: PitsideScreenProps) {
  const assetUrl = (id: string | null | undefined) => (id ? assets.find((asset) => asset.id === id)?.url ?? null : null);
  const teamLogo = (team: TeamRecord | null | undefined) => assetUrl(team?.logoAssetId ?? team?.alternateLogoAssetId);
  const eventLogoUrl = assetUrl(settings.pitsideLogoAssetId ?? themeEventLogoAssetId);

  const noMatch = !live || (!live.displayLeftTeam.name.trim() && !live.displayRightTeam.name.trim());
  const screen = reconnecting ? "lost" : noMatch ? "idle" : "board";

  const left: Side | null = live
    ? { name: live.displayLeftTeam.name, score: live.displayLeftTeam.score, logoUrl: teamLogo(live.displayLeftTeamMatch.team) }
    : null;
  const right: Side | null = live
    ? { name: live.displayRightTeam.name, score: live.displayRightTeam.score, logoUrl: teamLogo(live.displayRightTeamMatch.team) }
    : null;
  // The server only resolves the main game's names, so the second match's teams are matched here: the team's
  // scoreboard name (or team name) and logo, as the main board shows them.
  const secondTeams = live && Array.isArray(live.secondGame) && live.secondGame.length >= 2 ? live.secondGame : null;
  const second = secondTeams?.slice(0, 2).map((team): Side => {
    const match = matchTeamName(team.name, teams).team;
    const name = match ? match.scoreboardDisplayName.trim() || match.canonicalName.trim() : team.name;
    return { name, score: team.score, logoUrl: teamLogo(match) };
  });

  const inBreak = live?.period === "BREAK";
  const clockSeconds = live ? (inBreak ? live.breakTimer.value : live.gameTimer.value) : 0;
  const gameStarting = useGameStart(live?.period);
  const urgent = Boolean(live && !inBreak && live.gameTimer.state === 2 && live.gameTimer.value <= 10);
  const showGameLeft = Boolean(live && inBreak && live.gameTimer.value > 0);
  // A base or towel waiting for the referee: the clock is stopped, so say why until the point is decided.
  const heldSide = live && !inBreak ? teamEventSide(live.teamEvent, live.sidesSwitched) : null;
  const isBase = Boolean(live?.teamEvent.startsWith("base"));
  const heldWord = isBase ? (eventWords?.base ?? "BASE") : (eventWords?.towel ?? "TOWEL");
  // The score waiting for approval flickers: the base team's, or the other team's on a towel (they get the point).
  const pendingSide = heldSide && (isBase ? heldSide : heldSide === "left" ? "right" : "left");
  const scoreClass = (side: "left" | "right") => `pitside-score is-${side}${pendingSide === side ? " is-pending" : ""}`;

  const mainNames = useMatchedNameSize();
  const stripNames = useMatchedNameSize();

  const style = { "--pit-left": settings.pitsideLeftColor, "--pit-right": settings.pitsideRightColor } as CSSProperties;
  // Real moments only fire with a match on; an Operations test can also play over the idle screen.
  const playing = screen === "lost" ? null : moment;
  // While a moment plays the clock hides, or with "Always show time during animation" moves to a plate at the bottom.
  const stageClass = `pitside-stage is-${screen}${playing ? " is-playing" : ""}${settings.pitsideClockDuringAnimations ? " keeps-clock" : ""}`;

  return (
    <div className={stageClass} style={style}>
      <div className="pitside-ambient" aria-hidden>
        <i className="is-left" />
        <i className="is-right" />
      </div>

      {screen === "board" && left && right && live ? (
        <>
          <div className="pitside-board">
            <div className={scoreClass("left")}>
              <span>{left.score}</span>
            </div>
            <PitsideName
              className="pitside-name is-left"
              text={left.name}
              minScale={84 / 132}
              preferTwoLines
              maxSize={mainNames.maxSize}
              onFit={mainNames.onFitFirst}
            />
            <div className="pitside-evlogo">{eventLogoUrl ? <img src={eventLogoUrl} alt="" /> : null}</div>
            <PitsideName
              className="pitside-name is-right"
              text={right.name}
              minScale={84 / 132}
              preferTwoLines
              maxSize={mainNames.maxSize}
              onFit={mainNames.onFitSecond}
            />
            <div className={scoreClass("right")}>
              <span>{right.score}</span>
            </div>

            <TeamLogo className="pitside-tlogo is-left" side={left} />
            <TeamLogo className="pitside-tlogo is-right" side={right} />

            {second ? (
              <div className="pitside-field2">
                <TeamLogo className="pitside-f2-logo" side={second[0]} />
                <PitsideName
                  className="pitside-f2-name"
                  text={second[0].name}
                  minScale={48 / 80}
                  maxSize={stripNames.maxSize}
                  onFit={stripNames.onFitFirst}
                />
                <div className="pitside-f2-score">
                  <span>{second[0].score}</span>
                </div>
                <div className="pitside-f2-clock">{live.secondGameTimer ? formatClock(live.secondGameTimer.value) : ""}</div>
                <div className="pitside-f2-score">
                  <span>{second[1].score}</span>
                </div>
                <PitsideName
                  className="pitside-f2-name is-right"
                  text={second[1].name}
                  minScale={48 / 80}
                  maxSize={stripNames.maxSize}
                  onFit={stripNames.onFitSecond}
                />
                <TeamLogo className="pitside-f2-logo" side={second[1]} />
              </div>
            ) : null}
            <Credit className="pitside-credit" text={settings.pitsideCredit} logos={settings.pitsideCreditLogoAssetIds.map(assetUrl)} />
          </div>

          <div className={`pitside-clock${inBreak ? " is-break" : ""}${gameStarting ? " is-go" : ""}${urgent ? " is-urgent" : ""}`}>
            {showGameLeft ? (
              <div className="pitside-gameleft">
                GAME TIME LEFT:<b>{formatClock(live.gameTimer.value)}</b>
              </div>
            ) : null}
            {/* A new key each second in the last 10 s restarts the pulse. */}
            <div key={urgent ? clockSeconds : "clock"} className="pitside-digits">
              {formatClock(clockSeconds)}
            </div>
            <div className="pitside-rule" />
            {heldSide ? (
              <div className={`pitside-label is-held is-${heldSide}`}>
                {heldSide === "left" ? <HeldArrow side="left" /> : null}
                {heldWord}
                {heldSide === "right" ? <HeldArrow side="right" /> : null}
              </div>
            ) : (
              <div className={`pitside-label ${inBreak ? "is-break" : "is-game"}`}>{inBreak ? "BREAK" : "GAME"}</div>
            )}
          </div>
        </>
      ) : (
        <div className="pitside-idle">
          {eventLogoUrl ? <img className="pitside-idle-logo" src={eventLogoUrl} alt="" /> : null}
          {screen === "lost" ? (
            <div className="pitside-status">
              <i aria-hidden />
              SCOREBOARD RECONNECTING
            </div>
          ) : null}
          <Credit className="pitside-credit is-large" text={settings.pitsideCredit} logos={settings.pitsideCreditLogoAssetIds.map(assetUrl)} />
        </div>
      )}

      {playing ? (
        <PitsideMomentLayer key={playing.id} moment={playing} leftColor={settings.pitsideLeftColor} rightColor={settings.pitsideRightColor} logoUrl={assetUrl} words={eventWords} effects={effects} />
      ) : null}
    </div>
  );
}

/** Points at the team the base or towel is for. */
function HeldArrow({ side }: { side: "left" | "right" }) {
  return (
    <svg className="pitside-held-arrow" viewBox="0 0 10 12" aria-hidden>
      <path d={side === "left" ? "M10 0 L0 6 L10 12 Z" : "M0 0 L10 6 L0 12 Z"} fill="currentColor" />
    </svg>
  );
}

function TeamLogo({ className, side }: { className: string; side: Side }) {
  return (
    <div className={className}>
      {side.logoUrl ? (
        <img src={side.logoUrl} alt="" />
      ) : (
        <svg viewBox="0 0 200 200" aria-hidden>
          <circle cx="100" cy="100" r="92" fill="#1c2027" stroke="#3a3f49" strokeWidth="8" />
          <text x="100" y="128" textAnchor="middle" fontFamily="Bebas Neue" fontSize="96" fill="#fff">
            {side.name.trim().slice(0, 2).toUpperCase()}
          </text>
        </svg>
      )}
    </div>
  );
}

/** "Powered by Goro And Friends · malaysiapb.com": the lead-in up to "by " is dimmed, the rest bright. */
export function splitCredit(text: string): { lead: string; names: string } {
  const match = /^(.*?\bby\s+)(.+)$/i.exec(text.trim());
  return match ? { lead: match[1].trim(), names: match[2] } : { lead: "", names: text.trim() };
}

/** The sponsor names, split on "·": each can have its own logo (Settings → Pit TV). */
export function creditNames(text: string): string[] {
  return splitCredit(text)
    .names.split("·")
    .map((name) => name.trim())
    .filter(Boolean);
}

function Credit({ className, text, logos }: { className: string; text: string; logos: Array<string | null> }) {
  if (!text.trim()) return null;
  const { lead } = splitCredit(text);
  return (
    <div className={className}>
      {lead ? <span>{lead}</span> : null}
      {creditNames(text).map((name, index) => (
        <Fragment key={index}>
          {index > 0 ? <b>·</b> : null}
          <span className="pitside-credit-name">
            {logos[index] ? <img src={logos[index]!} alt="" /> : null}
            <b>{name}</b>
          </span>
        </Fragment>
      ))}
    </div>
  );
}

/** True for a moment after play starts (BREAK to GAME), so the clock can mark it. Not on load: only a change counts. */
function useGameStart(period: string | undefined) {
  const [starting, setStarting] = useState(false);
  const previous = useRef(period);
  useEffect(() => {
    const was = previous.current;
    previous.current = period;
    if (was !== "BREAK" || period !== "GAME") {
      setStarting(false);
      return;
    }
    setStarting(true);
    const timer = window.setTimeout(() => setStarting(false), 1400);
    return () => window.clearTimeout(timer);
  }, [period]);
  return starting;
}
