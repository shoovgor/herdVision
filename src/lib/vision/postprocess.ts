import type { Detection } from "./types";

function boxArea([x1, y1, x2, y2]: [number, number, number, number]): number {
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

export function boxIoU(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Class-agnostic Non-Maximum Suppression + near-duplicate box cleanup.
 * Removes duplicate predictions produced when open-vocabulary synonyms
 * (e.g. "sheep" and "lamb") fire on the same animal.
 */
export function dedupDetections(dets: Detection[], iouThresh = 0.58): Detection[] {
  const sorted = [...dets].sort((a, b) => b.confidence - a.confidence);
  const kept: Detection[] = [];

  for (const cand of sorted) {
    const candArea = boxArea(cand.bbox);
    if (candArea <= 0) continue;

    const duplicate = kept.some((k) => {
      const iou = boxIoU(cand.bbox, k.bbox);
      if (iou > iouThresh) return true;

      // Drop inner body-part sub-boxes, but keep animals whose head peeks above the front animal
      const sameGroup =
        cand.species === k.species ||
        ((cand.species === "sheep" || cand.species === "goat") &&
          (k.species === "sheep" || k.species === "goat"));
      if (sameGroup) {
        const candH = Math.max(1e-6, cand.bbox[3] - cand.bbox[1]);
        const peeksAbove = cand.bbox[1] < k.bbox[1] - 0.06 * candH;
        const ix = Math.max(0, Math.min(cand.bbox[2], k.bbox[2]) - Math.max(cand.bbox[0], k.bbox[0]));
        const iy = Math.max(0, Math.min(cand.bbox[3], k.bbox[3]) - Math.max(cand.bbox[1], k.bbox[1]));
        const contain = (ix * iy) / candArea;
        if (!peeksAbove && contain > 0.88) return true;
      }
      return false;
    });

    if (!duplicate) kept.push(cand);
  }

  // Sort left-to-right, top-to-bottom so box numbering (#1, #2, ...) is easy to scan
  return kept.sort((a, b) => {
    const rowA = Math.floor(a.bbox[1] * 4);
    const rowB = Math.floor(b.bbox[1] * 4);
    if (rowA !== rowB) return rowA - rowB;
    return a.bbox[0] - b.bbox[0];
  });
}

/**
 * Computes normalized `[cx, cy]` dot positions (`0..1` image space) with gentle pairwise
 * spring repulsion so numbered badges on tightly packed sheep don't cover each other,
 * while clamping every dot strictly inside its own animal's bounding box.
 */
export function computeRepelledDotAnchors(
  dets: Detection[],
  customMinDist?: number,
): [number, number][] {
  const n = dets.length;
  if (n === 0) return [];

  const bounds = dets.map((d) => {
    const x1 = Math.min(d.bbox[0], d.bbox[2]);
    const y1 = Math.min(d.bbox[1], d.bbox[3]);
    const x2 = Math.max(d.bbox[0], d.bbox[2]);
    const y2 = Math.max(d.bbox[1], d.bbox[3]);
    const bw = Math.max(0.004, x2 - x1);
    const bh = Math.max(0.004, y2 - y1);
    return {
      minX: x1 + bw * 0.14,
      maxX: x2 - bw * 0.14,
      minY: y1 + bh * 0.14,
      maxY: y2 - bh * 0.14,
    };
  });

  const pts: [number, number][] = dets.map((d) => {
    const x1 = Math.min(d.bbox[0], d.bbox[2]);
    const y1 = Math.min(d.bbox[1], d.bbox[3]);
    const x2 = Math.max(d.bbox[0], d.bbox[2]);
    const y2 = Math.max(d.bbox[1], d.bbox[3]);
    return [(x1 + x2) * 0.5, y1 + (y2 - y1) * 0.35];
  });

  const defaultDist = n >= 95 ? 0.016 : n >= 45 ? 0.02 : 0.024;
  const minDist =
    customMinDist !== undefined && Number.isFinite(customMinDist) && customMinDist > 0
      ? Math.max(0.008, Math.min(0.045, customMinDist))
      : defaultDist;

  for (let iter = 0; iter < 4; iter++) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const pi = pts[i]!;
        const pj = pts[j]!;
        let dx = pj[0] - pi[0];
        let dy = pj[1] - pi[1];
        let dist = Math.hypot(dx, dy);
        if (dist >= minDist) continue;
        if (dist < 1e-5) {
          dx = 0.001;
          dy = 0.001;
          dist = Math.hypot(dx, dy);
        }
        const push = (minDist - dist) * 0.52;
        const ux = (dx / dist) * push;
        const uy = (dy / dist) * push;

        const bi = bounds[i]!;
        const bj = bounds[j]!;
        pi[0] = Math.max(bi.minX, Math.min(bi.maxX, pi[0] - ux));
        pi[1] = Math.max(bi.minY, Math.min(bi.maxY, pi[1] - uy));
        pj[0] = Math.max(bj.minX, Math.min(bj.maxX, pj[0] + ux));
        pj[1] = Math.max(bj.minY, Math.min(bj.maxY, pj[1] + uy));
      }
    }
  }

  return pts;
}
