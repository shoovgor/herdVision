import { describe, expect, it } from "vitest";
import { HerdCounter } from "./counter";
import { computeHomography, FusionTracker, project, type Calibration } from "./fusion";
import type { Detection, FrameResult, Species } from "./types";

// Camera A sees the ground straight; camera B sees it mirrored left-right.
const cal: Calibration = {
  primary: [[0, 0], [1, 0], [1, 1], [0, 1]],
  secondary: [[1, 0], [0, 0], [0, 1], [1, 1]],
};
const det = (id: number, footX: number, footY: number, species: Species = "sheep"): Detection => ({
  bbox: [footX - 0.03, footY - 0.08, footX + 0.03, footY], species, confidence: 0.9, trackId: id,
});
const f = (camera: "primary" | "secondary", d: Detection[]): FrameResult => ({ camera, timestamp: 0, latencyMs: 0, detections: d });

function run(ticks: number, a: Detection[], b: Detection[]) {
  const fusion = new FusionTracker(cal);
  const c = new HerdCounter();
  for (let i = 0; i < ticks; i++) {
    const { frames, merges } = fusion.fuse([f("primary", a), f("secondary", b)]);
    merges.forEach(([x, y]) => c.merge(x, y));
    frames.forEach((fr) => c.ingest(fr));
  }
  return c.estimate();
}

describe("homography", () => {
  it("maps the 4 marks onto the ground square", () => {
    const H = computeHomography([[0.1, 0.5], [0.9, 0.5], [1, 0.9], [0, 0.9]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    const [x, y] = project(H, [0.9, 0.5]);
    expect(x).toBeCloseTo(1, 6);
    expect(y).toBeCloseTo(0, 6);
  });
});

describe("dual-camera fusion", () => {
  it("counts one animal seen by both cameras as 1", () => {
    const e = run(5, [det(1, 0.3, 0.6)], [det(7, 0.7, 0.6)]);
    expect(e.total).toBe(1);
    expect(e.both).toBe(1);
  });

  it("counts an animal hidden from camera A but visible to camera B", () => {
    // A sees the cow only; B also sees two sheep standing behind it.
    const e = run(5, [det(1, 0.5, 0.5, "cattle")], [det(7, 0.5, 0.5, "cattle"), det(8, 0.45, 0.3), det(9, 0.55, 0.3)]);
    expect(e.total).toBe(3);
    expect(e.onlyB).toBe(2);
  });

  it("counts two same-species animals far apart as 2", () => {
    const e = run(5, [det(1, 0.2, 0.5), det(2, 0.8, 0.5)], [det(7, 0.8, 0.5), det(8, 0.2, 0.5)]);
    expect(e.total).toBe(2);
  });

  it("does not match different species at the same spot", () => {
    const e = run(5, [det(1, 0.5, 0.5, "goat")], [det(7, 0.5, 0.5, "sheep")]);
    expect(e.total).toBe(2);
  });

  it("never sums frames", () => {
    const e = run(20, [det(1, 0.3, 0.6), det(2, 0.6, 0.6)], [det(7, 0.7, 0.6), det(8, 0.4, 0.6)]);
    expect(e.total).toBe(2);
  });
});
