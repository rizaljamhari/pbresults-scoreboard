import { useEffect, useLayoutEffect, useReducer, useRef, type CSSProperties } from "react";
import { fitTextToBox } from "../FitText";
import { matchTeamName } from "../../../shared/teamMatching";
import { formatClock } from "../../../shared/normalize";
import type { AppSettings, NormalizedLiveState, StoredAsset, TeamRecord } from "../../../shared/theme";

export type PitsideScreenProps = {
  live: NormalizedLiveState | null;
  /** The scoreboard has been unreachable long enough to say so (the page applies the grace period). */
  reconnecting: boolean;
  settings: Pick<AppSettings, "pitsideLogoAssetId" | "pitsideLeftColor" | "pitsideRightColor" | "pitsideCredit">;
  /** The on-air theme's event logo, used unless the Pit TV setting overrides it. */
  themeEventLogoAssetId: string | null;
  assets: StoredAsset[];
  teams: TeamRecord[];
};

type Side = { name: string; score: number; logoUrl: string | null };

/** The pit TV screen at 1920×1080: pure rendering from live state and settings. See docs/pitside-view-technical-plan.md. */
export function PitsideScreen({ live, reconnecting, settings, themeEventLogoAssetId, assets, teams }: PitsideScreenProps) {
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
  // The registry only matches the main game's names, so the second field's logos are looked up here.
  const secondTeams = live && Array.isArray(live.secondGame) && live.secondGame.length >= 2 ? live.secondGame : null;
  const second = secondTeams?.slice(0, 2).map((team): Side => ({ name: team.name, score: team.score, logoUrl: teamLogo(matchTeamName(team.name, teams).team) }));

  const inBreak = live?.period === "BREAK";
  const clockSeconds = live ? (inBreak ? live.breakTimer.value : live.gameTimer.value) : 0;
  const urgent = Boolean(live && !inBreak && live.gameTimer.state === 2 && live.gameTimer.value <= 10);
  const showGameLeft = Boolean(live && inBreak && live.gameTimer.value > 0);

  const style = { "--pit-left": settings.pitsideLeftColor, "--pit-right": settings.pitsideRightColor } as CSSProperties;

  return (
    <div className={`pitside-stage is-${screen}`} style={style}>
      <div className="pitside-ambient" aria-hidden />

      {screen === "board" && left && right && live ? (
        <>
          <div className="pitside-board">
            <div className="pitside-score is-left">{left.score}</div>
            <PitsideName className="pitside-name is-left" text={left.name} minScale={84 / 132} />
            <div className="pitside-evlogo">{eventLogoUrl ? <img src={eventLogoUrl} alt="" /> : null}</div>
            <PitsideName className="pitside-name is-right" text={right.name} minScale={84 / 132} />
            <div className="pitside-score is-right">{right.score}</div>

            <TeamLogo className="pitside-tlogo is-left" side={left} />
            <TeamLogo className="pitside-tlogo is-right" side={right} />

            {second ? (
              <div className="pitside-field2">
                <TeamLogo className="pitside-f2-logo" side={second[0]} />
                <PitsideName className="pitside-f2-name" text={second[0].name} minScale={48 / 80} />
                <div className="pitside-f2-score is-left">{second[0].score}</div>
                <div className="pitside-f2-clock">{live.secondGameTimer ? formatClock(live.secondGameTimer.value) : ""}</div>
                <div className="pitside-f2-score is-right">{second[1].score}</div>
                <PitsideName className="pitside-f2-name is-right" text={second[1].name} minScale={48 / 80} />
                <TeamLogo className="pitside-f2-logo" side={second[1]} />
              </div>
            ) : null}
            <Credit className="pitside-credit" text={settings.pitsideCredit} />
          </div>

          <div className={`pitside-clock${inBreak ? " is-break" : ""}${urgent ? " is-urgent" : ""}`}>
            <div className="pitside-digits">{formatClock(clockSeconds)}</div>
            <div className="pitside-rule" />
            <div className={`pitside-label ${inBreak ? "is-break" : "is-game"}`}>{inBreak ? "BREAK" : "GAME"}</div>
            {showGameLeft ? (
              <div className="pitside-gameleft">
                GAME LEFT<b>{formatClock(live.gameTimer.value)}</b>
              </div>
            ) : null}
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
          <Credit className="pitside-credit is-large" text={settings.pitsideCredit} />
        </div>
      )}
    </div>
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

function Credit({ className, text }: { className: string; text: string }) {
  if (!text.trim()) return null;
  const { lead, names } = splitCredit(text);
  return (
    <div className={className}>
      {lead ? <span>{lead}</span> : null}
      <b>{names}</b>
    </div>
  );
}

/**
 * A team name that keeps the largest size that fits on one line, down to `minScale`; then wraps to two lines and
 * shrinks further; a single word too long for even that is clipped with an ellipsis. Names have no character cap.
 */
function PitsideName({ className, text, minScale }: { className: string; text: string; minScale: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [, remeasure] = useReducer((tick: number) => tick + 1, 0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.classList.remove("is-two-lines");
    fitTextToBox(element, minScale, false);
    if (element.scrollWidth > element.clientWidth + 0.5) {
      element.classList.add("is-two-lines");
      fitTextToBox(element, minScale * 0.7, true);
    }
  });

  // A web font that finishes loading changes the text's width without a render.
  useEffect(() => {
    if (typeof document === "undefined" || !document.fonts) return;
    document.fonts.addEventListener("loadingdone", remeasure);
    return () => document.fonts.removeEventListener("loadingdone", remeasure);
  }, []);

  return (
    <div className={className}>
      <span ref={ref} className="pitside-fit">
        {text}
      </span>
    </div>
  );
}
