import { describe, expect, it } from "vitest";
import { ByteTrackLite } from "./tracker";
import {
  computeLetterbox,
  decodeYoloOutput,
  mergeMultiScaleDetections,
  planAdaptiveStreamTiles,
  vetoNonLivestock,
} from "./yoloBrowser";
import type { Detection } from "./types";

describe("Multi-scale adaptive stream tiling & merging", () => {
  it("adapts from single-pass on close-up animals to 3x band-zoom on distant horizon rows", () => {
    const closeUp: Detection[] = [
      { bbox: [0.15, 0.25, 0.45, 0.75], species: "cattle", confidence: 0.9, trackId: null },
      { bbox: [0.55, 0.3, 0.85, 0.8], species: "cattle", confidence: 0.88, trackId: null },
    ];
    expect(planAdaptiveStreamTiles(closeUp, 1920, 1080, "auto").tier).toBe("single");

    // Distant horizon row of small horses (y = 0.56..0.62, ~4% width x 6% height, like IMG_1385_6556.MOV)
    const distantRow: Detection[] = [
      { bbox: [0.1, 0.56, 0.14, 0.62], species: "horse", confidence: 0.42, trackId: null },
      { bbox: [0.32, 0.56, 0.36, 0.62], species: "horse", confidence: 0.51, trackId: null },
      { bbox: [0.66, 0.55, 0.71, 0.62], species: "horse", confidence: 0.63, trackId: null },
    ];
    const bandPlan = planAdaptiveStreamTiles(distantRow, 1920, 1080, "auto");
    expect(bandPlan.tier).toBe("band-3x");
    expect(bandPlan.tiles).toHaveLength(3);
    // Band tiles tightly bracket y ≈ 0.56..0.62 instead of wasting pixels on top sky or foreground
    const [, y0, , y1] = bandPlan.tiles[0]!;
    expect(y0 / 1080).toBeGreaterThan(0.35);
    expect(y1 / 1080).toBeLessThan(0.82);

    // Portrait 9:16 360x640 video (like mori.mp4): runs horizontal band + left/right crops instead of skipping <420px
    const portraitRow: Detection[] = [
      { bbox: [0.22, 0.52, 0.36, 0.62], species: "horse", confidence: 0.48, trackId: null },
      { bbox: [0.58, 0.5, 0.72, 0.6], species: "horse", confidence: 0.54, trackId: null },
    ];
    const portraitPlan = planAdaptiveStreamTiles(portraitRow, 360, 640, "auto");
    expect(portraitPlan.tier).toBe("band-3x");
    expect(portraitPlan.tiles).toHaveLength(3);
  });

  it("splits merged 2-horse coarse boxes and upgrades blurry full-frame cattle to zoomed horses", () => {
    // Coarse full-frame pass: merged 2 touching left horses into 1 wide cattle box, plus blurry cattle on right
    const coarse: Detection[] = [
      { bbox: [0.02, 0.57, 0.095, 0.63], species: "cattle", confidence: 0.41, trackId: null },
      { bbox: [0.65, 0.56, 0.73, 0.62], species: "cattle", confidence: 0.38, trackId: null },
    ];
    // Zoomed 3x band tiles resolve 2 distinct horses inside [0.02..0.095] and sharp horse at [0.65..0.73]
    const zoomed: Detection[] = [
      { bbox: [0.02, 0.57, 0.056, 0.63], species: "horse", confidence: 0.71, trackId: null },
      { bbox: [0.058, 0.57, 0.095, 0.63], species: "horse", confidence: 0.68, trackId: null },
      { bbox: [0.652, 0.56, 0.728, 0.62], species: "horse", confidence: 0.79, trackId: null },
    ];

    const merged = mergeMultiScaleDetections(coarse, zoomed, [], 0.6);
    expect(merged).toHaveLength(3);
    expect(merged.every((d) => d.species === "horse")).toBe(true);
  });

  it("protects large close-up foreground animals from inner tile body-part fragments", () => {
    const largeForeground: Detection[] = [
      { bbox: [0.2, 0.2, 0.6, 0.85], species: "sheep", confidence: 0.92, trackId: null },
    ];
    const innerHeadFragment: Detection[] = [
      { bbox: [0.25, 0.28, 0.4, 0.5], species: "sheep", confidence: 0.64, trackId: null },
    ];
    const merged = mergeMultiScaleDetections(largeForeground, innerHeadFragment, [], 0.55);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.bbox).toEqual([0.2, 0.2, 0.6, 0.85]);
  });
});

describe("ByteTrackLite", () => {
  it("maintains consistent track IDs across moving frames and rescues brief low-conf blur", () => {
    const tracker = new ByteTrackLite({ highThresh: 0.3, lowThresh: 0.16 });

    const f1 = tracker.update(
      [{ bbox: [0.1, 0.4, 0.2, 0.55], species: "sheep", confidence: 0.82, trackId: null }],
      0,
    );
    expect(f1[0]?.trackId).toBe(1);

    const f2 = tracker.update(
      [{ bbox: [0.16, 0.4, 0.26, 0.55], species: "sheep", confidence: 0.79, trackId: null }],
      100,
    );
    expect(f2[0]?.trackId).toBe(1);

    // Low-confidence motion-blurred frame (0.21 < highThresh, >= lowThresh) rescues existing track #1
    const f3 = tracker.update(
      [{ bbox: [0.22, 0.4, 0.32, 0.55], species: "cattle", confidence: 0.21, trackId: null }],
      200,
    );
    expect(f3[0]?.trackId).toBe(1);
    // Majority vote keeps species stable as "sheep" despite 1 noisy frame
    expect(f3[0]?.species).toBe("sheep");
  });
});

describe("YOLO11n browser decoder & dog/person veto", () => {
  it("decodes livestock anchors and vetoes a herding dog misread as cattle while keeping a mounted horse", () => {
    const anchors = 4;
    const channels = 84; // 4 box + 80 COCO classes
    const data = new Float32Array(channels * anchors);
    const lb = computeLetterbox(640, 480, 640, 480);

    const setAnchor = (a: number, cx: number, cy: number, w: number, h: number, cls: number, conf: number) => {
      data[a] = cx;
      data[anchors + a] = cy;
      data[2 * anchors + a] = w;
      data[3 * anchors + a] = h;
      data[(4 + cls) * anchors + a] = conf;
    };

    // Anchor 0: real sheep (COCO 18)
    setAnchor(0, 120, 200, 60, 50, 18, 0.84);
    // Anchor 1 & 2: herding dog at (320, 340) firing as both dog (COCO 16, 0.78) and cow (COCO 19, 0.52)
    setAnchor(1, 320, 340, 110, 90, 16, 0.78);
    setAnchor(2, 322, 342, 108, 88, 19, 0.52);
    // Anchor 3: horse (COCO 17)
    setAnchor(3, 520, 180, 90, 90, 17, 0.81);

    const decoded = decodeYoloOutput(data, [1, channels, anchors], lb, 0.22);
    expect(decoded.livestock.map((d) => d.species).sort()).toEqual(["horse", "sheep"]);

    // Verify rider sitting on top half of horse does NOT veto the horse
    const withRider = vetoNonLivestock(decoded.livestock, [
      { bbox: [0.76, 0.18, 0.85, 0.34], confidence: 0.88, classId: 0 },
    ]);
    expect(withRider).toHaveLength(2);
  });

  it("decodes native YOLO26 end-to-end NMS-free [1, N, 6] output tensors", () => {
    const lb = computeLetterbox(640, 480, 640, 480);
    // [x1, y1, x2, y2, score, classId]
    const data = new Float32Array([
      100, 120, 220, 260, 0.91, 18, // sheep
      300, 200, 420, 340, 0.85, 16, // dog (veto)
      304, 204, 418, 338, 0.48, 19, // same dog misread as cattle -> vetoed
    ]);
    const decoded = decodeYoloOutput(data, [1, 3, 6], lb, 0.22);
    expect(decoded.livestock).toHaveLength(1);
    expect(decoded.livestock[0]?.species).toBe("sheep");
  });
});
