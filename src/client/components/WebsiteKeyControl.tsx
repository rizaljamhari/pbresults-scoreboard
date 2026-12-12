import { useState, type KeyboardEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Globe } from "lucide-react";
import { api } from "../api";
import { confirmAction } from "../confirm";
import { useWebsiteStatus } from "../hooks";
import { showToast } from "../toast";
import { Button, Chip } from "./admin/kit";

/**
 * A match list's malaysiapb.com push key: created on the event's admin page there, it decides which event this list's
 * live scores and results go to. Day lists of one event can share a key. Saved on this computer only, outside exports.
 */
export function WebsiteKeyControl({ listId, listName }: { listId: string; listName: string }) {
  const status = useWebsiteStatus();
  const [pushKey, setPushKey] = useState("");
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!status.data) return null;
  const hint = status.data.keyHints[listId] ?? null;

  async function run(action: () => Promise<unknown>, success: string, failure: string) {
    setBusy(true);
    try {
      const next = await action();
      if (next && typeof next === "object" && "keyHints" in next) status.setData?.(next as typeof status.data);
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
    if (await run(() => api.saveWebsiteKey(listId, pushKey.trim()), "Push key saved.", "Couldn't save the push key.")) setPushKey("");
  }

  async function remove() {
    const confirmed = await confirmAction({
      title: `Remove the push key from “${listName}”?`,
      message: "Its live scores and results stop going to malaysiapb.com. Results stay on this list.",
      confirmLabel: "Remove key",
      tone: "danger"
    });
    if (confirmed) await run(() => api.removeWebsiteKey(listId), "Push key removed.", "Couldn't remove the push key.");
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

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    }
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="pba-feed-trigger" title="Where this list's scores go on malaysiapb.com">
          <Chip tone={hint ? "ok" : "neutral"}>
            <Globe aria-hidden />
            {hint ? "malaysiapb.com push key" : "No malaysiapb.com push key"}
          </Chip>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="pba-scope pba-pop pba-feed-pop" align="end" sideOffset={6}>
          <p className="pba-feed-pop-status">
            <b>{hint ? `Push key ends in “${hint}”` : "No push key"}</b>
            Create a push key on the event's admin page on malaysiapb.com and paste it here. It decides which event this list's live scores and
            results go to. Day lists of one event can use the same key. It is saved on this computer only, outside exports and backups.
          </p>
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
          {hint ? (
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
