import { useState, type KeyboardEvent } from "react";
import { api } from "../api";
import { confirmAction } from "../confirm";
import { useCrewStatus } from "../hooks";
import { showToast } from "../toast";
import type { CrewStatus } from "../../shared/crew";
import { Button, Chip, SettingRow, Switch } from "./admin/kit";

function when(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function megabytes(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Crew sync through malaysiapb.com: the master pushes its setup (themes, teams, logos, settings, match lists) and
 * followers pull it, so every field's laptop looks the same. The node key comes from the crew's page on the site.
 */
export function CrewRows() {
  const crew = useCrewStatus();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const status = crew.data;
  if (!status) return null;

  async function run(action: () => Promise<CrewStatus>, success: string | null) {
    setBusy(true);
    try {
      crew.setData?.(await action());
      if (success) showToast({ kind: "success", message: success });
      return true;
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Crew sync failed." });
      void api.getCrewStatus().then((next) => crew.setData?.(next));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveKey() {
    if (!key.trim() || busy) return;
    if (await run(() => api.saveCrewKey(key.trim()), "Node key saved.")) setKey("");
  }

  async function removeKey() {
    const ok = await confirmAction({
      title: "Leave the crew?",
      message: "The node key is removed from this machine. Its data stays as it is, and it works alone from now on.",
      confirmLabel: "Remove key",
      tone: "danger"
    });
    if (ok) await run(() => api.removeCrewKey(), "Node key removed.");
  }

  async function push() {
    const ok = await confirmAction({
      title: "Push this machine's setup to the crew?",
      message: "Themes, teams, logos, settings and match lists become the latest version for every follower. Only new files are uploaded.",
      confirmLabel: "Push to nodes"
    });
    if (ok) await run(() => api.crewAction("push"), "Pushed to malaysiapb.com. Followers can pull it now.");
  }

  async function apply(force: boolean) {
    const ok = await confirmAction({
      title: force ? "Apply now, during the match?" : "Apply the master's setup?",
      message: `This machine's themes, teams, logos, settings and match lists are replaced. A backup is taken first. Results played here and this machine's own settings (feed address and the like) stay.${force ? " The overlay may change on air." : ""}`,
      confirmLabel: force ? "Apply anyway" : "Apply",
      tone: force ? "danger" : undefined
    });
    if (!ok) return;
    setBusy(true);
    try {
      crew.setData?.(await api.crewAction("apply", force));
      showToast({ kind: "success", message: "The master's setup is applied." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Couldn't apply.";
      if (!force && /clock is running/.test(message)) {
        setBusy(false);
        return apply(true);
      }
      showToast({ kind: "error", message });
    } finally {
      setBusy(false);
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void saveKey();
    }
  };
  const working = busy || Boolean(status.busy);
  const role = status.role === "master" ? "Master" : status.role === "follower" ? "Follower" : null;
  const latest = status.latest ? `Version ${status.latest.version}, pushed ${when(status.latest.pushedAt)}${status.latest.rollbackOf ? ` (a copy of version ${status.latest.rollbackOf})` : ""}` : "Nothing pushed yet";

  return (
    <>
      <div className="pba-set-block">
        <b>
          Node key{" "}
          {status.configured ? (
            <Chip tone="ok">
              {role} of {status.crewName ?? "a crew"} · ends in “{status.keyHint}”
            </Chip>
          ) : (
            <Chip>Not in a crew</Chip>
          )}
        </b>
        <p className="pba-hint">
          Paste the node key from the crew's page on malaysiapb.com. The master's key pushes; follower keys pull. Saved on this computer only,
          outside exports and backups. Without a key this machine works alone.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <input
            className="pba-input"
            style={{ flex: "1 1 260px", minWidth: 0 }}
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label="Node key"
            placeholder={status.configured ? "Paste a new key to replace it" : "Paste the node key"}
            value={key}
            disabled={working}
            onChange={(event) => setKey(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <Button disabled={!key.trim() || working} onClick={() => void saveKey()}>
            Save
          </Button>
          {status.configured ? (
            <Button variant="danger" disabled={working} onClick={() => void removeKey()}>
              Remove
            </Button>
          ) : null}
        </div>
      </div>

      {status.configured ? (
        <SettingRow
          title={status.role === "master" ? "Push to nodes" : "Pull from master"}
          hint={
            <>
              On malaysiapb.com: {latest}. {status.role === "master" ? "Pushed from here" : "Applied here"}:{" "}
              {status.localVersion ? `version ${status.localVersion}, ${when(status.localAt)}` : "never"}.
              {status.role === "follower" ? " The first pull downloads every logo: do it before the event, on good internet." : ""}
            </>
          }
        >
          {status.busy ? (
            <span className="pba-hint" role="status">
              {status.busy}…{status.progress && status.progress.total ? ` ${megabytes(status.progress.done)} of ${megabytes(status.progress.total)}` : ""}
            </span>
          ) : null}
          <Button variant="ghost" disabled={working} onClick={() => void run(() => api.crewAction("refresh"), null)}>
            Check
          </Button>
          {status.role === "master" ? (
            <Button variant="primary" disabled={working} onClick={() => void push()}>
              Push to nodes
            </Button>
          ) : (
            <Button variant="primary" disabled={working} onClick={() => void run(() => api.crewAction("pull"), null)}>
              Pull from master
            </Button>
          )}
        </SettingRow>
      ) : null}

      {status.pending ? (
        <SettingRow
          title={`Version ${status.pending.version} is ready to apply`}
          hint={
            <>
              Replaces {status.pending.changes.join(", ")}.
              {status.pending.kept.length ? ` Keeps ${status.pending.kept.join("; ")}.` : ""} Applying waits for a break while a match clock runs.
            </>
          }
        >
          <Button variant="ghost" disabled={working} onClick={() => void run(() => api.crewAction("discard"), null)}>
            Discard
          </Button>
          <Button variant="primary" disabled={working} onClick={() => void apply(false)}>
            Apply
          </Button>
        </SettingRow>
      ) : null}

      {status.role === "follower" ? (
        <SettingRow
          title="Allow setup changes on this machine"
          hint="Off: themes, teams, logos, settings and match list setup come from the master only. Scoring, results and linking tablet names stay open. On lasts until the next pull, which replaces those changes."
        >
          <Switch
            checked={!status.locked}
            label="Allow setup changes"
            disabled={working}
            onChange={(on) => void run(() => api.crewAction(on ? "unlock" : "lock"), on ? "Setup unlocked until the next pull." : "Setup locked.")}
          />
        </SettingRow>
      ) : null}

      {status.lastError && !status.busy ? (
        <p className="pba-inline-warning" role="alert" style={{ margin: "8px 16px" }}>
          {status.lastError}
        </p>
      ) : null}
    </>
  );
}
