import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import * as Popover from "@radix-ui/react-popover";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpRight,
  Cable,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  Database,
  Ellipsis,
  ImageOff,
  Info,
  Layers,
  MonitorDot,
  MonitorPlay,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Replace,
  Sparkles,
  TriangleAlert,
  Volume2,
  VolumeX,
  Waves
} from "lucide-react";
import { formatClock } from "../../shared/normalize";
import { normalizeTeamName } from "../../shared/teamMatching";
import type { AppSettings, NormalizedLiveState, TeamMatchResult, TeamRecord, ThemeDefinition } from "../../shared/theme";
import { ApiError, api } from "../api";
import { useAssets, useLiveState, useNow, useOperatorTextState, useOverlayState, useRehearsal, useRuntimeInfo, useScoreboardState, useSettings, useTeams, useThemes } from "../hooks";
import { feedShowsRunningMatch } from "../../shared/rehearsal";
import { RehearsalPanel } from "../components/RehearsalPanel";
import { formatAge as formatOverlayAge, summarizeOverlays, type OverlayClient, type OverlayState } from "../../shared/overlayHealth";
import { showToast } from "../toast";
import { useEntranceCueToken } from "../appEvents";
import { Button, Chip, Dot, Grow, Menu, Toolbar, type Tone } from "../components/admin/kit";
import { OnAirStrip, type StripMarker } from "../components/OnAirStrip";
import { sideNeedsPick, useTeamPickAlert } from "../teamPickAlert";
import { confirmAction, modalPromptOpen } from "../confirm";
import { searchTeams } from "./teamSearch";
import { ManualMatchPanel } from "./ManualMatchPanel";
import { PitsideControls } from "./PitsideControls";
import { WebsitePublishControl } from "../components/WebsitePublishControl";
import { NowPlayingControl } from "../components/NowPlayingControl";

type WarningItem = {
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
};

type LogoResolution = {
  key: "registry" | "slotFallback" | "eventLogo" | "missing" | "unknown";
  label: string;
  tone: "ok" | "warning" | "info";
};

type ReadinessCheck = {
  label: string;
  ok: boolean;
  detail: string;
};

function formatTimestamp(value: string | null) {
  if (!value) {
    return "Never";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium"
  }).format(date);
}

function formatAge(value: string | null) {
  if (!value) {
    return "No successful fetch yet";
  }

  const ageMs = Date.now() - Date.parse(value);
  if (Number.isNaN(ageMs) || ageMs < 0) {
    return "Unknown age";
  }
  const seconds = Math.floor(ageMs / 1000);
  if (seconds < 5) {
    return "Just now";
  }
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

function isLocalBrowserHost(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function eventLabel(event: NormalizedLiveState["teamEvent"]) {
  switch (event) {
    case "towel-home":
      return "Towel on home";
    case "towel-away":
      return "Towel on away";
    case "base-home":
      return "Base point to home";
    case "base-away":
      return "Base point to away";
    default:
      return "None";
  }
}


type GoLiveIssue = {
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
  cause: string;
  fix: string;
  /** One button that does the fix, e.g. copy the live URL. */
  action?: { label: string; onClick: () => void };
};

const ISSUE_SEVERITY_RANK: Record<GoLiveIssue["severity"], number> = {
  critical: 3,
  warning: 2,
  info: 1
};


// Which root cause an issue belongs to, so one outage does not surface as several cards.
const ISSUE_GROUPS: Record<string, { key: string; title?: string; fix?: string }> = {
  "Live feed unreachable": { key: "feed" },
  "Upstream reachable": { key: "feed" },
  "No data from the feed yet": { key: "feed" },
  "Waiting for the feed": { key: "feed" },
  "Feed data is out of date": { key: "feed" },
  "Live data fresh": { key: "feed" },
  "Left team needs confirmation": { key: "teams", title: "Team names need confirmation", fix: "Pick the team for each side in Team names on air." },
  "Right team needs confirmation": { key: "teams", title: "Team names need confirmation", fix: "Pick the team for each side in Team names on air." },
  "Left team resolved": { key: "teams", title: "Team names need confirmation", fix: "Pick the team for each side in Team names on air." },
  "Right team resolved": { key: "teams", title: "Team names need confirmation", fix: "Pick the team for each side in Team names on air." },
  "Left team has no logo": { key: "logos", title: "Team logos missing" },
  "Right team has no logo": { key: "logos", title: "Team logos missing" },
  "Logo coverage": { key: "logos", title: "Team logos missing" },
  "Both teams show the event logo": { key: "logos", title: "Team logos missing" }
};

function groupIssuesByCause(issues: GoLiveIssue[]) {
  const groups = new Map<string, GoLiveIssue[]>();
  for (const issue of issues) {
    const key = ISSUE_GROUPS[issue.title]?.key ?? issue.title;
    groups.set(key, [...(groups.get(key) ?? []), issue]);
  }

  return Array.from(groups.values())
    .map((members) => {
      const lead = [...members].sort((a, b) => ISSUE_SEVERITY_RANK[b.severity] - ISSUE_SEVERITY_RANK[a.severity])[0];
      const group = members.length > 1 ? ISSUE_GROUPS[lead.title] : undefined;
      // Keep each distinct fact once: drop details another member already states in full.
      const unique = Array.from(new Set(members.map((member) => member.detail.trim().replace(/\.$/, "")).filter(Boolean)));
      const details = unique.filter((detail) => !unique.some((other) => other !== detail && other.includes(detail)));
      const detail = details.map((item) => `${item}.`).join(" ");
      return {
        ...lead,
        title: group?.title ?? lead.title,
        detail,
        // A cause that only repeated the detail would now repeat it twice.
        cause: lead.cause === lead.detail ? detail : lead.cause,
        fix: group?.fix ?? lead.fix
      };
    })
    .sort((a, b) => ISSUE_SEVERITY_RANK[b.severity] - ISSUE_SEVERITY_RANK[a.severity]);
}

function describeFeed(live: NormalizedLiveState | null, settings: AppSettings) {
  if (!live) {
    return { label: "Connecting", variant: "info" as const, detail: "Waiting for the first live state." };
  }
  if (settings.liveSource === "manual") {
    return { label: "Manual scoring", variant: "success" as const, detail: "Scores and clocks come from this page, not a feed." };
  }
  const age = live.fetchedAt ? formatAge(live.fetchedAt).toLowerCase() : null;
  if (!settings.pollEnabled || live.sourceStatus === "paused") {
    return {
      label: "Paused",
      variant: "warning" as const,
      detail: age ? `Polling stopped. Overlay holds data from ${age}.` : "Polling stopped before any data arrived."
    };
  }
  if (live.sourceStatus === "error") {
    return {
      label: "Feed error",
      variant: "critical" as const,
      detail: age ? `Overlay holds data from ${age}.` : "No data received yet. Overlay shows placeholders."
    };
  }
  if (live.sourceStatus === "idle" || !live.fetchedAt) {
    return { label: "Connecting", variant: "warning" as const, detail: "No data received yet. Overlay shows placeholders." };
  }
  const staleThresholdMs = Math.max(settings.pollIntervalMs * 4, 5000);
  if (Date.now() - Date.parse(live.fetchedAt) > staleThresholdMs) {
    return { label: "Stale", variant: "warning" as const, detail: `Last update ${age}.` };
  }
  return { label: "Live", variant: "success" as const, detail: `Updated ${age}.` };
}


function normalizeReadinessIssue(check: ReadinessCheck): Pick<GoLiveIssue, "severity" | "title" | "detail"> {
  switch (check.label) {
    case "Upstream reachable":
      return {
        severity: "warning",
        title: "Live feed unreachable",
        detail: check.detail
      };
    case "Polling enabled":
      return {
        severity: "warning",
        title: "Polling is stopped",
        detail: check.detail
      };
    case "Live data fresh":
      return {
        severity: "warning",
        title: check.detail === "No successful fetch yet." ? "No data from the feed yet" : "Feed data is out of date",
        detail: check.detail
      };
    case "Published theme ready":
      return {
        severity: "critical",
        title: "No theme on air",
        detail: check.detail
      };
    case "Left team resolved":
      return {
        severity: "warning",
        title: "Left team needs confirmation",
        detail: check.detail
      };
    case "Right team resolved":
      return {
        severity: "warning",
        title: "Right team needs confirmation",
        detail: check.detail
      };
    case "Logo coverage":
      return {
        severity: "warning",
        title: "Logo coverage",
        detail: check.detail
      };
    default:
      return {
        severity: "warning",
        title: check.label,
        detail: check.detail
      };
  }
}

function issueGuidance(title: string, detail: string) {
  switch (title) {
    case "Live feed unreachable":
      return {
        cause: "The PBResults live feed can't be reached, or it is returning errors.",
        fix: "Check the PBResults machine and the network, confirm the feed address in Settings, then press Refresh now."
      };
    case "Feed data is out of date":
    case "Live data fresh":
      return {
        cause: "No new update has arrived for longer than a few polling cycles.",
        fix: "Leave polling on, check the connection to the PBResults machine, and wait for the next update."
      };
    case "Polling is stopped":
    case "Polling enabled":
      return {
        cause: "The app has stopped asking PBResults for updates, so the overlay is frozen.",
        fix: "Press Start polling at the top of this page; the status changes to Live."
      };
    case "No data from the feed yet":
    case "Waiting for the feed":
      return {
        cause: "The app has not received any data from PBResults since it started.",
        fix: "Confirm the feed address in Settings and the network, keep polling on, then press Refresh now."
      };
    case "Left team needs confirmation":
    case "Right team needs confirmation":
    case "Left team resolved":
    case "Right team resolved":
      return {
        cause: detail,
        fix: "Pick the team in Team names on air, from the suggestion or the search."
      };
    case "Left team has no logo":
    case "Right team has no logo":
    case "Logo coverage":
      return {
        cause: detail,
        fix: "Add the logo in Teams, or set a fallback image for the logo slot in the theme editor."
      };
    case "No theme on air":
    case "Published theme ready":
      return {
        cause: detail,
        fix: "Open Themes and publish the theme this event uses."
      };
    case "Upstream reachable":
      return {
        cause: detail,
        fix: "Check the PBResults machine is running and reachable at the feed address in Settings."
      };
    default:
      return {
        cause: detail,
        fix: "Resolve it in the matching section of this page before going on air."
      };
  }
}

function resolveLogoSource(
  side: "left" | "right",
  theme: ThemeDefinition | null,
  live: NormalizedLiveState | null
): LogoResolution {
  if (!theme || !live) {
    return {
      key: "unknown",
      label: "Waiting for theme or live data",
      tone: "info"
    };
  }

  const component = side === "left" ? theme.components.homeTeamLogo : theme.components.awayTeamLogo;
  const team = side === "left" ? live.displayLeftTeamMatch.team : live.displayRightTeamMatch.team;
  const registryHasLogo = Boolean(team?.logoAssetId ?? team?.alternateLogoAssetId);
  const slotFallbackHasLogo = Boolean(component.assetId);
  const eventLogoHasLogo = Boolean(theme.components.eventLogo.assetId);

  if (registryHasLogo) {
    return {
      key: "registry",
      label: "Matched team logo",
      tone: "ok"
    };
  }

  switch (component.teamLogoFallbackMode) {
    case "eventLogo":
      return eventLogoHasLogo
        ? { key: "eventLogo", label: "Event logo fallback", tone: "warning" }
        : { key: "missing", label: "Event logo fallback missing", tone: "warning" };
    case "slotFallbackThenEventLogo":
      if (slotFallbackHasLogo) {
        return { key: "slotFallback", label: "Slot fallback logo", tone: "warning" };
      }
      if (eventLogoHasLogo) {
        return { key: "eventLogo", label: "Event logo fallback", tone: "warning" };
      }
      return { key: "missing", label: "No fallback logo available", tone: "warning" };
    case "slotFallback":
      return slotFallbackHasLogo
        ? { key: "slotFallback", label: "Slot fallback logo", tone: "warning" }
        : { key: "missing", label: "No slot fallback logo", tone: "warning" };
    case "none":
    default:
      return { key: "missing", label: "No logo fallback enabled", tone: "warning" };
  }
}

function buildWarnings(
  settings: AppSettings,
  live: NormalizedLiveState | null,
  theme: ThemeDefinition | null,
  leftLogo: LogoResolution,
  rightLogo: LogoResolution
) {
  const warnings: WarningItem[] = [];
  // Manual scoring has no feed to reach or keep fresh, and its teams are chosen on this page.
  const manual = settings.liveSource === "manual";

  if (!settings.pollEnabled && !manual) {
    warnings.push({
      severity: "warning",
      title: "Polling is stopped",
      detail: "No new data is fetched until polling starts again."
    });
  }

  if (!theme) {
    warnings.push({
      severity: "critical",
      title: "No theme on air",
      detail: "The live overlay has no theme to show."
    });
  }

  if (!live) {
    warnings.push({
      severity: "warning",
      title: "Waiting for the feed",
      detail: "No live data has arrived yet."
    });
    return warnings;
  }

  if (live.sourceStatus === "error" && !manual) {
    warnings.push({
      severity: "critical",
      title: "Live feed unreachable",
      detail: live.errorMessage ?? "The PBResults live feed could not be reached."
    });
  }

  if (live.sourceStatus === "idle" && !manual) {
    warnings.push({
      severity: "warning",
      title: "No data from the feed yet",
      detail: "Waiting for the first update from PBResults."
    });
  }

  if (!manual && live.displayLeftTeamMatch.status !== "matched" && live.displayLeftTeamMatch.inputName.trim()) {
    warnings.push({
      severity: live.displayLeftTeamMatch.status === "uncertain" ? "warning" : "critical",
      title: "Left team needs confirmation",
      detail: `The feed sent “${live.displayLeftTeamMatch.inputName}” and no team is picked, so it shows on air as sent.`
    });
  }

  if (!manual && live.displayRightTeamMatch.status !== "matched" && live.displayRightTeamMatch.inputName.trim()) {
    warnings.push({
      severity: live.displayRightTeamMatch.status === "uncertain" ? "warning" : "critical",
      title: "Right team needs confirmation",
      detail: `The feed sent “${live.displayRightTeamMatch.inputName}” and no team is picked, so it shows on air as sent.`
    });
  }

  if (leftLogo.key === "missing") {
    warnings.push({
      severity: "warning",
      title: "Left team has no logo",
      detail: leftLogo.label
    });
  }

  if (rightLogo.key === "missing") {
    warnings.push({
      severity: "warning",
      title: "Right team has no logo",
      detail: rightLogo.label
    });
  }

  if (leftLogo.key === "eventLogo" && rightLogo.key === "eventLogo") {
    warnings.push({
      severity: "info",
      title: "Both teams show the event logo",
      detail: "Viewers may not tell the teams apart when both show the same image."
    });
  }

  const staleThresholdMs = Math.max(settings.pollIntervalMs * 4, 5000);
  if (!manual && live.fetchedAt && Date.now() - Date.parse(live.fetchedAt) > staleThresholdMs && live.sourceStatus !== "paused") {
    warnings.push({
      severity: "warning",
      title: "Feed data is out of date",
      detail: `Last successful fetch was ${formatAge(live.fetchedAt)}.`
    });
  }

  return warnings;
}

function describeResolution(match: TeamMatchResult, rememberedLiveName: boolean) {
  if (!match.inputName.trim()) {
    return { label: "Waiting", variant: "info" as const, hint: "No team name from the feed yet." };
  }
  if (match.resolutionSource === "manual") {
    return { label: "Override", variant: "success" as const, hint: "You picked this team for the current live name." };
  }
  if (rememberedLiveName) {
    return { label: "Remembered", variant: "success" as const, hint: null };
  }
  if (match.status === "matched") {
    return { label: "Matched", variant: "success" as const, hint: null };
  }
  if (match.status === "uncertain") {
    return { label: "Check", variant: "warning" as const, hint: "Not certain. Confirm the suggestion or search for the right team." };
  }
  return { label: "No match", variant: "critical" as const, hint: "Pick the team for this name." };
}

function feedTone(variant: ReturnType<typeof describeFeed>["variant"]): Tone {
  return variant === "success" ? "ok" : variant === "critical" ? "critical" : variant === "warning" ? "warning" : "blue";
}

function statusTone(variant: ReturnType<typeof describeResolution>["variant"]): Tone {
  return variant === "success" ? "ok" : variant === "critical" ? "critical" : variant === "warning" ? "warning" : "neutral";
}

function FactList({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="pba-facts">
      {items.map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function Disclosure({
  icon,
  title,
  summary,
  children,
  id
}: {
  icon: React.ReactNode;
  title: string;
  summary: string;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <details className="pba-disclose" id={id}>
      <summary>
        {icon}
        <b>{title}</b>
        <span className="pba-muted">{summary}</span>
        <ChevronDown className="pba-disclose-chevron" aria-hidden />
      </summary>
      <div className="pba-disclose-body">{children}</div>
    </details>
  );
}

function ago(value: string, now: number) {
  return formatOverlayAge(now - Date.parse(value));
}

const CONNECTION_COPY: Record<OverlayClient["connection"], string> = {
  connected: "connected",
  stale: "not responding",
  lost: "lost",
  closed: "closed"
};

const PAGE_LABEL: Record<OverlayClient["page"], string> = { live: "Live", preview: "Preview", pitside: "Pit TV" };

function pitsideSummary(state: OverlayState | null) {
  const count = state?.clients.filter((client) => client.page === "pitside" && client.connection === "connected").length ?? 0;
  return count ? `${count} connected · tests, edge fit` : "None connected · tests, edge fit";
}

/** Every page showing the overlay: what it renders and when it last reported. */
function OverlayPages({ state, now }: { state: OverlayState | null; now: number }) {
  if (!state) {
    return <p className="pba-hint">Checking…</p>;
  }
  if (!state.clients.length) {
    return <p className="pba-hint">No page has loaded the overlay since the server started.</p>;
  }
  return (
    <>
      <ul className="pba-overlay-pages">
        {state.clients.map((client) => {
          const tone =
            client.connection === "lost" || client.connection === "stale"
              ? "critical"
              : client.connection === "closed"
                ? undefined
                : client.issues.length
                  ? "warning"
                  : client.page === "live"
                    ? "live"
                    : undefined;
          const issues = new Set(client.issues.map((issue) => issue.code));
          const report = client.report;
          const status =
            client.connection === "connected"
              ? report?.visibility === "hidden"
                ? "in background"
                : `connected ${ago(client.firstSeenAt, now)}`
              : `${CONNECTION_COPY[client.connection]} ${ago(client.lastSeenAt, now)} ago`;
          return (
            <li key={client.clientId} className={`pba-overlay-page is-${client.connection}`}>
              <Dot tone={tone} flat />
              <div>
                <div className="pba-overlay-page-head">
                  <b>
                    {PAGE_LABEL[client.page]} · {client.local ? "This computer" : client.remoteAddress}
                  </b>
                  <span className="pba-hint">{status}</span>
                </div>
                <dl className="pba-overlay-page-facts">
                  <dt>Browser</dt>
                  <dd>{client.browser}</dd>
                  <dt>Theme</dt>
                  <dd className={issues.has("wrong-theme") || issues.has("outdated-theme") ? "is-warn" : undefined}>
                    {client.themeName ?? report?.themeId ?? "—"}
                    {issues.has("outdated-theme") ? " · older save" : ""}
                  </dd>
                  <dt>Live data</dt>
                  <dd className={issues.has("behind") ? "is-warn" : undefined}>
                    {client.lagMs === null ? (report?.liveSourceStatus === "ok" ? "—" : "feed not live") : `${Math.round(client.lagMs / 1000)} s behind the server`}
                    {report?.transport === "fallback" ? " · polling" : ""}
                  </dd>
                  <dt>Size</dt>
                  <dd>{report ? `${report.viewport.width} × ${report.viewport.height}` : "—"}</dd>
                  {issues.has("old-version") ? (
                    <>
                      <dt>Version</dt>
                      <dd className="is-warn">{report?.appVersion} (older)</dd>
                    </>
                  ) : null}
                </dl>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="pba-hint">Shows what each page renders and when it last reported. Whether vMix has the input on Program is not visible from here.</p>
    </>
  );
}

/**
 * Finds a team by typing. Enter uses the highlighted team for this match; Shift+Enter also remembers the feed name.
 * Shared by the inline picker (when a name needs a team) and the Change team popover.
 */
function TeamPicker({
  side,
  inputName,
  teams,
  logoFor,
  suggestions,
  disabled,
  autoFocus,
  createName,
  onPick,
  onCreate
}: {
  side: "left" | "right";
  inputName: string;
  teams: TeamRecord[];
  logoFor: (team: Pick<TeamRecord, "logoAssetId" | "alternateLogoAssetId"> | null | undefined) => string | undefined;
  suggestions: TeamMatchResult["candidates"];
  disabled: boolean;
  /** Only the Change team popover takes focus; the inline picker must never pull focus away mid-typing. */
  autoFocus: boolean;
  /** Offered when the feed name has no team: creates one with that name and puts it on air. */
  createName: string | null;
  onPick: (teamId: string, remember: boolean) => void;
  onCreate: () => void;
}) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [remember, setRemember] = useState(false);
  const searched = useMemo(() => searchTeams(teams, query), [query, teams]);
  const byId = useMemo(() => new Map(teams.map((team) => [team.id, team])), [teams]);
  const options = query.trim()
    ? searched.map((result) => ({ id: result.team.id, name: result.team.canonicalName, tag: result.via ? `as ${result.via}` : null, team: result.team }))
    : suggestions.map((candidate) => ({
        id: candidate.teamId,
        name: candidate.teamName,
        tag: `${Math.round(candidate.confidence * 100)}%`,
        team: byId.get(candidate.teamId) ?? null
      }));
  const listId = `team-picker-${side}`;

  function pick(index: number, rememberName: boolean) {
    const target = options[index];
    if (!target || disabled) return;
    onPick(target.id, rememberName);
    setQuery("");
  }

  return (
    <div className="pba-picker">
      <input
        className="pba-input"
        role="combobox"
        aria-expanded={options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={`Search a team for the ${side} side`}
        aria-activedescendant={options[highlight] ? `${listId}-${options[highlight].id}` : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        placeholder="Search teams, short names, match names"
        value={query}
        disabled={disabled}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && options.length) {
            event.preventDefault();
            setHighlight((current) => (current + 1) % options.length);
          } else if (event.key === "ArrowUp" && options.length) {
            event.preventDefault();
            setHighlight((current) => (current - 1 + options.length) % options.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            pick(highlight, remember || event.shiftKey);
          } else if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            setQuery("");
          }
        }}
      />
      <ul id={listId} role="listbox" className="pba-picker-list" aria-label={query.trim() ? "Matching teams" : "Suggested teams"}>
        {options.length === 0 ? (
          <li className="pba-picker-empty">{query.trim() ? `No active team matches “${query.trim()}”.` : "Type to search the team registry."}</li>
        ) : (
          options.map((option, index) => {
            const logo = logoFor(option.team);
            return (
              <li
                key={option.id}
                id={`${listId}-${option.id}`}
                role="option"
                aria-selected={index === highlight}
                className="pba-picker-option"
                onMouseEnter={() => setHighlight(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(index, remember || event.shiftKey);
                }}
              >
                <span className="pba-picker-logo">{logo ? <img src={logo} alt="" /> : null}</span>
                <span className="pba-picker-name">{option.name}</span>
                {option.tag ? <span className="pba-picker-tag">{option.tag}</span> : null}
              </li>
            );
          })
        )}
      </ul>
      {createName ? (
        <button type="button" className="pba-picker-create" disabled={disabled} onClick={onCreate}>
          <Plus aria-hidden />
          Create team “{createName}”
        </button>
      ) : null}
      <label className="pba-picker-remember">
        <input className="pba-check" type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
        <span>
          Remember “{inputName || "this name"}”
          <span className="pba-hint">Next time the feed sends it, the same team is picked automatically.</span>
        </span>
      </label>
      <div className="pba-picker-keys pba-hint">
        <kbd>↵</kbd> Use for this match <kbd>⇧↵</kbd> Use and remember
      </div>
    </div>
  );
}

function TeamSide({
  side,
  match,
  renderedName,
  teams,
  logoFor,
  resolving,
  clearing,
  canCreate,
  onApply,
  onClear,
  onCreate
}: {
  side: "left" | "right";
  match: TeamMatchResult;
  renderedName: string;
  teams: TeamRecord[];
  logoFor: (team: Pick<TeamRecord, "logoAssetId" | "alternateLogoAssetId"> | null | undefined) => string | undefined;
  resolving: boolean;
  clearing: boolean;
  canCreate: boolean;
  onApply: (teamId: string, remember: boolean) => void;
  onClear: () => void;
  onCreate: () => void;
}) {
  const hasInput = Boolean(match.inputName.trim());
  const manualOverrideActive = match.resolutionSource === "manual";
  const rememberedLiveName = Boolean(match.resolutionSource === "automatic" && match.team?.liveMatchNames.includes(match.matchedAlias ?? ""));
  const needsPick = hasInput && match.status !== "matched" && !manualOverrideActive;
  const status = describeResolution(match, rememberedLiveName);
  const [changing, setChanging] = useState(false);

  // Close the picker whenever the live name or its resolution changes underneath the operator.
  const resolutionKey = `${match.inputName}|${match.status}|${match.resolutionSource}|${match.teamId ?? ""}`;
  const previousKeyRef = useRef(resolutionKey);
  useEffect(() => {
    if (previousKeyRef.current !== resolutionKey) {
      previousKeyRef.current = resolutionKey;
      setChanging(false);
    }
  }, [resolutionKey]);

  const busy = resolving || !hasInput;
  const label = status.label === "Override" ? "Picked by you" : status.label === "Check" ? "Not sure" : status.label;
  const logo = logoFor(match.team);
  const pickHint =
    match.status === "uncertain" && match.candidates[0]
      ? `Looks like ${match.candidates[0].teamName}. Confirm it, or search for the right team.`
      : match.status === "unmatched"
        ? "Nothing in Teams looks like this name."
        : status.hint;
  const picker = (
    <TeamPicker
      side={side}
      inputName={match.inputName}
      teams={teams}
      logoFor={logoFor}
      suggestions={(needsPick ? match.candidates : match.candidates.filter((candidate) => candidate.teamId !== match.teamId)).slice(0, 3)}
      disabled={busy}
      autoFocus={!needsPick}
      createName={needsPick && match.status === "unmatched" && canCreate ? match.inputName.trim() : null}
      onPick={(teamId, remember) => {
        setChanging(false);
        onApply(teamId, remember);
      }}
      onCreate={onCreate}
    />
  );

  return (
    <div className={needsPick ? "pba-team-side needs-pick" : "pba-team-side"}>
      <div className="pba-side-label">
        {side === "left" ? <ArrowLeftToLine aria-hidden /> : <ArrowRightToLine aria-hidden />}
        {side === "left" ? "Left team" : "Right team"}
        <Chip tone={statusTone(status.variant)}>{label}</Chip>
      </div>

      {hasInput ? (
        <div className="pba-team-id">
          <span className={logo ? "pba-team-logo" : "pba-team-logo is-empty"}>{logo ? <img src={logo} alt="" /> : <ImageOff aria-hidden />}</span>
          <div className="pba-team-text">
            <div className={match.team ? "pba-team-name" : "pba-team-name is-missing"}>{match.team?.canonicalName ?? "No team yet"}</div>
            <div className="pba-feed-name">
              Feed sends <code>{match.inputName}</code>
              {match.team ? null : " · on air as typed"}
            </div>
          </div>
        </div>
      ) : (
        <p className="pba-hint">{status.hint}</p>
      )}

      {needsPick ? (
        <>
          <p className={match.status === "unmatched" ? "pba-side-hint is-critical" : "pba-side-hint"}>{pickHint}</p>
          {picker}
        </>
      ) : hasInput ? (
        <div className="pba-team-actions">
          <Popover.Root open={changing} onOpenChange={setChanging}>
            <Popover.Trigger asChild>
              <Button disabled={busy}>
                <Replace aria-hidden />
                Change team
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="pba-scope pba-pop pba-picker-pop" align="start" sideOffset={6}>
                {picker}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          {manualOverrideActive ? (
            <Button variant="text" onClick={onClear} disabled={clearing}>
              {clearing ? "Clearing…" : "Back to automatic"}
            </Button>
          ) : null}
          {resolving ? <span className="pba-hint">Applying…</span> : null}
        </div>
      ) : null}

      {status.hint && hasInput && !needsPick ? <p className="pba-side-hint">{status.hint}</p> : null}

      {hasInput ? (
        <details className="pba-why">
          <summary>
            <ChevronRight aria-hidden />
            Why this team?
          </summary>
          <FactList
            items={[
              ["Read as", match.normalizedInput || "—"],
              ["Matched by", match.matchedAlias ?? (manualOverrideActive ? "Your pick" : "—")],
              ["How sure", `${Math.round(match.confidence * 100)}%`],
              ["Shown on air", renderedName || "—"]
            ]}
          />
        </details>
      ) : null}
    </div>
  );
}

export function OperationsPage() {
  const settings = useSettings();
  const themes = useThemes();
  const teams = useTeams();
  const assets = useAssets();
  const runtimeInfo = useRuntimeInfo();
  const live = useLiveState(true, settings.data?.pollIntervalMs);
  const pickAlert = useTeamPickAlert(live.data);
  const operatorText = useOperatorTextState();
  const [togglingPoll, setTogglingPoll] = useState(false);
  const [togglingMotion, setTogglingMotion] = useState(false);
  const [playingEntrance, setPlayingEntrance] = useState(false);
  const entranceToken = useEntranceCueToken();
  const scoreboard = useScoreboardState();
  const scoreboardVisible = scoreboard.data?.visible ?? true;
  const [togglingScoreboard, setTogglingScoreboard] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [resolvingSide, setResolvingSide] = useState<"left" | "right" | null>(null);
  const [clearingSide, setClearingSide] = useState<"left" | "right" | null>(null);
  const operatorThemeIdRef = useRef<string | null>(null);
  const [operatorTextDrafts, setOperatorTextDrafts] = useState<Record<string, string>>({});
  const [dirtyOperatorTextIds, setDirtyOperatorTextIds] = useState<Set<string>>(() => new Set());
  const [operatorTextBusyId, setOperatorTextBusyId] = useState<string | null>(null);

  const publishedTheme = useMemo(
    () => themes.data?.find((theme) => theme.id === settings.data?.publishedThemeId) ?? null,
    [settings.data?.publishedThemeId, themes.data]
  );
  const themeHasEntrance = Boolean(
    publishedTheme &&
      [...Object.values(publishedTheme.components), ...publishedTheme.freeComponents].some((component) => component.visible && component.enterMotion.preset !== "none")
  );

  const browserOrigin = typeof window === "undefined" ? null : window.location.origin;
  const currentHostname = typeof window === "undefined" ? null : window.location.hostname;
  const vmixOrigin =
    browserOrigin && currentHostname && isLocalBrowserHost(currentHostname) && runtimeInfo.data?.preferredOrigin
      ? runtimeInfo.data.preferredOrigin
      : browserOrigin;
  const liveUrl = browserOrigin ? `${browserOrigin}/overlay/live` : "/overlay/live";
  const previewUrl = publishedTheme && browserOrigin ? `${browserOrigin}/overlay/preview/${publishedTheme.id}` : publishedTheme ? `/overlay/preview/${publishedTheme.id}` : null;
  const vmixLiveUrl = vmixOrigin ? `${vmixOrigin}/overlay/live` : liveUrl;
  const vmixPreviewUrl = publishedTheme && vmixOrigin ? `${vmixOrigin}/overlay/preview/${publishedTheme.id}` : previewUrl;

  const leftLogo = useMemo(() => resolveLogoSource("left", publishedTheme, live.data), [publishedTheme, live.data]);
  const rightLogo = useMemo(() => resolveLogoSource("right", publishedTheme, live.data), [publishedTheme, live.data]);

  const warnings = useMemo(() => {
    if (!settings.data) {
      return [];
    }
    return buildWarnings(settings.data, live.data, publishedTheme, leftLogo, rightLogo);
  }, [leftLogo, live.data, publishedTheme, settings.data, rightLogo]);

  const readinessChecks = useMemo<ReadinessCheck[]>(() => {
    if (!settings.data) {
      return [];
    }

    if (settings.data.liveSource === "manual") {
      return [
        {
          label: "Published theme ready",
          ok: Boolean(publishedTheme),
          detail: publishedTheme ? publishedTheme.name : "Choose a published theme."
        },
        {
          label: "Logo coverage",
          ok: leftLogo.key !== "missing" && rightLogo.key !== "missing",
          detail: `Left: ${leftLogo.label}. Right: ${rightLogo.label}.`
        }
      ];
    }

    return [
      {
        label: "Upstream reachable",
        ok: live.data?.sourceStatus === "ok",
        detail:
          live.data?.sourceStatus === "ok"
            ? "Live feed is responding."
            : live.data?.errorMessage || "Waiting for a healthy upstream response."
      },
      {
        label: "Polling enabled",
        ok: settings.data.pollEnabled,
        detail: settings.data.pollEnabled ? "Automatic polling is running." : "Polling is currently paused."
      },
      {
        label: "Live data fresh",
        ok:
          Boolean(live.data?.fetchedAt) &&
          Date.now() - Date.parse(live.data?.fetchedAt ?? "") <= Math.max(settings.data.pollIntervalMs * 4, 5000),
        detail: live.data?.fetchedAt ? `Last successful fetch ${formatAge(live.data.fetchedAt)}.` : "No successful fetch yet."
      },
      {
        label: "Published theme ready",
        ok: Boolean(publishedTheme),
        detail: publishedTheme ? publishedTheme.name : "Choose a published theme."
      },
      {
        label: "Left team resolved",
        ok: live.data?.displayLeftTeamMatch.status === "matched" || !live.data?.displayLeftTeamMatch.inputName.trim(),
        detail:
          live.data?.displayLeftTeamMatch.status === "matched"
            ? live.data.displayLeftTeamMatch.team?.canonicalName ?? "Matched"
            : `The feed sent “${live.data?.displayLeftTeamMatch.inputName ?? ""}” and no team is picked, so it shows on air as sent.`
      },
      {
        label: "Right team resolved",
        ok: live.data?.displayRightTeamMatch.status === "matched" || !live.data?.displayRightTeamMatch.inputName.trim(),
        detail:
          live.data?.displayRightTeamMatch.status === "matched"
            ? live.data.displayRightTeamMatch.team?.canonicalName ?? "Matched"
            : `The feed sent “${live.data?.displayRightTeamMatch.inputName ?? ""}” and no team is picked, so it shows on air as sent.`
      },
      {
        label: "Logo coverage",
        ok: leftLogo.key !== "missing" && rightLogo.key !== "missing",
        detail: `Left: ${leftLogo.label}. Right: ${rightLogo.label}.`
      }
    ];
  }, [leftLogo, live.data, publishedTheme, rightLogo, settings.data]);

  const overlayState = useOverlayState();
  const rehearsal = useRehearsal();
  const rehearsalPhase = rehearsal.data?.phase ?? "idle";
  const rehearsing = rehearsalPhase === "running";
  const [rehearsalOpen, setRehearsalOpen] = useState(false);
  // A running or just-ended rehearsal always shows its panel, in every tab.
  const showRehearsal = rehearsalOpen || rehearsalPhase !== "idle";
  const now = useNow();
  const overlaySummary = summarizeOverlays(overlayState, now, publishedTheme?.name ?? null);
  const overlayCheck = overlaySummary.check;
  const overlayLevel = overlaySummary.level;

  const goLiveIssues = useMemo<GoLiveIssue[]>(() => {
    const issuesFromWarnings: GoLiveIssue[] = warnings.map((warning) => ({
      severity: warning.severity,
      title: warning.title,
      detail: warning.detail,
      ...issueGuidance(warning.title, warning.detail)
    }));

    const issuesFromReadiness: GoLiveIssue[] = readinessChecks
      .filter((check) => !check.ok)
      .map((check) => {
        const normalized = normalizeReadinessIssue(check);
        return {
          ...normalized,
          ...issueGuidance(normalized.title, normalized.detail)
        };
      });

    const issuesFromOverlay: GoLiveIssue[] =
      overlayCheck && (overlayLevel === "critical" || overlayLevel === "warning")
        ? [
            {
              severity: overlayLevel,
              title: overlayCheck.title,
              detail: overlayCheck.detail,
              cause: overlayCheck.detail,
              fix: overlayCheck.fix,
              action: overlayCheck.showUrl ? { label: "Copy live URL", onClick: () => void handleCopyOverlayUrl(vmixLiveUrl) } : undefined
            }
          ]
        : [];

    const deduped = new Map<string, GoLiveIssue>();
    [...issuesFromOverlay, ...issuesFromWarnings, ...issuesFromReadiness].forEach((issue) => {
      const current = deduped.get(issue.title);
      if (!current) {
        deduped.set(issue.title, issue);
        return;
      }
      if (ISSUE_SEVERITY_RANK[issue.severity] > ISSUE_SEVERITY_RANK[current.severity]) {
        deduped.set(issue.title, issue);
      }
    });

    return groupIssuesByCause(Array.from(deduped.values()));
  }, [readinessChecks, warnings, overlayCheck?.title, overlayCheck?.detail, overlayLevel, vmixLiveUrl]);

  const goLiveStatus = useMemo(() => {
    if (goLiveIssues.some((issue) => issue.severity === "critical")) {
      return { label: "Action needed", variant: "critical" as const };
    }
    if (goLiveIssues.length > 0) {
      return { label: "Check", variant: "warning" as const };
    }
    return { label: "Ready", variant: "success" as const };
  }, [goLiveIssues]);

  useEffect(() => {
    const state = operatorText.data;
    if (!state) {
      return;
    }
    const themeChanged = operatorThemeIdRef.current !== state.themeId;
    operatorThemeIdRef.current = state.themeId;
    if (themeChanged) {
      setDirtyOperatorTextIds(new Set());
      setOperatorTextDrafts(Object.fromEntries(state.fields.map((field) => [field.componentId, field.value])));
      return;
    }
    setOperatorTextDrafts((current) =>
      Object.fromEntries(
        state.fields.map((field) => [
          field.componentId,
          dirtyOperatorTextIds.has(field.componentId) ? current[field.componentId] ?? field.value : field.value
        ])
      )
    );
  }, [dirtyOperatorTextIds, operatorText.data]);

  async function handleSetPolling(enabled: boolean) {
    if (
      !enabled &&
      !(await confirmAction({
        title: "Stop polling the live feed?",
        message: "The overlay freezes on the current data until you start polling again.",
        confirmLabel: "Stop polling",
        tone: "danger"
      }))
    ) {
      return;
    }
    setTogglingPoll(true);
    try {
      const next = enabled ? await api.startLivePolling() : await api.stopLivePolling();
      settings.setData(next);
      showToast({ kind: "success", message: enabled ? "Live polling started." : "Live polling stopped." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to update polling." });
    } finally {
      setTogglingPoll(false);
    }
  }

  async function handleSetScoreboardVisible(visible: boolean) {
    setTogglingScoreboard(true);
    try {
      scoreboard.setData?.(await api.setScoreboardVisible(visible));
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : visible ? "Failed to show the scoreboard." : "Failed to hide the scoreboard." });
    } finally {
      setTogglingScoreboard(false);
    }
  }

  // H shows or hides the scoreboard, so the operator can cue it while watching the program feed.
  const toggleScoreboardRef = useRef(() => undefined as void);
  toggleScoreboardRef.current = () => {
    if (!togglingScoreboard && scoreboard.data) void handleSetScoreboardVisible(!scoreboard.data.visible);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "h" || event.repeat || event.ctrlKey || event.metaKey || event.altKey || modalPromptOpen()) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      toggleScoreboardRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function handlePlayEntrance() {
    setPlayingEntrance(true);
    try {
      await api.playEntrance();
      showToast({ kind: "success", message: "Entrance played on the live overlay." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to play the entrance." });
    } finally {
      setPlayingEntrance(false);
    }
  }

  async function handleSetReduceMotion(reduceMotion: boolean) {
    if (!settings.data) {
      return;
    }
    setTogglingMotion(true);
    try {
      const next = await api.updateSettings({ ...settings.data, reduceMotion });
      settings.setData(next);
      showToast({ kind: "success", message: reduceMotion ? "Motion reduced: the overlay cuts instead of animating." : "Overlay motion is back on." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to update motion." });
    } finally {
      setTogglingMotion(false);
    }
  }

  async function handleRefreshNow() {
    setRefreshing(true);
    try {
      await api.refreshLivePolling();
      showToast({ kind: "success", message: "Refresh requested." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to refresh live feed." });
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCopyOverlayUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      showToast({ kind: "success", message: "Overlay URL copied.", durationMs: 1600 });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to copy overlay URL." });
    }
  }

  async function handleApplyResolution(side: "left" | "right", match: TeamMatchResult, teamId: string, remember = false, forceReassign = false) {
    if (!teamId || !match.inputName.trim()) {
      return;
    }
    const selectedTeamName = teams.data?.find((team) => team.id === teamId)?.canonicalName ?? "the selected team";
    setResolvingSide(side);
    try {
      const result = await api.resolveLiveTeam({
        teamId,
        rawInputName: match.inputName,
        remember,
        forceReassign
      });
      if (result.rememberedTeam || result.reassignedFromTeam) {
        teams.setData((current) =>
          (current ?? []).map((team) => {
            if (result.rememberedTeam && team.id === result.rememberedTeam.id) {
              return result.rememberedTeam;
            }
            if (result.reassignedFromTeam && team.id === result.reassignedFromTeam.id) {
              return result.reassignedFromTeam;
            }
            return team;
          })
        );
      }
      showToast({
        kind: "success",
        message: remember
          ? `Override applied and "${match.inputName}" will now match automatically.`
          : `Override applied for "${match.inputName}".`
      });
    } catch (error) {
      if (error instanceof ApiError && remember && !forceReassign && error.status === 409 && error.payload?.conflictType === "reassignable") {
        const confirmed = await confirmAction({
          title: `Reassign “${match.inputName}” to ${selectedTeamName}?`,
          message: `It is already remembered for ${error.payload.conflictTeamName ?? "another team"}. From now on it matches ${selectedTeamName} instead.`,
          confirmLabel: "Reassign"
        });
        if (confirmed) {
          await handleApplyResolution(side, match, teamId, true, true);
          return;
        }
      }
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to apply team override." });
    } finally {
      setResolvingSide(null);
    }
  }

  async function handleClearResolution(side: "left" | "right") {
    const match = side === "left" ? live.data?.displayLeftTeamMatch : live.data?.displayRightTeamMatch;
    if (!match?.inputName.trim()) {
      return;
    }
    setClearingSide(side);
    try {
      await api.clearLiveTeamResolution(side, match.inputName);
      showToast({ kind: "success", message: `Override cleared for "${match.inputName}".` });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to clear team override." });
    } finally {
      setClearingSide(null);
    }
  }

  async function handleTakeOperatorText(componentId: string) {
    const themeId = operatorText.data?.themeId;
    if (!themeId) {
      return;
    }
    setOperatorTextBusyId(componentId);
    try {
      await api.updateOperatorText(themeId, componentId, operatorTextDrafts[componentId] ?? "");
      setDirtyOperatorTextIds((current) => {
        const next = new Set(current);
        next.delete(componentId);
        return next;
      });
      showToast({ kind: "success", message: "Operator text taken live.", durationMs: 1600 });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to take operator text live." });
    } finally {
      setOperatorTextBusyId(null);
    }
  }

  async function handleResetOperatorText(componentId: string) {
    const themeId = operatorText.data?.themeId;
    if (!themeId) {
      return;
    }
    setOperatorTextBusyId(componentId);
    try {
      await api.resetOperatorText(themeId, componentId);
      setDirtyOperatorTextIds((current) => {
        const next = new Set(current);
        next.delete(componentId);
        return next;
      });
      showToast({ kind: "success", message: "Operator text reset to its theme default.", durationMs: 1800 });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to reset operator text." });
    } finally {
      setOperatorTextBusyId(null);
    }
  }


  async function handleTakeAll() {
    const fields = operatorText.data?.fields ?? [];
    for (const field of fields) {
      const draft = operatorTextDrafts[field.componentId] ?? field.value;
      if (dirtyOperatorTextIds.has(field.componentId) && draft.length <= field.maxLength) {
        await handleTakeOperatorText(field.componentId);
      }
    }
  }

  const [creatingSide, setCreatingSide] = useState<"left" | "right" | null>(null);

  // Creates a team named exactly as the feed sends it, so it also matches automatically next time, and puts it on air.
  async function handleCreateTeam(side: "left" | "right", match: TeamMatchResult) {
    const name = match.inputName.trim();
    if (!name || creatingSide) return;
    setCreatingSide(side);
    try {
      const created = await api.createTeam({ canonicalName: name, active: true });
      teams.setData((current) => [...(current ?? []), created].sort((left, right) => left.canonicalName.localeCompare(right.canonicalName)));
      showToast({ kind: "success", message: `Created ${created.canonicalName}. Add its logo in Teams.` });
      await handleApplyResolution(side, match, created.id, false);
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to create the team." });
    } finally {
      setCreatingSide(null);
    }
  }

  function canCreateTeam(inputName: string) {
    const wanted = normalizeTeamName(inputName);
    return Boolean(wanted) && !(teams.data ?? []).some((team) => normalizeTeamName(team.canonicalName) === wanted);
  }

  const assetUrl = useMemo(() => new Map((assets.data ?? []).map((asset) => [asset.id, asset.url])), [assets.data]);
  const logoFor = (team: Pick<TeamRecord, "logoAssetId" | "alternateLogoAssetId"> | null | undefined) => {
    const id = team?.logoAssetId ?? team?.alternateLogoAssetId;
    return id ? assetUrl.get(id) : undefined;
  };

  if (!settings.data || !themes.data || !teams.data) {
    return (
      <div className="pba-page pba-scope">
        <Toolbar title="Operations" />
        <p className="pba-hint" style={{ padding: 20 }}>
          Loading operations…
        </p>
      </div>
    );
  }

  const feed = describeFeed(live.data, settings.data);
  const operatorFields = operatorText.data?.fields ?? [];
  const pendingTakeIds = operatorFields
    .filter((field) => dirtyOperatorTextIds.has(field.componentId) && (operatorTextDrafts[field.componentId] ?? field.value).length <= field.maxLength)
    .map((field) => field.componentId);
  const stripOperatorText =
    operatorText.data && publishedTheme && operatorText.data.themeId === publishedTheme.id
      ? Object.fromEntries(operatorText.data.fields.map((field) => [field.componentId, field.value]))
      : {};
  const manualMode = settings.data.liveSource === "manual";
  const stripMarkers: StripMarker[] = [];
  if (live.data && !manualMode) {
    for (const [side, match] of [
      ["left", live.data.displayLeftTeamMatch],
      ["right", live.data.displayRightTeamMatch]
    ] as const) {
      if (!sideNeedsPick(match)) continue;
      stripMarkers.push({
        side,
        tone: match.status === "uncertain" ? "warning" : "critical",
        label: `${match.status === "uncertain" ? "Not sure" : "No team"} · shows “${match.inputName}”${match.team ? "" : ", no logo"}`
      });
    }
  }
  const readyChecks: Array<{ label: string; detail: string }> = [
    ...(manualMode
      ? [{ label: "Manual scoring", detail: "scores come from this page" }, { label: "Theme on air", detail: publishedTheme?.name ?? "—" }]
      : [
          { label: "Feed reachable", detail: live.data?.fetchedAt ? formatAge(live.data.fetchedAt) : "—" },
          {
            label: settings.data.liveTransport === "stream" ? "Stream on" : "Polling on",
            detail: settings.data.liveTransport === "stream" ? "updates as they happen" : `every ${settings.data.pollIntervalMs} ms`
          },
          { label: "Theme on air", detail: publishedTheme?.name ?? "—" },
          { label: "Both teams matched", detail: live.data?.displayLeftTeamMatch.inputName ? "left and right" : "waiting for names" }
        ]),
    { label: "Team logos", detail: leftLogo.key === "registry" && rightLogo.key === "registry" ? "from Teams" : "fallback in use" },
    { label: "Live overlay connected", detail: overlaySummary.code === "connected" ? overlaySummary.label.toLowerCase() : overlaySummary.label }
  ];

  const openOverlayPages = () => {
    const details = document.getElementById("overlay-pages") as HTMLDetailsElement | null;
    if (!details) return;
    details.open = true;
    details.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  return (
    <div className="pba-page pba-scope">
      <Toolbar title="Operations">
        <Popover.Root>
          <Popover.Trigger asChild>
            <button type="button" className="pba-feed-trigger" title={`${feed.detail} Click for feed controls.`}>
              <Chip tone={feedTone(feed.variant)}>
                <Dot tone={feed.variant === "success" ? "live" : feed.variant === "critical" ? "critical" : feed.variant === "warning" ? "warning" : undefined} flat />
                {feed.label === "Live" ? "Feed live" : feed.label}
                <ChevronDown aria-hidden className="pba-feed-caret" />
              </Chip>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="pba-scope pba-pop pba-feed-pop" align="start" sideOffset={6}>
              <p className="pba-feed-pop-status" role="status" aria-live="polite">
                <b>{feed.label === "Live" ? "Feed live" : feed.label}</b>
                {feed.detail}
              </p>
              {manualMode ? (
                <p className="pba-hint">
                  PBResults is not polled. To use the feed again, change the score source in <Link to="/admin/settings">Settings</Link>.
                </p>
              ) : (
              <>
              {live.data?.errorMessage ? <p className="pba-hint pba-feed-pop-error">{live.data.errorMessage}</p> : null}
              <p className="pba-hint">
                {live.data?.fetchedAt ? `Last successful fetch ${formatAge(live.data.fetchedAt)}.` : "No successful fetch yet."}
                {!settings.data.pollEnabled
                  ? " Polling is stopped."
                  : settings.data.liveTransport === "stream"
                    ? " Listening to the tablet's live stream."
                    : ` Checking every ${settings.data.pollIntervalMs} ms.`}
              </p>
              <div className="pba-feed-pop-actions">
                <Button
                  variant={settings.data.pollEnabled ? "default" : "primary"}
                  onClick={() => void handleSetPolling(!settings.data!.pollEnabled)}
                  disabled={togglingPoll}
                >
                  {settings.data.pollEnabled ? <Pause aria-hidden /> : <Play aria-hidden />}
                  {togglingPoll ? "Updating…" : settings.data.pollEnabled ? "Stop polling" : "Start polling"}
                </Button>
                <Button variant="ghost" onClick={() => void handleRefreshNow()} disabled={refreshing}>
                  <RefreshCw aria-hidden />
                  {refreshing ? "Refreshing…" : "Refresh now"}
                </Button>
              </div>
              </>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <WebsitePublishControl />
        <NowPlayingControl />
        {settings.data.reduceMotion ? (
          <Chip tone="warning" title="The overlay cuts instead of animating. Turn it off from the ⋯ menu.">
            <Waves aria-hidden />
            Motion reduced
          </Chip>
        ) : null}
        {goLiveIssues.length ? (
          <a className="pba-btn pba-btn--ghost pba-issues-link" href="#operator-status">
            <TriangleAlert aria-hidden />
            {goLiveIssues.length === 1 ? "1 issue" : `${goLiveIssues.length} issues`}
          </a>
        ) : null}
        {pickAlert.blocked ? (
          <Chip tone="warning" title="The browser holds sound back until this page gets a click. Click anywhere to allow the team pick alert.">
            <VolumeX aria-hidden />
            Sound waiting for a click
          </Chip>
        ) : null}
        <Grow />
        <Menu
          trigger={
            <Button variant="ghost" aria-label="More actions" title="More actions">
              <Ellipsis aria-hidden />
            </Button>
          }
          items={[
            {
              label: rehearsing ? "Rehearsing…" : "Rehearse",
              icon: <Play aria-hidden />,
              disabled: rehearsing,
              onSelect: () => setRehearsalOpen(true)
            },
            // Only for a theme whose pieces have an entrance; there is nothing to replay otherwise.
            ...(themeHasEntrance
              ? [
                  {
                    label: "Replay entrance",
                    icon: <Sparkles aria-hidden />,
                    disabled: !scoreboardVisible || playingEntrance || settings.data.reduceMotion,
                    onSelect: () => void handlePlayEntrance()
                  }
                ]
              : []),
            { kind: "separator" },
            {
              label: "Sound when a team needs picking",
              icon: pickAlert.soundOn ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />,
              checked: pickAlert.soundOn,
              onSelect: () => pickAlert.setSoundOn(!pickAlert.soundOn)
            },
            {
              label: "Reduce motion",
              icon: <Waves aria-hidden />,
              checked: settings.data.reduceMotion,
              disabled: togglingMotion,
              onSelect: () => void handleSetReduceMotion(!settings.data!.reduceMotion)
            }
          ]}
        />
        <Button
          className="pba-onair-btn"
          variant={scoreboardVisible ? "default" : "primary"}
          aria-pressed={!scoreboardVisible}
          disabled={togglingScoreboard || !scoreboard.data}
          title={scoreboardVisible ? "Take the scoreboard off air with its transition" : "Bring the scoreboard on air with its transition"}
          onClick={() => void handleSetScoreboardVisible(!scoreboardVisible)}
        >
          <Dot tone={scoreboardVisible ? "tally" : undefined} flat />
          <span className="pba-onair-state">{scoreboardVisible ? "On air" : "Hidden"}</span>
          <span className="pba-onair-action">{scoreboardVisible ? "Hide scoreboard" : "Show scoreboard"}</span>
          <kbd className="pba-kbd">H</kbd>
        </Button>
      </Toolbar>

      <div className="pba-body">
        <div className="pba-ops2">
          <OnAirStrip
            theme={publishedTheme}
            live={live.data}
            assets={assets.data ?? []}
            operatorTextValues={stripOperatorText}
            reduceMotion={settings.data.reduceMotion}
            entranceToken={entranceToken}
            scoreboardVisible={scoreboardVisible}
            markers={stripMarkers}
            summary={
              live.data ? (
                <>
                  <b>
                    {live.data.displayLeftTeam.name || "Left"} {live.data.displayLeftTeam.score}–{live.data.displayRightTeam.score}{" "}
                    {live.data.displayRightTeam.name || "Right"}
                  </b>{" "}
                  · {formatClock(live.data.gameTimer.value)} · {live.data.state} / {live.data.period}
                </>
              ) : (
                live.error ?? "Waiting for live data…"
              )
            }
            overlayStatus={overlayState ? { level: overlaySummary.level, label: overlaySummary.chip, onOpen: openOverlayPages } : null}
            rehearsalLabel={rehearsing && rehearsal.data ? `Rehearsal · case ${rehearsal.data.caseIndex + 1}` : null}
          />
          <div className="pba-ops2-grid">
            <div className="pba-ops-col">
              {manualMode ? (
                <ManualMatchPanel live={live.data} settings={settings.data} teams={teams.data} logoFor={logoFor} rehearsing={rehearsing} />
              ) : (
              <section className="pba-surface" aria-labelledby="team-resolution-title">
                <div className="pba-section-head pba-ops-head">
                  <h2 id="team-resolution-title" className="pba-title">
                    Team names on air
                  </h2>
                  <p className="pba-hint">A pick applies to this feed name only, unless you choose Remember.</p>
                </div>
                {rehearsing ? (
                  <p className="pba-callout pba-callout--info pba-rh-callout pba-rh-picks">
                    Team picks are paused during the rehearsal: these names are test data, and nothing here is saved.
                  </p>
                ) : null}
                {live.data ? (
                  // A disabled fieldset turns off every pick, create and remember control while rehearsing.
                  <fieldset className="pba-resolve-fieldset" disabled={rehearsing}>
                  <div className="pba-resolve">
                    <TeamSide
                      side="left"
                      match={live.data.displayLeftTeamMatch}
                      renderedName={live.data.displayLeftTeam.name}
                      teams={teams.data}
                      logoFor={logoFor}
                      resolving={resolvingSide === "left" || creatingSide === "left"}
                      clearing={clearingSide === "left"}
                      onApply={(teamId, remember) => void handleApplyResolution("left", live.data!.displayLeftTeamMatch, teamId, remember)}
                      onClear={() => void handleClearResolution("left")}
                      canCreate={canCreateTeam(live.data.displayLeftTeamMatch.inputName)}
                      onCreate={() => void handleCreateTeam("left", live.data!.displayLeftTeamMatch)}
                    />
                    <TeamSide
                      side="right"
                      match={live.data.displayRightTeamMatch}
                      renderedName={live.data.displayRightTeam.name}
                      teams={teams.data}
                      logoFor={logoFor}
                      resolving={resolvingSide === "right" || creatingSide === "right"}
                      clearing={clearingSide === "right"}
                      onApply={(teamId, remember) => void handleApplyResolution("right", live.data!.displayRightTeamMatch, teamId, remember)}
                      onClear={() => void handleClearResolution("right")}
                      canCreate={canCreateTeam(live.data.displayRightTeamMatch.inputName)}
                      onCreate={() => void handleCreateTeam("right", live.data!.displayRightTeamMatch)}
                    />
                  </div>
                  </fieldset>
                ) : (
                  <p className="pba-hint pba-section">{live.error ?? "Waiting for live data…"}</p>
                )}
              </section>
              )}

            {operatorFields.length || operatorText.error ? (
              <section className="pba-surface" aria-labelledby="operator-text-title">
                <div className="pba-section">
                  <div className="pba-section-head">
                    <h2 id="operator-text-title" className="pba-title">
                      Operator text
                    </h2>
                    <p className="pba-hint">
                      {operatorFields.length > 1
                        ? `${operatorFields.length} in this theme${pendingTakeIds.length ? ` · ${pendingTakeIds.length === 1 ? "1 draft" : `${pendingTakeIds.length} drafts`} not on air` : ""}`
                        : "Type a draft, then Take it live."}
                    </p>
                    {pendingTakeIds.length > 1 ? (
                      <Button variant="primary" onClick={() => void handleTakeAll()} disabled={operatorTextBusyId !== null}>
                        <Dot flat />
                        Take all ({pendingTakeIds.length})
                      </Button>
                    ) : null}
                  </div>
                  {operatorText.error ? <p className="pba-hint">{operatorText.error}</p> : null}
                  <div className="pba-og-list">
                    {operatorFields.map((field) => {
                      const draft = operatorTextDrafts[field.componentId] ?? field.value;
                      const dirty = dirtyOperatorTextIds.has(field.componentId);
                      const busy = operatorTextBusyId === field.componentId;
                      const inputId = `optext-${field.componentId}`;
                      const updateDraft = (value: string) => {
                        setOperatorTextDrafts((current) => ({ ...current, [field.componentId]: value }));
                        setDirtyOperatorTextIds((current) => new Set(current).add(field.componentId));
                      };
                      const take = () => {
                        if (!busy && dirty && draft.length <= field.maxLength) void handleTakeOperatorText(field.componentId);
                      };
                      return (
                        <div key={field.componentId} className="pba-og-row">
                          <label className="pba-og-label" htmlFor={inputId}>
                            {field.label}
                            {field.multiline ? <small>Several lines</small> : null}
                          </label>
                          <div className="pba-og-main">
                            {field.multiline ? (
                              <textarea
                                id={inputId}
                                className="pba-textarea"
                                rows={2}
                                maxLength={field.maxLength}
                                value={draft}
                                onChange={(event) => updateDraft(event.target.value)}
                              />
                            ) : (
                              <input
                                id={inputId}
                                className="pba-input"
                                maxLength={field.maxLength}
                                value={draft}
                                onChange={(event) => updateDraft(event.target.value.replace(/[\r\n]+/g, " "))}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    take();
                                  }
                                }}
                              />
                            )}
                            <div className="pba-og-air" title={field.value}>
                              <Dot tone="tally" flat />
                              On air: <b>{field.value || "(blank)"}</b>
                              <span className="pba-og-count">
                                {draft.length} / {field.maxLength}
                              </span>
                            </div>
                          </div>
                          <div className="pba-og-actions">
                            <Chip tone={dirty ? "warning" : field.hasOverride ? "ok" : "neutral"}>{dirty ? "Draft" : field.hasOverride ? "On air" : "Default"}</Chip>
                            <Button variant="ghost" disabled={busy || !field.hasOverride} onClick={() => void handleResetOperatorText(field.componentId)} title="Back to the theme's default text">
                              Reset
                            </Button>
                            <Button variant="primary" disabled={busy || !dirty || draft.length > field.maxLength} onClick={take} title="Put this text on air (Enter)">
                              {busy ? "Taking…" : "Take"}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            ) : null}
            </div>
            <div className="pba-ops-col">
              {showRehearsal ? (
                <RehearsalPanel
                  status={rehearsal.data}
                  themeName={publishedTheme?.name ?? null}
                  blockedReason={
                    !publishedTheme
                      ? "No theme is on air. Put a theme on air first: rehearsal tests what vMix shows."
                      : live.data && !rehearsing && feedShowsRunningMatch(live.data)
                        ? "A match is running. Rehearsal takes over what vMix shows, so it only starts when the feed is stopped, paused or unreachable, or during a break."
                        : null
                  }
                  onStatus={(status) => rehearsal.setData?.(status)}
                  onClose={() => setRehearsalOpen(false)}
                />
              ) : (
              <section id="operator-status" className="pba-surface" aria-labelledby="checks-title">
                <div className="pba-section-head pba-ops-head">
                  <h2 id="checks-title" className="pba-title">
                    Checks
                  </h2>
                  <Chip tone={goLiveStatus.variant === "success" ? "ok" : goLiveStatus.variant} className="pba-push">
                    {goLiveStatus.label}
                  </Chip>
                </div>
                {goLiveIssues.length ? (
                  <ul className="pba-issues">
                    {goLiveIssues.map((issue) => (
                      <li key={`${issue.severity}-${issue.title}`} className={`pba-issue is-${issue.severity}`}>
                        {issue.severity === "info" ? <Info aria-hidden /> : <TriangleAlert aria-hidden />}
                        <div>
                          <b>
                            <span className="pba-sr">{issue.severity === "critical" ? "Critical: " : issue.severity === "warning" ? "Warning: " : "Note: "}</span>
                            {issue.title}
                          </b>
                          {issue.cause !== issue.detail ? <p className="pba-muted">{issue.cause}</p> : null}
                          <p className="pba-muted pba-break">{issue.detail}</p>
                          <p>
                            <b>Fix:</b> {issue.fix}
                          </p>
                          {issue.action ? (
                            <div className="pba-actions">
                              <Button size="sm" onClick={issue.action.onClick}>
                                <Copy aria-hidden />
                                {issue.action.label}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul className="pba-checks">
                    {readyChecks.map((check) => (
                      <li key={check.label}>
                        <CircleCheck aria-hidden />
                        {check.label}
                        <span className="pba-hint">{check.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              )}
              <section className="pba-surface" aria-label="Setup and diagnostics">
                <Disclosure icon={<Cable aria-hidden />} title="vMix setup" summary="URL, host, shortcuts">
                  <FactList
                    items={[
                      ["vMix live URL", <span className="pba-break">{vmixLiveUrl}</span>],
                      ["Host address for vMix", runtimeInfo.data?.preferredHost ?? "The address in use now"]
                    ]}
                  />
                  <div className="pba-actions">
                    <Button onClick={() => void handleCopyOverlayUrl(vmixLiveUrl)}>
                      <Copy aria-hidden />
                      Copy live URL
                    </Button>
                    <a className="pba-btn pba-btn--ghost" href={vmixLiveUrl} target="_blank" rel="noreferrer">
                      Open live overlay
                    </a>
                    {vmixPreviewUrl ? (
                      <a className="pba-btn pba-btn--ghost" href={vmixPreviewUrl} target="_blank" rel="noreferrer">
                        Open preview
                      </a>
                    ) : null}
                    {publishedTheme ? (
                      <Link className="pba-btn pba-btn--ghost" to={`/admin/themes/${publishedTheme.id}`}>
                        Edit theme on air
                      </Link>
                    ) : null}
                  </div>
                </Disclosure>
                <Disclosure icon={<Database aria-hidden />} title={manualMode ? "Match data" : "Feed data"} summary={manualMode ? "What goes on air" : "What the feed sends"}>
                  {live.data ? (
                    <FactList
                      items={[
                        ["Teams on screen", `${live.data.displayLeftTeam.name || "Left"} vs ${live.data.displayRightTeam.name || "Right"}`],
                        ["Score", `${live.data.displayLeftTeam.score} – ${live.data.displayRightTeam.score}`],
                        ["Main clock", formatClock(live.data.gameTimer.value)],
                        ["Break clock", formatClock(live.data.breakTimer.value)],
                        ["State / period", `${live.data.state} / ${live.data.period}`],
                        ["Round", String(live.data.round)],
                        ["Sides switched", live.data.sidesSwitched ? "Yes" : "No"],
                        ["Current event", eventLabel(live.data.teamEvent)],
                        ["Second game", Array.isArray(live.data.secondGame) ? "Available" : "None"],
                        ["Last update", formatTimestamp(live.data.fetchedAt)]
                      ]}
                    />
                  ) : (
                    <p className="pba-hint">{live.error ?? "Waiting for live data…"}</p>
                  )}
                </Disclosure>
                <Disclosure
                  id="overlay-pages"
                  icon={<MonitorPlay aria-hidden />}
                  title="Overlay pages"
                  summary={overlayState ? overlaySummary.chip : "Checking…"}
                >
                  <OverlayPages state={overlayState} now={now} />
                </Disclosure>
                <Disclosure icon={<MonitorDot aria-hidden />} title="Pit TV" summary={pitsideSummary(overlayState)}>
                  <PitsideControls settings={settings.data} onSaved={settings.setData} />
                </Disclosure>
                <Disclosure icon={<Layers aria-hidden />} title="Overlay details" summary="Logo sources, modes">
                  <FactList
                    items={[
                      ["Theme on air", publishedTheme?.name ?? "None"],
                      ["Left logo", <Chip tone={leftLogo.tone === "ok" ? "ok" : leftLogo.tone === "warning" ? "warning" : "blue"}>{leftLogo.label}</Chip>],
                      ["Right logo", <Chip tone={rightLogo.tone === "ok" ? "ok" : rightLogo.tone === "warning" ? "warning" : "blue"}>{rightLogo.label}</Chip>],
                      [
                        "Lower line",
                        live.data?.period === "BREAK" ? publishedTheme?.centerSecondary.breakMode ?? "—" : publishedTheme?.centerSecondary.gameMode ?? "—"
                      ],
                      [
                        "Operator text",
                        operatorFields.length ? (
                          `${operatorFields.length} in this theme`
                        ) : (
                          <>
                            None in this theme
                            {publishedTheme ? (
                              <>
                                {" · "}
                                <Link className="pba-text-link" to={`/admin/themes/${publishedTheme.id}`}>
                                  Edit theme on air
                                </Link>
                              </>
                            ) : null}
                          </>
                        )
                      ],
                      [
                        "Overlay state",
                        live.data?.teamEvent === "none" ? "Normal" : live.data?.teamEvent.startsWith("towel") ? "Towel overlay" : "Base overlay"
                      ]
                    ]}
                  />
                </Disclosure>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
