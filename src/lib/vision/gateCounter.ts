import { VISION } from "./constants";
import type { CameraRole, Detection, FrameResult, Species } from "./types";

export interface GateLine {
  a: [number, number];
  b: [number, number];
}

export type GateCountDirectionMode = "forward" | "both" | "net";

export interface GateCrossingEvent {
  id: number;
  trackKey: string;
  trackId: number | null;
  species: Species;
  confidence: number;
  /** +1 = crossed in the gate arrow direction; -1 = crossed opposite to the arrow */
  direction: 1 | -1;
  point: [number, number];
  timestamp: number;
}

export interface GateEstimate {
  total: number;
  forward: number;
  reverse: number;
  net: number;
  bySpecies: Partial<Record<Species, number>>;
  avgConf: number;
}

export const DEFAULT_VERTICAL_GATE: GateLine = {
  a: [0.5, 0.08],
  b: [0.5, 0.92],
};

export const DEFAULT_HORIZONTAL_GATE: GateLine = {
  a: [0.92, 0.55],
  b: [0.08, 0.55],
};

/** Swap endpoints A and B, reversing the forward normal arrow. */
export function flipGateLine(gate: GateLine): GateLine {
  return { a: [gate.b[0], gate.b[1]], b: [gate.a[0], gate.a[1]] };
}

/** Unit forward normal vector `[nx, ny]` pointing in the +1 counting direction. */
export function gateNormal(gate: GateLine): [number, number] {
  const dx = gate.b[0] - gate.a[0];
  const dy = gate.b[1] - gate.a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [1, 0];
  // Screen coords (x right, y down): a=(0.5,0.08)->b=(0.5,0.92) => dx=0, dy>0 => normal=(+1, 0) (Left -> Right)
  return [dy / len, -dx / len];
}

export function gateMidpoint(gate: GateLine): [number, number] {
  return [(gate.a[0] + gate.b[0]) * 0.5, (gate.a[1] + gate.b[1]) * 0.5];
}

function detectionAnchor([x1, y1, x2, y2]: [number, number, number, number]): [number, number] {
  return [(x1 + x2) * 0.5, y1 * 0.35 + y2 * 0.65];
}

function sameSpeciesGroup(a: Species, b: Species): boolean {
  if (a === b) return true;
  return (a === "sheep" || a === "goat") && (b === "sheep" || b === "goat");
}

interface TrackTrajectory {
  originSide: -1 | 0 | 1;
  originPoint: [number, number];
  lastPoint: [number, number];
  lastSignedDist: number;
  lastSeenMs: number;
  countedForward: boolean;
  countedReverse: boolean;
  speciesVotes: Partial<Record<Species, number>>;
  maxConf: number;
}

function bestVotedSpecies(votes: Partial<Record<Species, number>>, fallback: Species): Species {
  let best = fallback;
  let bestVal = -1;
  for (const k of Object.keys(votes) as Species[]) {
    const v = votes[k] ?? 0;
    if (v > bestVal) {
      bestVal = v;
      best = k;
    }
  }
  return best;
}

const HYSTERESIS = 0.012;
const ENDPOINT_MARGIN = 0.05;
const SPATIAL_DEDUP_MS = 850;
const SPATIAL_DEDUP_RADIUS = 0.065;

/**
 * Counts animals crossing a virtual gate line across the camera or video stage.
 * Immune to mid-frame track drops: an animal only counts when its path transitions
 * from one side of the gate line (beyond hysteresis) to the other within segment [A, B].
 */
export class GateCounter {
  private tracks = new Map<string, TrackTrajectory>();
  private events: GateCrossingEvent[] = [];
  private countedIds = new Set<number>();
  private nextEventId = 1;
  private lastInFrame = 0;

  ingest(frame: FrameResult, gate: GateLine): GateCrossingEvent[] {
    if (frame.camera !== "primary") return [];

    const dx = gate.b[0] - gate.a[0];
    const dy = gate.b[1] - gate.a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return [];
    const [nx, ny] = gateNormal(gate);

    const newEvents: GateCrossingEvent[] = [];
    let visibleCount = 0;

    for (const d of frame.detections) {
      if (d.confidence < VISION.MIN_CONFIDENCE) continue;
      visibleCount++;

      const rawId = d.globalId ?? d.trackId;
      if (rawId == null) continue;
      const key = d.globalId != null ? `g:${d.globalId}` : `${frame.camera}:${d.trackId}`;
      const pt = detectionAnchor(d.bbox);
      const signedDist = (pt[0] - gate.a[0]) * nx + (pt[1] - gate.a[1]) * ny;

      let state = this.tracks.get(key);
      if (!state) {
        const initSide: -1 | 0 | 1 =
          signedDist <= -HYSTERESIS ? -1 : signedDist >= HYSTERESIS ? 1 : 0;
        state = {
          originSide: initSide,
          originPoint: pt,
          lastPoint: pt,
          lastSignedDist: signedDist,
          lastSeenMs: frame.timestamp,
          countedForward: false,
          countedReverse: false,
          speciesVotes: { [d.species]: d.confidence },
          maxConf: d.confidence,
        };
        this.tracks.set(key, state);
        continue;
      }

      state.speciesVotes[d.species] = (state.speciesVotes[d.species] ?? 0) + d.confidence;
      state.maxConf = Math.max(state.maxConf, d.confidence);

      // Establish initial side if the track spawned inside the narrow hysteresis band
      if (state.originSide === 0) {
        if (signedDist <= -HYSTERESIS) {
          state.originSide = -1;
          state.originPoint = pt;
        } else if (signedDist >= HYSTERESIS) {
          state.originSide = 1;
          state.originPoint = pt;
        }
      } else if (state.originSide === -1 && signedDist >= HYSTERESIS && !state.countedForward) {
        const crossPt = this.computeIntersection(state.lastPoint, state.lastSignedDist, pt, signedDist);
        const projU = ((crossPt[0] - gate.a[0]) * dx + (crossPt[1] - gate.a[1]) * dy) / lenSq;

        if (projU >= -ENDPOINT_MARGIN && projU <= 1 + ENDPOINT_MARGIN) {
          const species = bestVotedSpecies(state.speciesVotes, d.species);
          if (!this.isDuplicateSpatialCrossing(crossPt, 1, species, frame.timestamp)) {
            const ev: GateCrossingEvent = {
              id: this.nextEventId++,
              trackKey: key,
              trackId: d.trackId,
              species,
              confidence: state.maxConf,
              direction: 1,
              point: crossPt,
              timestamp: frame.timestamp,
            };
            this.events.push(ev);
            newEvents.push(ev);
            if (d.trackId != null) this.countedIds.add(d.trackId);
          }
          state.countedForward = true;
          state.originSide = 1;
          state.originPoint = pt;
        }
      } else if (state.originSide === 1 && signedDist <= -HYSTERESIS && !state.countedReverse) {
        const crossPt = this.computeIntersection(state.lastPoint, state.lastSignedDist, pt, signedDist);
        const projU = ((crossPt[0] - gate.a[0]) * dx + (crossPt[1] - gate.a[1]) * dy) / lenSq;

        if (projU >= -ENDPOINT_MARGIN && projU <= 1 + ENDPOINT_MARGIN) {
          const species = bestVotedSpecies(state.speciesVotes, d.species);
          if (!this.isDuplicateSpatialCrossing(crossPt, -1, species, frame.timestamp)) {
            const ev: GateCrossingEvent = {
              id: this.nextEventId++,
              trackKey: key,
              trackId: d.trackId,
              species,
              confidence: state.maxConf,
              direction: -1,
              point: crossPt,
              timestamp: frame.timestamp,
            };
            this.events.push(ev);
            newEvents.push(ev);
          }
          state.countedReverse = true;
          state.originSide = -1;
          state.originPoint = pt;
        }
      }

      state.lastPoint = pt;
      state.lastSignedDist = signedDist;
      state.lastSeenMs = frame.timestamp;
    }

    this.lastInFrame = visibleCount;
    return newEvents;
  }

  /** Reverse existing crossing directions when the user flips the gate arrow mid-session. */
  flipRecordedDirections() {
    this.countedIds.clear();
    for (const ev of this.events) {
      ev.direction = ev.direction === 1 ? -1 : 1;
      if (ev.direction === 1 && ev.trackId != null) {
        this.countedIds.add(ev.trackId);
      }
    }
    for (const st of this.tracks.values()) {
      st.originSide = st.originSide === -1 ? 1 : st.originSide === 1 ? -1 : 0;
      st.lastSignedDist = -st.lastSignedDist;
      const prevFwd = st.countedForward;
      st.countedForward = st.countedReverse;
      st.countedReverse = prevFwd;
    }
  }

  hasCountedTrack(trackId: number | null | undefined): boolean {
    return trackId != null && this.countedIds.has(trackId);
  }

  recentEvents(nowMs: number, windowMs = 950): GateCrossingEvent[] {
    return this.events.filter((e) => nowMs - e.timestamp >= 0 && nowMs - e.timestamp <= windowMs);
  }

  inFrame(): number {
    return this.lastInFrame;
  }

  estimate(dirMode: GateCountDirectionMode = "forward"): GateEstimate {
    let forward = 0;
    let reverse = 0;
    for (const e of this.events) {
      if (e.direction === 1) forward++;
      else reverse++;
    }

    const activeEvents =
      dirMode === "both" ? this.events : this.events.filter((e) => e.direction === 1);

    const bySpecies: Partial<Record<Species, number>> = {};
    if (dirMode === "net") {
      for (const e of this.events) {
        const next = (bySpecies[e.species] ?? 0) + e.direction;
        if (next > 0) bySpecies[e.species] = next;
        else delete bySpecies[e.species];
      }
    } else {
      for (const e of activeEvents) {
        bySpecies[e.species] = (bySpecies[e.species] ?? 0) + 1;
      }
    }

    const net = Math.max(0, forward - reverse);
    const total = dirMode === "both" ? forward + reverse : dirMode === "net" ? net : forward;
    const avgConf = activeEvents.length
      ? activeEvents.reduce((s, e) => s + e.confidence, 0) / activeEvents.length
      : 0;

    return { total, forward, reverse, net, bySpecies, avgConf };
  }

  reset() {
    this.tracks.clear();
    this.events = [];
    this.countedIds.clear();
    this.nextEventId = 1;
    this.lastInFrame = 0;
  }

  private computeIntersection(
    p1: [number, number],
    d1: number,
    p2: [number, number],
    d2: number,
  ): [number, number] {
    const denom = Math.abs(d1) + Math.abs(d2);
    const t = denom > 1e-6 ? Math.abs(d1) / denom : 0.5;
    return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
  }

  private isDuplicateSpatialCrossing(
    pt: [number, number],
    dir: 1 | -1,
    species: Species,
    timestamp: number,
  ): boolean {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const prev = this.events[i];
      if (!prev) continue;
      if (timestamp - prev.timestamp > SPATIAL_DEDUP_MS) break;
      if (prev.direction !== dir) continue;
      if (!sameSpeciesGroup(prev.species, species)) continue;
      if (Math.hypot(prev.point[0] - pt[0], prev.point[1] - pt[1]) <= SPATIAL_DEDUP_RADIUS) {
        return true;
      }
    }
    return false;
  }
}
