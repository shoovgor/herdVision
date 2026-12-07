import { describe, expect, it } from "vitest";
import { HerdCounter } from "./counter";
import type { FrameResult } from "./types";

const frame = (camera: "primary" | "secondary", ids: number[]): FrameResult => ({
  camera, timestamp: 0, latencyMs: 0,
  detections: ids.map((id) => ({ bbox: [0, 0, 0.1, 0.1], species: "sheep", confidence: 0.9, trackId: id })),
});

describe("HerdCounter", () => {
  it("does not add detections across frames", () => {
    const c = new HerdCounter();
    for (let i = 0; i < 10; i++) c.ingest(frame("primary", [1, 2, 3]));
    expect(c.estimate().total).toBe(3);
  });

  it("does not sum the two cameras", () => {
    const c = new HerdCounter();
    for (let i = 0; i < 5; i++) {
      c.ingest(frame("primary", [1, 2, 3, 4]));
      c.ingest(frame("secondary", [7, 8, 9]));
    }
    expect(c.estimate().total).toBe(4);
  });

  it("ignores tracks seen fewer than 3 frames", () => {
    const c = new HerdCounter();
    c.ingest(frame("primary", [1, 5]));
    c.ingest(frame("primary", [1]));
    c.ingest(frame("primary", [1]));
    expect(c.estimate().total).toBe(1);
  });
});
