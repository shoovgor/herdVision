import { VISION } from "./constants";
import type { CameraRole, Detection, FrameResult, Species } from "./types";

interface Hit { hits: number; species: Species; conf: number; cams: Set<CameraRole>; occluded: boolean }

/**
 * Counts unique animals. Detections are never summed across frames or cameras.
 * - Fused mode (detections carry globalId): one animal = one global id, whether seen by
 *   one camera or both. Animals hidden from one camera still count once.
 * - Unfused fallback (no calibration): the estimate is the max of the two views.
 */
export class HerdCounter {
  private hits = new Map<string, Hit>();
  private lastFrame = new Map<CameraRole, Detection[]>();

  ingest(frame: FrameResult) {
    this.lastFrame.set(frame.camera, frame.detections);
    for (const d of frame.detections) {
      if (d.confidence < VISION.MIN_CONFIDENCE) continue;
      const key = d.globalId != null ? `g:${d.globalId}` : d.trackId != null ? `${frame.camera}:${d.trackId}` : null;
      if (!key) continue;
      const prev = this.hits.get(key);
      const cams = prev?.cams ?? new Set<CameraRole>();
      cams.add(frame.camera);
      this.hits.set(key, {
        hits: (prev?.hits ?? 0) + 1,
        species: d.species,
        conf: Math.max(prev?.conf ?? 0, d.confidence),
        cams,
        occluded: (prev?.occluded ?? false) || !!d.occluded,
      });
    }
  }

  /** Two global ids turned out to be the same animal. */
  merge(from: number, to: number) {
    const a = this.hits.get(`g:${from}`);
    if (!a) return;
    const b = this.hits.get(`g:${to}`);
    this.hits.set(`g:${to}`, b
      ? { hits: Math.max(a.hits, b.hits), species: b.species, conf: Math.max(a.conf, b.conf), cams: new Set([...a.cams, ...b.cams]), occluded: a.occluded || b.occluded }
      : a);
    this.hits.delete(`g:${from}`);
  }

  inFrame(camera: CameraRole) {
    return this.lastFrame.get(camera)?.length ?? 0;
  }

  private confirmed(prefix: string) {
    return [...this.hits.entries()].filter(([k, v]) => k.startsWith(prefix) && v.hits >= VISION.MIN_TRACK_HITS).map(([, v]) => v);
  }

  uniqueFor(camera: CameraRole) {
    const g = this.confirmed("g:");
    return g.length ? g.filter((t) => t.cams.has(camera)).length : this.confirmed(camera + ":").length;
  }

  estimate() {
    const g = this.confirmed("g:");
    const fused = g.length > 0;
    let best: Hit[], disagreement = 0;
    if (fused) best = g;
    else {
      const a = this.confirmed("primary:");
      const b = this.confirmed("secondary:");
      best = b.length > a.length ? b : a;
      disagreement = a.length && b.length ? Math.abs(a.length - b.length) / Math.max(a.length, b.length) : 0;
    }
    const bySpecies = {} as Partial<Record<Species, number>>;
    for (const t of best) bySpecies[t.species] = (bySpecies[t.species] ?? 0) + 1;
    const avgConf = best.length ? best.reduce((s, t) => s + t.conf, 0) / best.length : 0;
    const both = fused ? g.filter((t) => t.cams.size === 2).length : 0;
    const onlyA = fused ? g.filter((t) => t.cams.size === 1 && t.cams.has("primary")).length : 0;
    const onlyB = fused ? g.filter((t) => t.cams.size === 1 && t.cams.has("secondary")).length : 0;
    const occluded = fused ? g.filter((t) => t.occluded).length : 0;
    return { total: best.length, bySpecies, avgConf, disagreement, fused, both, onlyA, onlyB, occluded };
  }

  reset() {
    this.hits.clear();
    this.lastFrame.clear();
  }
}
