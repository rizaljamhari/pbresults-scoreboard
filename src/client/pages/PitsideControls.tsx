import { useEffect, useRef, useState } from "react";
import type { PitsideCue } from "../../shared/appEvents";
import type { AppSettings } from "../../shared/theme";
import { api } from "../api";
import { Button, Segmented, SettingRow, Switch } from "../components/admin/kit";
import { showToast } from "../toast";

const TESTS: Array<{ label: string; cue: Extract<PitsideCue, { cue: "test" }> }> = [
  { label: "Base (left)", cue: { cue: "test", moment: "base", side: "left" } },
  { label: "Towel (right)", cue: { cue: "test", moment: "towel", side: "right" } },
  { label: "Winner (left)", cue: { cue: "test", moment: "winner", side: "left" } },
  { label: "Timeout", cue: { cue: "test", moment: "timeout", side: "left" } }
];

/** Operations controls for the pit TVs (/pitside): animations, tests, clear, and fitting the picture to the TV. */
export function PitsideControls({ settings, onSaved }: { settings: AppSettings; onSaved: (settings: AppSettings) => void }) {
  const [inset, setInset] = useState(settings.pitsideEdgeInset);
  // Not stored: a TV that reloads drops the guides, and so does this page.
  const [guides, setGuides] = useState(false);
  // Saves send the whole settings object; start from the latest so a delayed inset save can't undo another change.
  const latest = useRef(settings);
  latest.current = settings;

  useEffect(() => setInset(settings.pitsideEdgeInset), [settings.pitsideEdgeInset]);

  // The slider saves once it rests, so dragging doesn't send a save per step.
  useEffect(() => {
    if (inset === settings.pitsideEdgeInset) return;
    const timer = window.setTimeout(() => void save({ pitsideEdgeInset: inset }), 400);
    return () => window.clearTimeout(timer);
  }, [inset]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(patch: Partial<AppSettings>) {
    try {
      const next = await api.updateSettings({ ...latest.current, ...patch });
      latest.current = next;
      onSaved(next);
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Failed to save the Pit TV setting." });
    }
  }

  async function send(cue: PitsideCue) {
    try {
      await api.sendPitsideCue(cue);
    } catch (error) {
      showToast({ kind: "error", message: error instanceof Error ? error.message : "The pit TVs didn't get that." });
    }
  }

  return (
    <div className="pba-pit-ops">
      <SettingRow title="Animations" hint="Full screen towel, base, winner and timeout on every pit TV." htmlFor="ops-pitside-animations">
        <Switch
          id="ops-pitside-animations"
          label="Pit TV animations"
          checked={settings.pitsideAnimations}
          onChange={(pitsideAnimations) => void save({ pitsideAnimations })}
        />
      </SettingRow>
      <SettingRow
        title="Animation quality"
        hint="Best for a laptop or PC. Normal for TV sticks and Google TVs. Low if animations still stutter. One screen can override it with ?fx=best in its address."
      >
        <Segmented
          label="Animation quality"
          value={settings.pitsideEffects}
          options={[
            { value: "best", label: "Best" },
            { value: "normal", label: "Normal" },
            { value: "low", label: "Low" }
          ]}
          onChange={(pitsideEffects) => void save({ pitsideEffects })}
        />
      </SettingRow>
      <SettingRow title="Test" hint="Plays on every pit TV with the teams on now, even with animations off.">
        <div className="pba-actions">
          {TESTS.map((test) => (
            <Button key={test.label} onClick={() => void send(test.cue)}>
              {test.label}
            </Button>
          ))}
          <Button variant="ghost" onClick={() => void send({ cue: "clear" })}>
            Clear
          </Button>
        </div>
      </SettingRow>
      <SettingRow
        title={`Edge inset · ${inset}%`}
        hint="For TVs that crop the edges. Try the TV's own picture size setting first (Just Scan, Screen Fit)."
        htmlFor="ops-pitside-inset"
      >
        <input
          id="ops-pitside-inset"
          className="pba-range"
          type="range"
          min={0}
          max={10}
          step={0.5}
          value={inset}
          onChange={(event) => setInset(Number(event.target.value))}
        />
      </SettingRow>
      <SettingRow title="Show edge guides" hint="A yellow frame on the edge of the picture. Raise the inset until the whole frame shows." htmlFor="ops-pitside-guides">
        <Switch
          id="ops-pitside-guides"
          label="Show edge guides"
          checked={guides}
          onChange={(show) => {
            setGuides(show);
            void send({ cue: "guides", show });
          }}
        />
      </SettingRow>
    </div>
  );
}
