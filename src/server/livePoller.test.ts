import { describe, expect, it } from "vitest";
import { parseStreamMessage, streamUrlFor } from "./livePoller.js";

describe("tablet stream", () => {
  it("points at /stream on the tablet's host and port", () => {
    expect(streamUrlFor("http://192.168.1.20:5000")).toBe("ws://192.168.1.20:5000/stream");
    expect(streamUrlFor("https://example.com/anything")).toBe("wss://example.com/stream");
  });

  it("reads the /live payload the tablet sends as text inside the message", () => {
    const live = { mainGame: [{ name: "Alpha", score: 2 }, { name: "Bravo", score: 1 }] };
    expect(parseStreamMessage(JSON.stringify({ action: "state", state: JSON.stringify(live) }))).toEqual(live);
    expect(parseStreamMessage(JSON.stringify({ action: "state", state: live }))).toEqual(live);
  });

  it("ignores the greeting and anything it cannot read", () => {
    expect(parseStreamMessage("hey")).toBeNull();
    expect(parseStreamMessage(JSON.stringify({ action: "state", state: null }))).toBeNull();
    expect(parseStreamMessage(JSON.stringify({ action: "state", state: "not json" }))).toBeNull();
    expect(parseStreamMessage(JSON.stringify({ action: "other" }))).toBeNull();
    expect(parseStreamMessage(new ArrayBuffer(2))).toBeNull();
  });
});
