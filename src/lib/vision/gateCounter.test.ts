import { describe, expect, it } from "vitest";
import {
  DEFAULT_HORIZONTAL_GATE,
  DEFAULT_VERTICAL_GATE,
  flipGateLine,
  GateCounter,
} from "./gateCounter";
import type { FrameResult, Species } from "./types";

function makeFrame(
  timestamp: number,
  animals: { id: number; cx: number; cy: number; species?: Species }[],
): FrameResult {
  return {
    camera: "primary",
    timestamp,
    latencyMs: 20,
    detections: animals.map((a) => ({
      bbox: [a.cx - 0.04, a.cy - 0.06, a.cx + 0.04, a.cy + 0.04],
      species: a.species ?? "sheep",
      confidence: 0.85,
      trackId: a.id,
    })),
  };
}

describe("GateCounter", () => {
  it("counts an animal crossing the vertical gate from left to right exactly once", () => {
    const gc = new GateCounter();
    const xs = [0.25, 0.38, 0.495, 0.505, 0.62, 0.75];
    xs.forEach((x, idx) => {
      gc.ingest(makeFrame(idx * 100, [{ id: 1, cx: x, cy: 0.5 }]), DEFAULT_VERTICAL_GATE);
    });

    const est = gc.estimate("forward");
    expect(est.total).toBe(1);
    expect(est.forward).toBe(1);
    expect(est.reverse).toBe(0);
    expect(est.bySpecies.sheep).toBe(1);
    expect(gc.hasCountedTrack(1)).toBe(true);
  });

  it("ignores bbox jitter right on the gate line without double-counting", () => {
    const gc = new GateCounter();
    const xs = [0.35, 0.495, 0.504, 0.497, 0.503, 0.54, 0.502, 0.53];
    xs.forEach((x, idx) => {
      gc.ingest(makeFrame(idx * 80, [{ id: 7, cx: x, cy: 0.45 }]), DEFAULT_VERTICAL_GATE);
    });
    expect(gc.estimate("forward").total).toBe(1);
  });

  it("does not falsely count a new track ID that spawns already past the gate line", () => {
    const gc = new GateCounter();
    // Track #1 crosses properly
    gc.ingest(makeFrame(0, [{ id: 1, cx: 0.35, cy: 0.5 }]), DEFAULT_VERTICAL_GATE);
    gc.ingest(makeFrame(100, [{ id: 1, cx: 0.6, cy: 0.5 }]), DEFAULT_VERTICAL_GATE);
    // Track #1 is lost and respawns as #99 on the right side
    gc.ingest(makeFrame(300, [{ id: 99, cx: 0.68, cy: 0.5 }]), DEFAULT_VERTICAL_GATE);
    gc.ingest(makeFrame(400, [{ id: 99, cx: 0.78, cy: 0.5 }]), DEFAULT_VERTICAL_GATE);

    expect(gc.estimate("forward").total).toBe(1);
  });

  it("recovers reverse-moving herds when flipping gate direction mid-session", () => {
    const gc = new GateCounter();
    // Two goats walk right -> left (against default left -> right arrow)
    gc.ingest(
      makeFrame(0, [
        { id: 1, cx: 0.7, cy: 0.35, species: "goat" },
        { id: 2, cx: 0.72, cy: 0.65, species: "goat" },
      ]),
      DEFAULT_VERTICAL_GATE,
    );
    gc.ingest(
      makeFrame(150, [
        { id: 1, cx: 0.35, cy: 0.35, species: "goat" },
        { id: 2, cx: 0.36, cy: 0.65, species: "goat" },
      ]),
      DEFAULT_VERTICAL_GATE,
    );

    expect(gc.estimate("forward").total).toBe(0);
    expect(gc.estimate("forward").reverse).toBe(2);

    const flipped = flipGateLine(DEFAULT_VERTICAL_GATE);
    gc.flipRecordedDirections();
    expect(gc.estimate("forward").total).toBe(2);

    // Third goat continues right -> left under the flipped gate
    gc.ingest(makeFrame(300, [{ id: 3, cx: 0.7, cy: 0.5, species: "goat" }]), flipped);
    gc.ingest(makeFrame(450, [{ id: 3, cx: 0.35, cy: 0.5, species: "goat" }]), flipped);
    expect(gc.estimate("forward").total).toBe(3);
  });

  it("counts animals crossing a horizontal gate top-to-bottom", () => {
    const gc = new GateCounter();
    gc.ingest(makeFrame(0, [{ id: 4, cx: 0.5, cy: 0.35, species: "horse" }]), DEFAULT_HORIZONTAL_GATE);
    gc.ingest(makeFrame(120, [{ id: 4, cx: 0.5, cy: 0.72, species: "horse" }]), DEFAULT_HORIZONTAL_GATE);
    expect(gc.estimate("forward").total).toBe(1);
    expect(gc.estimate("forward").bySpecies.horse).toBe(1);
  });
});
