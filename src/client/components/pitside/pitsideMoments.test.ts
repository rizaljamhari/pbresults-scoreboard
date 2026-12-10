import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeLiveState, type RawLiveState } from "../../../shared/normalize";
import { pitsideCueSchema } from "../../../shared/appEvents";
import { detectMoments, finishMoment, offerMoment, testMoment, type MomentQueue, type PitsideMoment } from "./pitsideMoments";

/** The raw PBResults feed recorded on 10 Dec 2026: two matches taking turns on one deck, race to 2. */
const recording = readFileSync(new URL("../../../../docs/recordings/pbresults-live-2026-12-10.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as { raw?: RawLiveState })
  .filter((line) => line.raw)
  .map((line) => normalizeLiveState(line.raw!, { sourceStatus: "ok" }));

function describeMoment(moment: PitsideMoment) {
  if (moment.kind === "timeout") return "timeout";
  if (moment.kind === "winner") return `winner ${moment.side} ${moment.team.name} ${moment.final.join("-")}`;
  return `${moment.kind} ${moment.side} ${moment.team.name}`;
}

describe("detectMoments on the real feed", () => {
  it("finds every towel, base, timeout and winner once, on the right side, and nothing when the two matches swap", () => {
    const found = recording.slice(1).flatMap((live, index) => detectMoments(recording[index], live).map(describeMoment));
    expect(found).toEqual([
      "towel right SBJ",
      "timeout",
      "towel left RACUN",
      "base right SSG",
      "winner right SSG 2-0",
      "base right RACUN",
      // A base the referee did not count (the score stayed 1-1); accepted, see the plan.
      "base left RACUN",
      "base right CHAOS",
      "winner right CHAOS 2-1"
    ]);
  });
});

describe("moment queue", () => {
  const moment = (kind: PitsideMoment["kind"], id: number) =>
    (kind === "timeout"
      ? { kind, id }
      : kind === "winner"
        ? { kind, id, side: "left", team: { name: "A", logoAssetId: null }, final: [2, 0] }
        : { kind, id, side: "left", team: { name: "A", logoAssetId: null } }) as PitsideMoment;
  const empty: MomentQueue = { current: null, next: null };

  it("plays the deciding point's base first, then the winner", () => {
    const queue = offerMoment(offerMoment(empty, moment("base", 1)), moment("winner", 2));
    expect(queue.current?.kind).toBe("base");
    expect(finishMoment(queue).current?.kind).toBe("winner");
  });

  it("cuts short for higher or equal priority and drops lower", () => {
    const towel = offerMoment(empty, moment("towel", 1));
    expect(offerMoment(towel, moment("base", 2)).current?.id).toBe(2);
    expect(offerMoment(towel, moment("towel", 3)).current?.id).toBe(3);
    expect(offerMoment(towel, moment("timeout", 4)).current?.id).toBe(1);
    expect(finishMoment(towel).current).toBeNull();
  });
});

describe("Operations test cues", () => {
  it("uses the teams on now, and placeholders with no match", () => {
    const live = recording[71];
    expect(describeMoment(testMoment(live, "base", "right"))).toBe(`base right ${live.displayRightTeam.name}`);
    expect(describeMoment(testMoment(null, "winner", "left"))).toBe("winner left TEAM A 2-1");
    expect(testMoment(null, "timeout", "left").kind).toBe("timeout");
  });

  it("accepts only the known cues", () => {
    expect(pitsideCueSchema.parse({ cue: "test", moment: "towel" })).toEqual({ cue: "test", moment: "towel", side: "left" });
    expect(pitsideCueSchema.safeParse({ cue: "test", moment: "switch" }).success).toBe(false);
    expect(pitsideCueSchema.safeParse({ cue: "guides" }).success).toBe(false);
  });
});
