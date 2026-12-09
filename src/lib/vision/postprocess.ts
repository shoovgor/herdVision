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
