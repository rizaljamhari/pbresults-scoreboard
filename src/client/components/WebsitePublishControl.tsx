import { useState } from "react";
import { Link } from "react-router-dom";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Globe, Pause, Play } from "lucide-react";
import { api } from "../api";
import { confirmAction } from "../confirm";
import { useWebsiteStatus } from "../hooks";
import { showToast } from "../toast";
import type { WebsiteStatus } from "../../shared/website";
import { Button, Chip, Dot, type Tone } from "./admin/kit";

/** The chip says only whether publishing is on; the popover's headline says how it is going. */
function describe(status: WebsiteStatus): { label: string; headline: string; detail: string; tone: Tone } {
  const off = (headline: string, detail: string) => ({ label: "Publish livescore OFF", headline, detail, tone: "neutral" as Tone });
  const on = (headline: string, detail: string, tone: Tone) => ({ label: "Publish livescore ON", headline, detail, tone });
  if (!status.activeListId) return off("No active match list", "Its push key decides the event on malaysiapb.com.");
  if (!status.hasKey) return off("No push key", `“${status.activeListName}” has no malaysiapb.com push key.`);
  if (!status.publishing) return off("Not publishing", `Scores for “${status.activeListName}” are not being sent to malaysiapb.com.`);
  if (status.connection === "error") return on("Not reaching malaysiapb.com", status.lastError ?? "The last push failed.", "critical");
  if (status.connection === "waiting") return on("Waiting for the feed", "The feed is not live, so the event page shows the card as paused.", "warning");
  return on("Live on malaysiapb.com", `Every change goes to the event page for “${status.activeListName}”.`, "ok");
}

/** Operations: the switch that sends live scores to malaysiapb.com. Off at every start, so test scores never leak. */
export function WebsitePublishControl() {
  const status = useWebsiteStatus();
  const [busy, setBusy] = useState(false);
  if (!status.data) return null;
  const view = describe(status.data);

  async function toggle(publish: boolean) {
    if (
      !publish &&
      !(await confirmAction({
        title: "Stop publishing livescore to malaysiapb.com?",
        message: "The live card leaves the event page. Results keep being saved on Matches and are sent when you start again.",
        confirmLabel: "Stop publishing livescore",
        tone: "danger"
      }))
    ) {
      return;
    }
    setBusy(true);
    try {
      status.setData?.(publish ? await api.startWebsitePublishing() : await api.stopWebsitePublishing());
      showToast({ kind: "success", message: publish ? "Publishing livescore to malaysiapb.com." : "Stopped publishing livescore to malaysiapb.com." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Couldn't change livescore publishing." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="pba-feed-trigger" title={`${view.headline}. ${view.detail} Click for publishing controls.`}>
          <Chip tone={view.tone}>
            {status.data.publishing ? <Dot tone={view.tone === "ok" ? "live" : view.tone === "critical" ? "critical" : "warning"} flat /> : <Globe aria-hidden />}
            {view.label}
            <ChevronDown aria-hidden className="pba-feed-caret" />
          </Chip>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="pba-scope pba-pop pba-feed-pop" align="start" sideOffset={6}>
          <p className="pba-feed-pop-status" role="status" aria-live="polite">
            <b>{view.headline}</b>
            {view.detail}
          </p>
          {status.data.unsentResults ? (
            <p className="pba-hint pba-feed-pop-error">
              {status.data.unsentResults === 1 ? "1 result not sent yet" : `${status.data.unsentResults} results not sent yet`}.
              {status.data.publishing ? " Retrying every few seconds." : " They are sent when you start publishing livescore."}
            </p>
          ) : null}
          {status.data.hasKey ? (
            <div className="pba-feed-pop-actions">
              <Button variant={status.data.publishing ? "default" : "primary"} disabled={busy} onClick={() => void toggle(!status.data!.publishing)}>
                {status.data.publishing ? <Pause aria-hidden /> : <Play aria-hidden />}
                {busy ? "Updating…" : status.data.publishing ? "Stop publishing livescore" : "Start publishing livescore"}
              </Button>
            </div>
          ) : (
            <p className="pba-hint">
              Make a list active and paste the event's push key on <Link to="/admin/matches">Matches</Link>.
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
