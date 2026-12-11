import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { normalizeLiveState } from "../../../shared/normalize";
import { defaultSettings, teamRecordSchema } from "../../../shared/theme";
import { PitsideScreen, creditNames, splitCredit } from "./PitsideScreen";

const settings = { ...defaultSettings, pitsideCredit: "Powered by Goro And Friends · malaysiapb.com" };

function render(live: ReturnType<typeof normalizeLiveState> | null, reconnecting = false) {
  return renderToStaticMarkup(<PitsideScreen live={live} reconnecting={reconnecting} settings={settings} themeEventLogoAssetId={null} assets={[]} teams={[]} />);
}

const breakWithSecondField = normalizeLiveState(
  {
    state: "RUNNING",
    period: "BREAK",
    round: 2,
    mainGame: [
      { name: "SBJ", score: 0 },
      { name: "SSG", score: 1 }
    ],
    secondGame: [
      { name: "RACUN", score: 0 },
      { name: "CHAOS", score: 1 }
    ],
    secondGameTimer: { value: 175, state: 0 },
    gameTimer: { value: 172, state: 0 },
    breakTimer: { value: 84, state: 2 }
  },
  { sourceStatus: "ok" }
);

describe("PitsideScreen", () => {
  it("shows the break clock, the paused game time and the second match", () => {
    const html = render(breakWithSecondField);
    expect(html).toContain("01:24");
    expect(html).toContain("BREAK");
    expect(html).toContain("GAME TIME LEFT:<b>02:52</b>");
    expect(html).toContain("RACUN");
    expect(html).toContain("02:55");
  });

  it("shows the second match's teams by their team names, like the main board", () => {
    const at = new Date(0).toISOString();
    const teams = [
      teamRecordSchema.parse({ id: "t1", canonicalName: "RACUN NUSANTARA", shortName: "RACUN", createdAt: at, updatedAt: at }),
      teamRecordSchema.parse({ id: "t2", canonicalName: "CHAOS BANDITS", scoreboardDisplayName: "CHAOS", createdAt: at, updatedAt: at })
    ];
    const html = renderToStaticMarkup(
      <PitsideScreen live={breakWithSecondField} reconnecting={false} settings={settings} themeEventLogoAssetId={null} assets={[]} teams={teams} />
    );
    expect(html).toContain("RACUN NUSANTARA");
    expect(html).toContain(">CHAOS<");
  });

  it("says BASE toward the team while a base waits for the referee", () => {
    const held = normalizeLiveState(
      { state: "BASE2", period: "GAME", mainGame: [{ name: "SBJ", score: 0 }, { name: "SSG", score: 1 }], gameTimer: { value: 90, state: 0 } },
      { sourceStatus: "ok" }
    );
    const html = render(held);
    expect(html).toMatch(/pitside-label is-held is-(left|right)/);
    expect(html).toContain("BASE");
    expect(html).not.toContain(">GAME<");
    // The theme's own word for a base, when it has one.
    expect(renderToStaticMarkup(<PitsideScreen live={held} reconnecting={false} settings={settings} themeEventLogoAssetId={null} assets={[]} teams={[]} eventWords={{ towel: "TOWEL", base: "POINT", winner: "WINNER" }} />)).toContain("POINT");
    // The base team's own score waits for the point.
    const side = /is-held is-(left|right)/.exec(html)![1];
    expect(html).toContain(`pitside-score is-${side} is-pending`);
  });

  it("flickers the other team's score on a towel: they get the point", () => {
    const html = render(normalizeLiveState({ state: "TOWEL2", period: "GAME", mainGame: [{ name: "SBJ", score: 0 }, { name: "SSG", score: 0 }] }, { sourceStatus: "ok" }));
    const side = /is-held is-(left|right)/.exec(html)![1];
    expect(html).toContain(`pitside-score is-${side === "left" ? "right" : "left"} is-pending`);
    expect(html.match(/is-pending/g)).toHaveLength(1);
  });

  it("hides the second match strip when the feed has none", () => {
    const html = render(normalizeLiveState({ mainGame: [{ name: "SBJ", score: 0 }, { name: "SSG", score: 1 }], secondGame: false }, { sourceStatus: "ok" }));
    expect(html).toContain("SBJ");
    expect(html).not.toContain("pitside-field2");
  });

  it("hides every number while reconnecting", () => {
    const html = render(breakWithSecondField, true);
    expect(html).toContain("SCOREBOARD RECONNECTING");
    expect(html).not.toContain("SBJ");
    expect(html).not.toContain("01:24");
  });

  it("uses the on-air theme's event logo unless the Pit TV setting overrides it", () => {
    const asset = (id: string) => ({ id, url: `/uploads/${id}.png` }) as never;
    const draw = (override: string | null) =>
      renderToStaticMarkup(
        <PitsideScreen live={null} reconnecting={false} settings={{ ...settings, pitsideLogoAssetId: override }} themeEventLogoAssetId="theme-logo" assets={[asset("theme-logo"), asset("pit-logo")]} teams={[]} />
      );
    expect(draw(null)).toContain("/uploads/theme-logo.png");
    expect(draw("pit-logo")).toContain("/uploads/pit-logo.png");
    expect(draw("pit-logo")).not.toContain("theme-logo");
  });

  it("shows the idle screen with no match loaded", () => {
    const html = render(null);
    expect(html).not.toContain("pitside-clock");
    expect(html).not.toContain("RECONNECTING");
    expect(html).toContain("Goro And Friends");
  });
});

describe("splitCredit", () => {
  it("dims the lead-in up to “by” and keeps the rest bright", () => {
    expect(splitCredit("Powered by Goro And Friends · malaysiapb.com")).toEqual({ lead: "Powered by", names: "Goro And Friends · malaysiapb.com" });
    expect(splitCredit("malaysiapb.com")).toEqual({ lead: "", names: "malaysiapb.com" });
  });
});

describe("sponsor line logos", () => {
  const assets = [{ id: "goro", url: "/uploads/goro.png" }, { id: "mpb", url: "/uploads/mpb.svg" }] as never;
  const draw = (credit: string, logos: Array<string | null>) =>
    renderToStaticMarkup(
      <PitsideScreen live={null} reconnecting={false} settings={{ ...settings, pitsideCredit: credit, pitsideCreditLogoAssetIds: logos }} themeEventLogoAssetId={null} assets={assets} teams={[]} />
    );

  it("puts each name's logo before it, in order", () => {
    const html = draw("Powered by Goro And Friends · malaysiapb.com", ["goro", "mpb"]);
    expect(html).toMatch(/Powered by<\/span><span class="pitside-credit-name"><img src="\/uploads\/goro.png"[^>]*><b>Goro And Friends<\/b><\/span><b>·<\/b><span class="pitside-credit-name"><img src="\/uploads\/mpb.svg"[^>]*><b>malaysiapb.com<\/b>/);
  });

  it("leaves out a missing logo, and hides the line without text", () => {
    expect(draw("Powered by Goro And Friends · malaysiapb.com", [null, "mpb"])).not.toContain("goro.png");
    expect(draw("", ["goro"])).not.toContain("pitside-credit");
  });

  it("splits the names on the dot", () => {
    expect(creditNames("Powered by Goro And Friends · malaysiapb.com")).toEqual(["Goro And Friends", "malaysiapb.com"]);
    expect(creditNames("malaysiapb.com")).toEqual(["malaysiapb.com"]);
  });
});
