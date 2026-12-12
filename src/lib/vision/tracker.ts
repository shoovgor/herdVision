import { boxIoU } from "./postprocess";
import type { Detection, Species } from "./types";

export interface ByteTrackOptions {
  /** Minimum confidence for first-stage association and spawning new tracks. */
  highThresh?: number;
  /** Minimum confidence for second-stage rescue of existing tracks during blur/occlusion. */
  lowThresh?: number;
  /** Maximum consecutive missed frames before dropping a track. */
  maxMissed?: number;
  /** Maximum time in ms without a match before dropping a track. */
  maxStaleMs?: number;
}

interface TrackState {
  id: number;
  bbox: [number, number, number, number];
  vx: number;
  vy: number;
  lastSeenMs: number;
  hits: number;
  missed: number;
  confidence: number;
  speciesVotes: Partial<Record<Species, number>>;
}

function boxCenter([x1, y1, x2, y2]: [number, number, number, number]): [number, number] {
  return [(x1 + x2) * 0.5, (y1 + y2) * 0.5];
}

function boxSize([x1, y1, x2, y2]: [number, number, number, number]): [number, number] {
  return [Math.max(1e-4, x2 - x1), Math.max(1e-4, y2 - y1)];
}

function shiftBox(
  [x1, y1, x2, y2]: [number, number, number, number],
  dx: number,
  dy: number,
): [number, number, number, number] {
  return [x1 + dx, y1 + dy, x2 + dx, y2 + dy];
}

function sameGroup(a: Species, b: Species): boolean {
  if (a === b) return true;
  return (a === "sheep" || a === "goat") && (b === "sheep" || b === "goat");
}

function majoritySpecies(votes: Partial<Record<Species, number>>, fallback: Species): Species {
  let best = fallback;
  let bestScore = -1;
  for (const key of Object.keys(votes) as Species[]) {
    const score = votes[key] ?? 0;
    if (score > bestScore) {
      bestScore = score;
      best = key;
    }
  }
  return best;
}

/**
 * Lightweight two-stage multi-object tracker (ByteTrack + constant-velocity motion model)
 * for real-time in-browser camera and video livestock tracking.
 */
export class ByteTrackLite {
  private tracks: TrackState[] = [];
  private nextId = 1;
  private readonly highThresh: number;
  private readonly lowThresh: number;
  private readonly maxMissed: number;
  private readonly maxStaleMs: number;

  constructor(opts: ByteTrackOptions = {}) {
    this.highThresh = opts.highThresh ?? 0.26;
    this.lowThresh = opts.lowThresh ?? 0.15;
    this.maxMissed = opts.maxMissed ?? 24;
    this.maxStaleMs = opts.maxStaleMs ?? 3200;
  }

  reset() {
    this.tracks = [];
    this.nextId = 1;
  }

  update(detections: Detection[], timestampMs: number): Detection[] {
    // Prune expired tracks first
    this.tracks = this.tracks.filter(
      (t) => t.missed <= this.maxMissed && timestampMs - t.lastSeenMs <= this.maxStaleMs,
    );

    const highDets: Detection[] = [];
    const lowDets: Detection[] = [];
    for (const d of detections) {
      if (d.confidence >= this.highThresh) highDets.push(d);
      else if (d.confidence >= this.lowThresh) lowDets.push(d);
    }

    // Predict current positions using damped constant-velocity model so occluded grazing animals don't drift away
    const predicted = this.tracks.map((t) => {
      const dt = Math.max(0, Math.min(450, timestampMs - t.lastSeenMs));
      const damp = t.missed > 0 ? Math.pow(0.8, t.missed) : 1;
      return shiftBox(t.bbox, t.vx * dt * damp, t.vy * dt * damp);
    });

    const matchedTracks = new Set<number>();
    const matchedHigh = new Set<number>();
    const output: Detection[] = [];

    // Stage 1: Associate all active tracks with high-confidence detections
    const stage1Pairs: { ti: number; di: number; score: number }[] = [];
    for (let ti = 0; ti < this.tracks.length; ti++) {
      const track = this.tracks[ti];
      const pred = predicted[ti];
      if (!track || !pred) continue;
      const [px, py] = boxCenter(pred);
      const [pw, ph] = boxSize(pred);
      const diag = Math.max(0.05, Math.hypot(pw, ph));
      const predArea = pw * ph;
      const trackSpecies = majoritySpecies(track.speciesVotes, "sheep");

      for (let di = 0; di < highDets.length; di++) {
        const det = highDets[di];
        if (!det) continue;
        const iou = boxIoU(pred, det.bbox);
        const [dx, dy] = boxCenter(det.bbox);
        const [dw, dh] = boxSize(det.bbox);
        const dist = Math.hypot(px - dx, py - dy);
        const areaRatio = (dw * dh) / predArea;
        const maxDist = Math.max(0.11, diag * 1.45);

        if (iou < 0.18 && (dist > maxDist || areaRatio < 0.3 || areaRatio > 3.3)) {
          continue;
        }
        const distScore = Math.max(0, 1 - dist / Math.max(0.14, diag * 1.6));
        const speciesBonus = sameGroup(trackSpecies, det.species) ? 0.08 : 0;
        const recencyBonus = track.missed === 0 ? 0.04 : 0;
        stage1Pairs.push({
          ti,
          di,
          score: iou + distScore * 0.5 + speciesBonus + recencyBonus,
        });
      }
    }

    stage1Pairs.sort((a, b) => b.score - a.score);
    for (const pair of stage1Pairs) {
      if (matchedTracks.has(pair.ti) || matchedHigh.has(pair.di)) continue;
      const track = this.tracks[pair.ti];
      const det = highDets[pair.di];
      if (!track || !det) continue;
      matchedTracks.add(pair.ti);
      matchedHigh.add(pair.di);
      output.push(this.applyMatch(track, det, timestampMs));
    }

    // Stage 2: Rescue unmatched confirmed tracks with low-confidence detections (blur/partial occlusion)
    const matchedLow = new Set<number>();
    const stage2Pairs: { ti: number; di: number; score: number }[] = [];
    for (let ti = 0; ti < this.tracks.length; ti++) {
      if (matchedTracks.has(ti)) continue;
      const track = this.tracks[ti];
      const pred = predicted[ti];
      if (!track || !pred || track.hits < 2) continue;
      const [px, py] = boxCenter(pred);
      const [pw, ph] = boxSize(pred);
      const diag = Math.max(0.05, Math.hypot(pw, ph));

      for (let di = 0; di < lowDets.length; di++) {
        const det = lowDets[di];
        if (!det) continue;
        const iou = boxIoU(pred, det.bbox);
        const [dx, dy] = boxCenter(det.bbox);
        const dist = Math.hypot(px - dx, py - dy);
        if (iou < 0.22 && dist > diag * 0.85) continue;
        stage2Pairs.push({ ti, di, score: iou + Math.max(0, 1 - dist / diag) * 0.35 });
      }
    }

    stage2Pairs.sort((a, b) => b.score - a.score);
    for (const pair of stage2Pairs) {
      if (matchedTracks.has(pair.ti) || matchedLow.has(pair.di)) continue;
      const track = this.tracks[pair.ti];
      const det = lowDets[pair.di];
      if (!track || !det) continue;
      matchedTracks.add(pair.ti);
      matchedLow.add(pair.di);
      output.push(this.applyMatch(track, det, timestampMs));
    }

    // Mark remaining unmatched tracks as missed; coast 1 frame for confirmed tracks to prevent UI blink
    for (let ti = 0; ti < this.tracks.length; ti++) {
      if (matchedTracks.has(ti)) continue;
      const track = this.tracks[ti];
      const pred = predicted[ti];
      if (!track || !pred) continue;
      track.missed += 1;
      if (track.missed === 1 && track.hits >= 3) {
        const clamped: [number, number, number, number] = [
          Math.max(0, Math.min(1, pred[0])),
          Math.max(0, Math.min(1, pred[1])),
          Math.max(0, Math.min(1, pred[2])),
          Math.max(0, Math.min(1, pred[3])),
        ];
        output.push({
          bbox: clamped,
          species: majoritySpecies(track.speciesVotes, "sheep"),
          confidence: track.confidence * 0.9,
          trackId: track.id,
          occluded: true,
        });
      }
    }

    // Spawn new tracks from unmatched high-confidence detections
    for (let di = 0; di < highDets.length; di++) {
      if (matchedHigh.has(di)) continue;
      const det = highDets[di];
      if (!det) continue;
      const id = this.nextId++;
      const votes: Partial<Record<Species, number>> = { [det.species]: det.confidence };
      this.tracks.push({
        id,
        bbox: det.bbox,
        vx: 0,
        vy: 0,
        lastSeenMs: timestampMs,
        hits: 1,
        missed: 0,
        confidence: det.confidence,
        speciesVotes: votes,
      });
      output.push({
        ...det,
        trackId: id,
      });
    }

    return output;
  }

  private applyMatch(track: TrackState, det: Detection, timestampMs: number): Detection {
    const dt = timestampMs - track.lastSeenMs;
    const [oldCx, oldCy] = boxCenter(track.bbox);
    const [newCx, newCy] = boxCenter(det.bbox);

    if (dt >= 16 && dt <= 1200) {
      const instVx = Math.max(-0.0025, Math.min(0.0025, (newCx - oldCx) / dt));
      const instVy = Math.max(-0.0025, Math.min(0.0025, (newCy - oldCy) / dt));
      track.vx = track.hits === 1 ? instVx : track.vx * 0.55 + instVx * 0.45;
      track.vy = track.hits === 1 ? instVy : track.vy * 0.55 + instVy * 0.45;
    }

    // Smooth bounding box slightly while keeping tight responsiveness
    track.bbox = [
      det.bbox[0] * 0.82 + track.bbox[0] * 0.18,
      det.bbox[1] * 0.82 + track.bbox[1] * 0.18,
      det.bbox[2] * 0.82 + track.bbox[2] * 0.18,
      det.bbox[3] * 0.82 + track.bbox[3] * 0.18,
    ];
    track.lastSeenMs = timestampMs;
    track.hits += 1;
    track.missed = 0;
    track.confidence = Math.max(det.confidence, track.confidence * 0.85);
    track.speciesVotes[det.species] = (track.speciesVotes[det.species] ?? 0) + det.confidence;

    const stableSpecies = majoritySpecies(track.speciesVotes, det.species);
    return {
      ...det,
      bbox: track.bbox,
      species: stableSpecies,
      trackId: track.id,
    };
  }
}
