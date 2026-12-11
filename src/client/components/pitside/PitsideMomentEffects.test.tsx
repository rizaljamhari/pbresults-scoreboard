import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PitsideMomentLayer, type PitsideEffects } from "./PitsideMomentLayer";
import type { PitsideMoment } from "./pitsideMoments";

const team = { name: "SSG", logoAssetId: null };
const render = (moment: PitsideMoment, effects: PitsideEffects) =>
  renderToStaticMarkup(<PitsideMomentLayer moment={moment} leftColor="#e23b3b" rightColor="#2f7bf5" logoUrl={() => null} effects={effects} />);

describe("animation quality", () => {
  const winner: PitsideMoment = { kind: "winner", id: 1, side: "left", team, final: [2, 0] };
  const towel: PitsideMoment = { kind: "towel", id: 2, side: "left", team };
  const base: PitsideMoment = { kind: "base", id: 3, side: "left", team };

  it("best draws confetti at three-quarter resolution", () => {
    expect(render(winner, "best")).toContain('width="1440" height="810"');
  });

  it("normal halves the confetti canvas and keeps the rays", () => {
    const html = render(winner, "normal");
    expect(html).toContain('width="960" height="540"');
    expect(html).toContain("pitside-fx-rays");
    expect(html).toContain("fx-normal");
  });

  it("low drops the confetti, rays, wind, paint drops and the flag's waving", () => {
    expect(render(winner, "low")).not.toMatch(/canvas|pitside-fx-rays/);
    const flag = render(towel, "low");
    expect(flag).not.toMatch(/pitside-fx-wind|<animate/);
    expect(render(towel, "normal")).toMatch(/<animate/);
    expect(render(base, "low")).not.toMatch(/pitside-fx-drop|pitside-fx-drip/);
  });
});
