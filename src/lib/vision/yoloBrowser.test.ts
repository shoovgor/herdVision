import { describe, expect, it } from "vitest";
import { ByteTrackLite } from "./tracker";
import { computeLetterbox, decodeYoloOutput, vetoNonLivestock } from "./yoloBrowser";
import type { Detection } from "./types";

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
