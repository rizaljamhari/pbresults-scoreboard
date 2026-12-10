import { describe, expect, it } from "vitest";
import { opaqueBounds } from "./PitsideMomentLayer";

describe("opaqueBounds", () => {
  it("finds the visible part of an image with a transparent margin", () => {
    const width = 6;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4);
    for (const [x, y] of [[2, 1], [4, 2]]) data[(y * width + x) * 4 + 3] = 255;
    expect(opaqueBounds(data, width, height)).toEqual({ x: 2, y: 1, w: 3, h: 2 });
  });

  it("is null for a blank image", () => {
    expect(opaqueBounds(new Uint8ClampedArray(16), 2, 2)).toBeNull();
  });
});
