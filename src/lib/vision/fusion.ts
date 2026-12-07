import { VISION } from "./constants";
import type { CameraRole, Detection, FrameResult } from "./types";

export type Pt = [number, number];
export type Homography = number[]; // 9 values, row-major
/** 4 image points per camera (normalized 0..1), tapped on the SAME 4 ground marks in the same order. */
export interface Calibration { primary: Pt[]; secondary: Pt[] }

/** Shared ground map: the 4 marks become the corners of a unit square. */
const GROUND: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

/** Solve the 3x3 homography mapping src[i] -> dst[i] (4 point pairs, DLT with h33 = 1). */
export function computeHomography(src: Pt[], dst: Pt[]): Homography {
  if (src.length !== 4 || dst.length !== 4) throw new Error("need 4 points");
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!, [u, v] = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gaussian elimination with partial pivoting on the 8x9 augmented matrix.
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    if (Math.abs(A[p]![c]!) < 1e-12) throw new Error("degenerate points");
    [A[c], A[p]] = [A[p]!, A[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let k = c; k < 9; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return [...A.map((row, i) => row[8]! / row[i]!), 1];
}

export function project(H: Homography, [x, y]: Pt): Pt {
  const w = H[6]! * x + H[7]! * y + H[8]!;
  return [(H[0]! * x + H[1]! * y + H[2]!) / w, (H[3]! * x + H[4]! * y + H[5]!) / w];
}

/** Where the animal touches the ground: bottom-centre of its box. */
export const footPoint = (d: Detection): Pt => [(d.bbox[0] + d.bbox[2]) / 2, d.bbox[3]];

/**
 * Cross-camera association. Each camera's track id is mapped to a persistent global id.
 * Same species + feet within FUSION_MATCH_DIST on the ground map = the same animal.
 * Animals seen by only one camera keep their own global id, so occluded animals still count.
 */
export class FusionTracker {
  private H: Record<CameraRole, Homography>;
  private local = new Map<string, number>();
  private next = 1;

  constructor(cal: Calibration) {
    this.H = { primary: computeHomography(cal.primary, GROUND), secondary: computeHomography(cal.secondary, GROUND) };
  }

  /** Returns frames with globalId set, plus id merges the counter must apply. */
  fuse(frames: FrameResult[]): { frames: FrameResult[]; merges: [from: number, to: number][] } {
    const a = frames.find((f) => f.camera === "primary");
    const b = frames.find((f) => f.camera === "secondary");
    const merges: [number, number][] = [];
    const key = (cam: CameraRole, d: Detection) => (d.trackId == null ? null : `${cam}:${d.trackId}`);
    const assign = (k: string | null) => {
      if (!k) return null;
      let g = this.local.get(k);
      if (g == null) this.local.set(k, (g = this.next++));
      return g;
    };
    const da = a?.detections ?? [], db = b?.detections ?? [];

    // Greedy minimum-distance matching under a max-distance gate (n is small per frame).
    const pairs: { i: number; j: number; dist: number }[] = [];
    da.forEach((x, i) => {
      const pa = project(this.H.primary, footPoint(x));
      db.forEach((y, j) => {
        if (x.species !== y.species) return;
        const pb = project(this.H.secondary, footPoint(y));
        const dist = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
        if (dist <= VISION.FUSION_MATCH_DIST) pairs.push({ i, j, dist });
      });
    });
    pairs.sort((p, q) => p.dist - q.dist);
    const usedA = new Set<number>(), usedB = new Set<number>();
    const outA = da.map((d) => ({ ...d })), outB = db.map((d) => ({ ...d }));
    for (const { i, j } of pairs) {
      if (usedA.has(i) || usedB.has(j)) continue;
      usedA.add(i); usedB.add(j);
      const ka = key("primary", da[i]!), kb = key("secondary", db[j]!);
      const ga = ka ? this.local.get(ka) : undefined, gb = kb ? this.local.get(kb) : undefined;
      let g: number | null;
      if (ga != null && gb != null && ga !== gb) {
        g = Math.min(ga, gb);
        const from = Math.max(ga, gb);
        for (const [k, v] of this.local) if (v === from) this.local.set(k, g);
        merges.push([from, g]);
      } else g = ga ?? gb ?? (ka || kb ? this.next++ : null);
      if (g != null) { if (ka) this.local.set(ka, g); if (kb) this.local.set(kb, g); }
      outA[i]!.globalId = g; outB[j]!.globalId = g;
    }
    outA.forEach((d, i) => { if (!usedA.has(i)) d.globalId = assign(key("primary", da[i]!)); });
    outB.forEach((d, j) => { if (!usedB.has(j)) d.globalId = assign(key("secondary", db[j]!)); });

    return {
      frames: frames.map((f) => ({ ...f, detections: f.camera === "primary" ? outA : f.camera === "secondary" ? outB : f.detections })),
      merges,
    };
  }

  reset() { this.local.clear(); this.next = 1; }
}
