import { describe, it, expect } from "vitest";
import { boxIoU, computeRepelledDotAnchors, dedupDetections } from "./postprocess";
import type { Detection } from "./types";

describe("computeRepelledDotAnchors", () => {
  it("separates colliding dot centers while keeping each dot inside its own animal bbox", () => {
    const dets: Detection[] = [
      { bbox: [0.4, 0.3, 0.46, 0.38], species: "sheep", confidence: 0.8, trackId: 1 },
      { bbox: [0.405, 0.302, 0.465, 0.382], species: "sheep", confidence: 0.78, trackId: 2 },
    ];
    const pts = computeRepelledDotAnchors(dets);
    expect(pts).toHaveLength(2);
    const dist = Math.hypot(pts[1]![0] - pts[0]![0], pts[1]![1] - pts[0]![1]);
    expect(dist).toBeGreaterThan(0.012);
    expect(pts[0]![0]).toBeGreaterThanOrEqual(0.4);
    expect(pts[0]![0]).toBeLessThanOrEqual(0.46);
  });
});

describe("dedupDetections", () => {
  it("suppresses overlapping synonym duplicates keeping the higher confidence box", () => {
    const dets: Detection[] = [
      { bbox: [0.46, 0.1, 0.56, 0.4], species: "sheep", confidence: 0.33, trackId: 1 },
      { bbox: [0.465, 0.11, 0.555, 0.39], species: "sheep", confidence: 0.24, trackId: 2 },
    ];
    const res = dedupDetections(dets);
    expect(res).toHaveLength(1);
    expect(res[0]?.confidence).toBe(0.33);
  });

  it("keeps distinct overlapping animals standing near each other", () => {
    const dets: Detection[] = [
      { bbox: [0.05, 0.4, 0.22, 0.85], species: "sheep", confidence: 0.6, trackId: 1 },
      { bbox: [0.22, 0.42, 0.38, 0.88], species: "sheep", confidence: 0.53, trackId: 2 },
    ];
    const res = dedupDetections(dets);
    expect(res).toHaveLength(2);
    expect(boxIoU(dets[0]!.bbox, dets[1]!.bbox)).toBe(0);
  });

  it("drops sliced tile fragments wholly contained inside a full-animal box", () => {
    const dets: Detection[] = [
      { bbox: [0.36, 0.32, 0.50, 0.84], species: "sheep", confidence: 0.91, trackId: 1 },
      { bbox: [0.36, 0.56, 0.41, 0.78], species: "sheep", confidence: 0.42, trackId: 2 },
    ];
    const res = dedupDetections(dets);
    expect(res).toHaveLength(1);
    expect(res[0]?.confidence).toBe(0.91);
  });

  it("keeps a peeking animal behind a foreground animal when its head sticks out above", () => {
    const dets: Detection[] = [
      { bbox: [0.0, 0.49, 0.22, 0.88], species: "sheep", confidence: 0.85, trackId: 1 },
      { bbox: [0.0, 0.44, 0.06, 0.76], species: "sheep", confidence: 0.55, trackId: 2 },
    ];
    const res = dedupDetections(dets);
    expect(res).toHaveLength(2);
  });
});
