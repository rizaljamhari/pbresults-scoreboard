import { useEffect, useState } from "react";
import { useAppEvents } from "../appEvents";
import { useAssets, useLiveState, useRuntimeVersionWatcher, useSettings, useTeams, useTheme } from "../hooks";
import { ScaledCanvasFrame } from "../components/ScaledCanvasFrame";
import { PitsideScreen } from "../components/pitside/PitsideScreen";
import { usePitsideMoments } from "../components/pitside/pitsideMoments";
import { eventWordsFromTheme, type PitsideEffects } from "../components/pitside/PitsideMomentLayer";
import { useOverlayReporter } from "../overlayReporter";
import "../pitside.css";

/** How long the scoreboard must be unreachable before the pit TVs say so; one missed poll never flashes it. */
export const RECONNECTING_AFTER_MS = 5_000;

/** The pit TV screen. Same live data as the overlay; its own fixed layout. */
export function PitsidePage() {
  useRuntimeVersionWatcher();
  const settings = useSettings();
  const live = useLiveState(true, settings.data?.pollIntervalMs);
  const assets = useAssets();
  const teams = useTeams();
  // The on-air theme, for its event logo; refreshed when a theme is saved or put on air.
  const theme = useTheme(settings.data?.publishedThemeId ?? undefined, true);
  const appEvents = useAppEvents();
  // Themes set the event logo either as its image or as its background image; use whichever is set.
  const eventLogo = theme.data?.components.eventLogo;
  const themeEventLogo = eventLogo?.assetId ?? (eventLogo?.backgroundImageMode === "asset" ? eventLogo.backgroundImageAssetId : null) ?? null;
  useOverlayReporter("pitside", null, live.data);
  const moment = usePitsideMoments(live.data, settings.data?.pitsideAnimations ?? true);

  // The server lost the feed, or this TV lost the server (stream down and the fallback poll failing too).
  const unreachable =
    live.data?.sourceStatus === "error" ||
    live.data?.sourceStatus === "paused" ||
    (appEvents?.connectionState === "disconnected" && Boolean(live.error));
  const reconnecting = useHeldFor(unreachable, RECONNECTING_AFTER_MS);
  // A TV that crops differently from the others can override the setting with ?inset= in its URL.
  const inset = edgeInsetFromUrl() ?? settings.data?.pitsideEdgeInset ?? 0;
  const guides = useEdgeGuides();
  // Same for animation quality: /pitside?fx=best on a laptop while the TVs keep the setting.
  const effects = effectsFromUrl() ?? settings.data?.pitsideEffects ?? "normal";

  return (
    <div className="pitside-page">
      <ScaledCanvasFrame width={1920} height={1080} className="pitside-frame" mode="contain">
        <div className="pitside-inset" style={inset ? { transform: `scale(${1 - (2 * inset) / 100})` } : undefined}>
          {settings.data ? (
            <PitsideScreen
              live={live.data}
              reconnecting={reconnecting}
              moment={moment}
              effects={effects}
              settings={settings.data}
              themeEventLogoAssetId={themeEventLogo}
              eventWords={theme.data ? eventWordsFromTheme(theme.data) : undefined}
              assets={assets.data ?? []}
              teams={teams.data ?? []}
            />
          ) : null}
          {guides ? <div className="pitside-guides" aria-hidden /> : null}
        </div>
      </ScaledCanvasFrame>
    </div>
  );
}

/** True once `value` has stayed true for `ms`; false again as soon as it is false. */
function useHeldFor(value: boolean, ms: number) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!value) {
      setHeld(false);
      return;
    }
    const timer = window.setTimeout(() => setHeld(true), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return held;
}

/** `/pitside?inset=3`: percent kept clear on every side, for a TV that crops the picture. */
function edgeInsetFromUrl() {
  const raw = new URLSearchParams(window.location.search).get("inset");
  const value = Number(raw);
  return raw !== null && raw.trim() !== "" && Number.isFinite(value) ? Math.min(10, Math.max(0, value)) : null;
}

/** `/pitside?fx=low`: this screen's animation quality, whatever the setting says. */
function effectsFromUrl(): PitsideEffects | null {
  const raw = new URLSearchParams(window.location.search).get("fx");
  return raw === "best" || raw === "normal" || raw === "low" ? raw : null;
}

/** Operations' "Show edge guides": a frame on the very edge of the picture, so the crew can see what the TV crops. */
function useEdgeGuides() {
  const events = useAppEvents();
  const [show, setShow] = useState(false);
  useEffect(() => events?.subscribePitsideCue((command) => command.cue === "guides" && setShow(command.show)), [events]);
  return show;
}
