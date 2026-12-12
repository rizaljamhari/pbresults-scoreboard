import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, ListOrdered } from "lucide-react";
import { api } from "../api";
import { useMatchLists, useWebsiteStatus } from "../hooks";
import { showToast } from "../toast";
import { gameTitle, listDivisions, listFields, onField, type ScheduledGame, type ScheduledSide } from "../../shared/matchList";
import { Chip } from "./admin/kit";

const AUTO = " auto";

function sideText(side: ScheduledSide) {
  return side.name || side.label || "?";
}

/**
 * Which game of the active match list each pair on the deck is playing. Matched by itself; the operator can pick
 * another game, or none, before the match ends, and the result is written there.
 */
export function NowPlayingControl() {
  const status = useWebsiteStatus();
  const lists = useMatchLists();
  const [busy, setBusy] = useState(false);
  const deck = status.data?.deck ?? [];
  const list = lists.data?.lists.find((item) => item.id === lists.data?.activeListId);
  if (!list || deck.length === 0) return null;
  const divided = listDivisions(list).length > 1;
  const fielded = listFields(list).length > 1;
  const field = status.data?.field ?? null;
  const main = deck[0];
  const label = main.title ? `Now playing: ${main.title}${main.otherField ? " (another field's game)" : ""}` : "Now playing: not on the schedule";

  async function pick(matchId: string, value: string) {
    setBusy(true);
    try {
      status.setData?.(await api.pickDeckGame(matchId, value === AUTO ? null : value));
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Couldn't change the game." });
    } finally {
      setBusy(false);
    }
  }

  // This field's games first, then the others.
  const choices = (rowId: string | null) => {
    const open = list.games.filter((game): game is ScheduledGame => game.kind === "game" && (!game.result || game.id === rowId));
    return [...open.filter((game) => onField(game, field)), ...open.filter((game) => !onField(game, field))];
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="pba-feed-trigger" title="Which game on the match list is being played. Click to change it.">
          <Chip tone={main.title && !main.otherField ? "neutral" : "warning"}>
            <ListOrdered aria-hidden />
            {label}
            <ChevronDown aria-hidden className="pba-feed-caret" />
          </Chip>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="pba-scope pba-pop pba-feed-pop" align="start" sideOffset={6}>
          <p className="pba-feed-pop-status">
            <b>Games on “{list.name}”</b>
            Each pair on the deck is matched to its next unplayed game. Pick another game if it is wrong; the result is written there.
          </p>
          {deck.map((entry, index) => (
            <label key={entry.matchId} className="pba-field" style={{ display: "grid", gap: 4, marginTop: 8 }}>
              <span className="pba-hint">
                {index === 0 ? "Playing" : "Other pair"}: {entry.home} vs {entry.away}
              </span>
              <select
                className="pba-select"
                disabled={busy}
                value={entry.auto ? AUTO : (entry.rowId ?? AUTO)}
                onChange={(event) => void pick(entry.matchId, event.target.value)}
              >
                <option value={AUTO}>Automatic{entry.auto ? ` (${entry.title ?? "not on the schedule"})` : ""}</option>
                {choices(entry.rowId).map((game) => (
                  <option key={game.id} value={game.id}>
                    {gameTitle(game, divided, fielded)}
                    {game.time ? ` · ${game.time}` : ""} · {sideText(game.home)} vs {sideText(game.away)}
                  </option>
                ))}
                <option value="">Not on the schedule (add a new game)</option>
              </select>
            </label>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
