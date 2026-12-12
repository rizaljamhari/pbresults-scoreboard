import type { AppSettings } from "../../shared/theme";

/** The settings the Settings page edits. Everything else is changed elsewhere and must never be saved from here. */
export const settingsFormFields = [
  "liveSource",
  "upstreamBaseUrl",
  "liveTransport",
  "pollIntervalMs",
  "manualGameClockSeconds",
  "manualBreakClockSeconds",
  "manualTimeoutSeconds",
  "manualOvertimeClockSeconds",
  "manualOneOnOneClockSeconds",
  "manualAutoStartGameClock",
  "autoRemoveBackgroundUploads",
  "brandName",
  "brandLogoAssetId",
  "brandPoweredBy",
  "pitsideLogoAssetId",
  "pitsideLeftColor",
  "pitsideRightColor",
  "pitsideCredit",
  "pitsideCreditLogoAssetIds",
  "pitsideClockDuringAnimations"
] as const satisfies ReadonlyArray<keyof AppSettings>;

export type SettingsDraft = Pick<AppSettings, (typeof settingsFormFields)[number]>;

export function areSettingsEqual(left: SettingsDraft, right: SettingsDraft): boolean {
  // The sponsor logos are a list: compare their contents, not the array.
  return settingsFormFields.every((field) => JSON.stringify(left[field]) === JSON.stringify(right[field]));
}

export function createSettingsDraft(source: SettingsDraft): SettingsDraft {
  return Object.fromEntries(settingsFormFields.map((field) => [field, source[field]])) as SettingsDraft;
}

/** The draft on top of the latest saved settings, so a save never undoes a change made on another page. */
export function applySettingsDraft(latest: AppSettings, draft: SettingsDraft): AppSettings {
  return { ...latest, ...createSettingsDraft(draft) };
}

/** Manual scoring lengths, in seconds. Null when the value is usable. */
export function durationError(value: number, max: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    return `Use a whole number of seconds from 1 to ${max}.`;
  }
  return null;
}

export const POLL_INTERVAL_MIN_MS = 100;
export const POLL_INTERVAL_MAX_MS = 10000;

export function pollIntervalError(value: number): string | null {
  if (!Number.isInteger(value) || value < POLL_INTERVAL_MIN_MS || value > POLL_INTERVAL_MAX_MS) {
    return `Use a whole number from ${POLL_INTERVAL_MIN_MS} to ${POLL_INTERVAL_MAX_MS} ms.`;
  }
  return null;
}
