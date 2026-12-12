import { describe, expect, it } from "vitest";
import { applySettingsDraft, areSettingsEqual, createSettingsDraft, durationError, pollIntervalError } from "./settingsFormUtils";
import type { AppSettings } from "../../shared/theme";

const sample: AppSettings = {
  upstreamBaseUrl: "http://127.0.0.1:5000",
  publishedThemeId: "theme-1",
  pollEnabled: true,
  pollIntervalMs: 1000,
  liveTransport: "poll",
  liveSource: "pbresults",
  manualGameClockSeconds: 600,
  manualBreakClockSeconds: 120,
  manualTimeoutSeconds: 60,
  manualOvertimeClockSeconds: 180,
  manualOneOnOneClockSeconds: 60,
  manualAutoStartGameClock: true,
  autoRemoveBackgroundUploads: true,
  reduceMotion: false,
  updateCheckEnabled: true,
  updateCheckIntervalHours: 6,
  updateAutoDownload: false,
  brandName: "",
  brandLogoAssetId: null,
  brandPoweredBy: true,
  pitsideLogoAssetId: null,
  pitsideLeftColor: "#e23b3b",
  pitsideRightColor: "#2f7bf5",
  pitsideCredit: "",
  pitsideAnimations: true,
  pitsideClockDuringAnimations: false,
  pitsideEffects: "normal",
  pitsideCreditLogoAssetIds: [],
  pitsideEdgeInset: 0
};

describe("settingsFormUtils", () => {
  it("drafts only the fields the Settings page edits", () => {
    expect(createSettingsDraft(sample)).toEqual({
      liveSource: "pbresults",
      upstreamBaseUrl: "http://127.0.0.1:5000",
      liveTransport: "poll",
      pollIntervalMs: 1000,
      manualGameClockSeconds: 600,
      manualBreakClockSeconds: 120,
      manualTimeoutSeconds: 60,
      manualOvertimeClockSeconds: 180,
      manualOneOnOneClockSeconds: 60,
      manualAutoStartGameClock: true,
      autoRemoveBackgroundUploads: true,
      brandName: "",
      brandLogoAssetId: null,
      brandPoweredBy: true,
      pitsideLogoAssetId: null,
      pitsideLeftColor: "#e23b3b",
      pitsideRightColor: "#2f7bf5",
      pitsideCredit: "",
      pitsideCreditLogoAssetIds: [],
      pitsideClockDuringAnimations: false
    });
  });

  it("compares the edited fields and ignores changes made on other pages", () => {
    expect(areSettingsEqual(sample, createSettingsDraft(sample))).toBe(true);
    expect(areSettingsEqual(sample, { ...sample, pollIntervalMs: 1200 })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, autoRemoveBackgroundUploads: false })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, brandName: "Media Crew" })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, brandLogoAssetId: "asset-1" })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, brandPoweredBy: false })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, pitsideCredit: "Powered by Goro And Friends" })).toBe(false);
    // Sponsor logos are a list: a copy with the same logos is unchanged, a different logo is a change.
    const logos = { ...sample, pitsideCreditLogoAssetIds: ["goro", null] };
    expect(areSettingsEqual(logos, { ...logos, pitsideCreditLogoAssetIds: ["goro", null] })).toBe(true);
    expect(areSettingsEqual(logos, { ...logos, pitsideCreditLogoAssetIds: ["goro", "mpb"] })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, liveSource: "manual" })).toBe(false);
    expect(areSettingsEqual(sample, { ...sample, manualTimeoutSeconds: 90 })).toBe(false);
    const changedElsewhere: AppSettings = { ...sample, publishedThemeId: "theme-2", pollEnabled: false, updateAutoDownload: true };
    expect(areSettingsEqual(sample, changedElsewhere)).toBe(true);
  });

  it("saves the draft on top of the latest settings", () => {
    const latest = { ...sample, publishedThemeId: "theme-2", pollEnabled: false };
    const saved = applySettingsDraft(latest, { ...createSettingsDraft(sample), brandName: "Media Crew" });
    expect(saved).toEqual({ ...latest, brandName: "Media Crew" });
  });

  it("checks manual scoring lengths", () => {
    expect(durationError(600, 5999)).toBeNull();
    expect(durationError(0, 5999)).not.toBeNull();
    expect(durationError(6000, 5999)).not.toBeNull();
    expect(durationError(Number.NaN, 3600)).not.toBeNull();
  });

  it("checks the feed interval range", () => {
    expect(pollIntervalError(500)).toBeNull();
    expect(pollIntervalError(0)).not.toBeNull();
    expect(pollIntervalError(10001)).not.toBeNull();
    expect(pollIntervalError(250.5)).not.toBeNull();
  });
});
