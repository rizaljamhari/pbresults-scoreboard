import { useState, type KeyboardEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Globe } from "lucide-react";
import { api } from "../api";
import { confirmAction } from "../confirm";
import { useWebsiteStatus } from "../hooks";
import { showToast } from "../toast";
import { listFields, sameField, type MatchList } from "../../shared/matchList";
import { Button, Chip, Switch } from "./admin/kit";

/**
 * This machine's malaysiapb.com push key, shown with the list open on Matches: created for one field on the event's
 * admin page there, it decides the event and the field. A list belongs to one event; only lists of the key's event are
 * sent. Saved on this computer only, outside exports.
 */
export function WebsiteKeyControl({ list, onDraft }: { list: MatchList; onDraft: (draft: boolean) => void }) {
  const { id: listId, name: listName } = list;
  const status = useWebsiteStatus();
  const [pushKey, setPushKey] = useState("");
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!status.data) return null;
  const site = status.data;
  const hint = site.keyHint;
  const otherEvent = Boolean(site.event && list.eventId && list.eventId !== site.event.id);
  const sendable = Boolean(hint && site.event && !otherEvent);
  const unknownFields = site.fields.length ? listFields(list).filter((name) => !site.fields.some((field) => sameField(field, name))) : [];

  async function run(action: () => Promise<unknown>, success: string, failure: string) {
    setBusy(true);
    try {
      const next = await action();
      if (next && typeof next === "object" && "hasKey" in next) status.setData?.(next as NonNullable<typeof status.data>);
      showToast({ kind: "success", message: success });
      return true;
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : failure });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!pushKey.trim() || busy) return;
    if (await run(() => api.saveWebsiteKey(pushKey.trim()), "Push key saved.", "Couldn't save the push key.")) setPushKey("");
  }

  async function remove() {
    const confirmed = await confirmAction({
      title: "Remove this machine's push key?",
      message: "Live scores and results stop going to malaysiapb.com. Results stay on the lists.",
      confirmLabel: "Remove key",
      tone: "danger"
    });
    if (confirmed) await run(() => api.removeWebsiteKey(), "Push key removed.", "Couldn't remove the push key.");
  }

  async function send(all: boolean) {
    if (all) {
      const confirmed = await confirmAction({
        title: `Resend every result in “${listName}”?`,
        message: "Use this when results were changed or removed on malaysiapb.com. Every result here is sent again and replaces the website's copy.",
        confirmLabel: "Resend all"
      });
      if (!confirmed) return;
    }
    setBusy(true);
    try {
      const { sent } = await api.sendWebsiteResults(listId, all);
      showToast({ kind: "success", message: sent ? `Sent ${sent === 1 ? "1 change" : `${sent} changes`} to malaysiapb.com.` : "malaysiapb.com already has every result." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Couldn't send the results." });
    } finally {
      setBusy(false);
    }
  }

  async function getResults() {
    setBusy(true);
    try {
      const { added } = await api.getWebsiteResults(listId);
      showToast({ kind: "success", message: added ? `Added ${added === 1 ? "1 result" : `${added} results`} from malaysiapb.com.` : "This list already has every result on malaysiapb.com." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Couldn't get the results." });
    } finally {
      setBusy(false);
    }
  }

  async function sendSchedule() {
    const games = list.games.filter((game) => game.kind === "game");
    const ok = await confirmAction({
      title: `Send the schedule of “${listName}”?`,
      message: `${games.length} games (${games.filter((game) => !game.result).length} still to play) replace malaysiapb.com's copy of this schedule. Results there stay as they are.${list.draft ? " The list stays a draft: later changes wait for the next send." : ""}`,
      confirmLabel: "Send schedule"
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { sent } = await api.sendWebsiteSchedule(listId);
      showToast({ kind: "success", message: sent ? "Sent the schedule to malaysiapb.com." : "malaysiapb.com already has this schedule." });
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Couldn't send the schedule." });
    } finally {
      setBusy(false);
    }
  }

  async function setDraft(draft: boolean) {
    if (!draft) {
      const ok = await confirmAction({
        title: `Publish the schedule of “${listName}”?`,
        message: "It goes on the event page on malaysiapb.com now, and every later change to this list follows by itself.",
        confirmLabel: "Publish schedule"
      });
      if (!ok) return;
    }
    onDraft(draft);
  }

  const scheduleUnsent = status.data.unsentSchedules.includes(listId);
  const scheduleText = list.draft
    ? scheduleUnsent
      ? "Draft: changes stay here until you send them or turn Draft off."
      : "Draft: malaysiapb.com has the latest version."
    : scheduleUnsent
      ? "Sending changes to malaysiapb.com…"
      : "On malaysiapb.com and up to date. Changes go by themselves.";

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    }
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="pba-feed-trigger" title="Where this machine's scores go on malaysiapb.com">
          <Chip tone={!hint ? "neutral" : otherEvent || unknownFields.length || site.keyError ? "warning" : "ok"}>
            <Globe aria-hidden />
            {!hint
              ? "No malaysiapb.com push key"
              : otherEvent
                ? "Another malaysiapb.com event"
                : site.event
                  ? `${site.field ? `${site.field} · ` : ""}${site.event.name}`
                  : "malaysiapb.com push key"}
          </Chip>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="pba-scope pba-pop pba-feed-pop" align="end" sideOffset={6}>
          {site.notice ? (
            <p className="pba-inline-warning" role="status">
              {site.notice}{" "}
              <Button variant="ghost" disabled={busy} onClick={() => void run(() => api.dismissWebsiteNotice(), "Noted.", "Couldn't dismiss.")}>
                OK
              </Button>
            </p>
          ) : null}
          <p className="pba-feed-pop-status">
            <b>
              {!hint
                ? "No push key on this machine"
                : site.event
                  ? `${site.field ?? "This machine"} of “${site.event.name}” · key ends in “${hint}”`
                  : `Push key ends in “${hint}”`}
            </b>
            Create a push key for this machine's field on the event's admin page on malaysiapb.com and paste it here. It decides the event and
            the field for every list on this machine. It is saved on this computer only, outside exports and backups.
          </p>
          {hint && site.keyError ? (
            <p className="pba-inline-warning" role="alert">
              {site.keyError}{" "}
              <Button variant="ghost" disabled={busy} onClick={() => void run(() => api.checkWebsiteKey(), "Checked.", "Couldn't check the key.")}>
                Check again
              </Button>
            </p>
          ) : null}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <input
              className="pba-input"
              style={{ flex: "1 1 220px", minWidth: 0 }}
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Push key"
              placeholder={hint ? "Paste a new key to replace it" : "Paste the push key"}
              value={pushKey}
              disabled={busy}
              onChange={(event) => setPushKey(event.target.value)}
              onKeyDown={onKeyDown}
            />
            <Button disabled={!pushKey.trim() || busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </Button>
            {hint ? (
              <Button variant="danger" disabled={busy} onClick={() => void remove()}>
                Remove
              </Button>
            ) : null}
          </div>
          {otherEvent ? (
            <div style={{ display: "grid", gap: 6 }}>
              <p className="pba-hint">
                “{listName}” was used with another malaysiapb.com event, so nothing from it goes to “{site.event?.name}”.
              </p>
              <div className="pba-feed-pop-actions">
                <Button
                  disabled={busy}
                  onClick={() =>
                    void confirmAction({
                      title: `Use “${listName}” with “${site.event?.name}”?`,
                      message: "Its schedule and every result are sent to this event. The other event keeps what it already has.",
                      confirmLabel: "Use with this event"
                    }).then((ok) => (ok ? run(() => api.attachListToEvent(listId), "The list now goes to this event.", "Couldn't change the list's event.") : undefined))
                  }
                >
                  Use with this event
                </Button>
              </div>
            </div>
          ) : null}
          {sendable && unknownFields.length ? (
            <p className="pba-inline-warning" role="alert">
              malaysiapb.com does not know {unknownFields.map((name) => `“${name}”`).join(", ")}. The event's fields are{" "}
              {site.fields.map((name) => `“${name}”`).join(", ")}. Fix the Field column, or add the field's key on the site.
            </p>
          ) : null}
          {sendable && list.games.length ? (
            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <b style={{ flex: 1 }}>Schedule</b>
                <span className="pba-hint">Draft</span>
                <Switch checked={list.draft} onChange={(draft) => void setDraft(draft)} label="Draft" disabled={busy} />
              </div>
              <p className="pba-hint" role="status">
                {scheduleText}
              </p>
              {scheduleUnsent ? (
                <div className="pba-feed-pop-actions">
                  <Button disabled={busy} onClick={() => void sendSchedule()}>
                    Send schedule
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {sendable ? (
            <>
              <p className="pba-hint">
                Corrections go out by themselves while publishing. After the event, send them here: no live score is shown.
              </p>
              <div className="pba-feed-pop-actions">
                <Button disabled={busy} onClick={() => void send(false)}>
                  Send results
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => void send(true)}>
                  Resend all
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  title="Adds results other machines sent for this event, e.g. the other fields or followers"
                  onClick={() => void getResults()}
                >
                  Get results
                </Button>
              </div>
            </>
          ) : null}
          <details>
            <summary className="pba-hint">malaysiapb.com address (for testing)</summary>
            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              <input
                className="pba-input"
                style={{ flex: 1, minWidth: 0 }}
                aria-label="malaysiapb.com address"
                value={url ?? status.data.url}
                disabled={busy}
                onChange={(event) => setUrl(event.target.value)}
              />
              <Button
                disabled={busy || url === null || url.trim() === status.data.url}
                onClick={() => void run(() => api.saveWebsiteUrl(url!.trim()), "malaysiapb.com address saved.", "Couldn't save the address.").then(() => setUrl(null))}
              >
                Save
              </Button>
            </div>
          </details>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
