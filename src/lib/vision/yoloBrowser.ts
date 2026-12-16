import { ByteTrackLite } from "./tracker";
import { boxIoU, dedupDetections } from "./postprocess";
import type { CameraRole, Detection, FrameResult, Species } from "./types";

const MODEL_URL = "/models/yolo11n.onnx";
const ORT_WASM_PATHS = "/ort/";

/** Standard COCO-80 livestock class IDs mapped to HerdVision canonical Species. */
const COCO_SPECIES: Record<number, Species> = {
  17: "horse",
  18: "sheep",
  19: "cattle",
};

/** COCO-80 non-livestock classes used to veto herding dogs, cats, bears, and people. */
const COCO_VETO_IDS = new Set<number>([0, 15, 16, 21]);

/** Class order when a custom 5-species Mongolian YOLO ONNX model is dropped into /models/yolo11n.onnx. */
const CUSTOM_5_SPECIES: Species[] = ["cattle", "sheep", "horse", "goat", "camel"];

export interface VetoBox {
  bbox: [number, number, number, number];
  confidence: number;
  classId: number;
}

export interface DecodedYoloResult {
  livestock: Detection[];
  vetoes: VetoBox[];
}

export function boxIoA(
  inner: [number, number, number, number],
  outer: [number, number, number, number],
): number {
  const ix = Math.max(0, Math.min(inner[2], outer[2]) - Math.max(inner[0], outer[0]));
  const iy = Math.max(0, Math.min(inner[3], outer[3]) - Math.max(inner[1], outer[1]));
  const areaIn = Math.max(1e-6, (inner[2] - inner[0]) * (inner[3] - inner[1]));
  return (ix * iy) / areaIn;
}

/**
 * Drops livestock candidates that actually correspond to a herding dog or person,
 * while preserving a horse when a rider sits on top of it (low whole-box IoU).
 */
export function vetoNonLivestock(candidates: Detection[], vetoes: VetoBox[]): Detection[] {
  if (vetoes.length === 0) return candidates;
  return candidates.filter((cand) => {
    for (const v of vetoes) {
      const sameObject =
        boxIoU(cand.bbox, v.bbox) >= 0.5 ||
        (boxIoA(cand.bbox, v.bbox) >= 0.8 && boxIoA(v.bbox, cand.bbox) >= 0.6);
      if (sameObject && v.confidence >= cand.confidence - 0.1) {
        return false;
      }
    }
    return true;
  });
}

export interface LetterboxTransform {
  inW: number;
  inH: number;
  scale: number;
  padX: number;
  padY: number;
  srcW: number;
  srcH: number;
}

export function computeLetterbox(
  srcW: number,
  srcH: number,
  inW: number,
  inH: number,
): LetterboxTransform {
  const scale = Math.min(inW / Math.max(1, srcW), inH / Math.max(1, srcH));
  const newW = Math.round(srcW * scale);
  const newH = Math.round(srcH * scale);
  const padX = (inW - newW) * 0.5;
  const padY = (inH - newH) * 0.5;
  return { inW, inH, scale, padX, padY, srcW, srcH };
}

/**
 * Decodes Ultralytics YOLO26 / YOLO11 ONNX output tensor:
 * - Standard anchor layout `[1, 4 + numClasses, numAnchors]`
 * - Native YOLO26 end-to-end NMS-free layout `[1, maxDet, 6]` (`[x1, y1, x2, y2, score, cls]`)
 */
export function decodeYoloOutput(
  data: Float32Array,
  dims: readonly number[],
  lb: LetterboxTransform,
  minConf = 0.22,
): DecodedYoloResult {
  const dim1 = dims[1] ?? 0;
  const dim2 = dims[2] ?? 0;

  // Native YOLO26 end-to-end NMS-free export: [1, 300, 6] => [x1, y1, x2, y2, conf, classId]
  if (dim2 === 6 && dim1 > 0) {
    const rawLivestock: Detection[] = [];
    const rawVetoes: VetoBox[] = [];
    const invSrcW = 1 / Math.max(1, lb.srcW);
    const invSrcH = 1 / Math.max(1, lb.srcH);
    const invScale = 1 / lb.scale;

    for (let i = 0; i < dim1; i++) {
      const base = i * 6;
      const conf = data[base + 4] ?? 0;
      if (conf < minConf) continue;
      const cls = Math.round(data[base + 5] ?? -1);
      const px1 = data[base] ?? 0;
      const py1 = data[base + 1] ?? 0;
      const px2 = data[base + 2] ?? 0;
      const py2 = data[base + 3] ?? 0;

      const x1 = Math.max(0, Math.min(1, (px1 - lb.padX) * invScale * invSrcW));
      const y1 = Math.max(0, Math.min(1, (py1 - lb.padY) * invScale * invSrcH));
      const x2 = Math.max(0, Math.min(1, (px2 - lb.padX) * invScale * invSrcW));
      const y2 = Math.max(0, Math.min(1, (py2 - lb.padY) * invScale * invSrcH));
      const normW = x2 - x1;
      const normH = y2 - y1;
      if (normW < 0.005 || normH < 0.005) continue;
      if (normH < 0.05 && normW / normH > 4.2) continue;

      const bbox: [number, number, number, number] = [x1, y1, x2, y2];
      if (COCO_VETO_IDS.has(cls)) {
        if (conf >= 0.3) rawVetoes.push({ bbox, confidence: conf, classId: cls });
        continue;
      }
      const species = COCO_SPECIES[cls] ?? (cls >= 0 && cls < 5 ? CUSTOM_5_SPECIES[cls] : undefined);
      if (!species) continue;
      rawLivestock.push({ bbox, species, confidence: conf, trackId: null });
    }
    return {
      livestock: vetoNonLivestock(dedupDetections(rawLivestock, 0.55), rawVetoes),
      vetoes: rawVetoes,
    };
  }

  const channels = dim1;
  const anchors = dim2;
  const numClasses = channels - 4;
  if (numClasses <= 0 || anchors <= 0) {
    return { livestock: [], vetoes: [] };
  }

  const isCustom5 = numClasses === 5;
  const relevantClasses: number[] = isCustom5
    ? [0, 1, 2, 3, 4]
    : [0, 15, 16, 17, 18, 19, 21].filter((c) => c < numClasses);

  const rawLivestock: Detection[] = [];
  const rawVetoes: VetoBox[] = [];
  const invSrcW = 1 / Math.max(1, lb.srcW);
  const invSrcH = 1 / Math.max(1, lb.srcH);
  const invScale = 1 / lb.scale;

  for (let a = 0; a < anchors; a++) {
    let bestCls = -1;
    let bestConf = minConf;

    for (let k = 0; k < relevantClasses.length; k++) {
      const cls = relevantClasses[k]!;
      const score = data[(4 + cls) * anchors + a] ?? 0;
      if (score >= bestConf) {
        bestConf = score;
        bestCls = cls;
      }
    }
    if (bestCls < 0) continue;

    const cx = data[a] ?? 0;
    const cy = data[anchors + a] ?? 0;
    const bw = data[2 * anchors + a] ?? 0;
    const bh = data[3 * anchors + a] ?? 0;
    if (bw <= 2 || bh <= 2) continue;

    // Un-letterbox back to source pixel coordinates, then normalize to 0..1
    const x1 = Math.max(0, Math.min(1, ((cx - bw * 0.5 - lb.padX) * invScale) * invSrcW));
    const y1 = Math.max(0, Math.min(1, ((cy - bh * 0.5 - lb.padY) * invScale) * invSrcH));
    const x2 = Math.max(0, Math.min(1, ((cx + bw * 0.5 - lb.padX) * invScale) * invSrcW));
    const y2 = Math.max(0, Math.min(1, ((cy + bh * 0.5 - lb.padY) * invScale) * invSrcH));
    const normW = x2 - x1;
    const normH = y2 - y1;
    if (normW < 0.005 || normH < 0.005) continue;
    // Reject flat multi-animal horizontal strip artifacts on distant rows
    if (normH < 0.05 && normW / normH > 4.2) continue;

    const bbox: [number, number, number, number] = [x1, y1, x2, y2];

    if (!isCustom5 && COCO_VETO_IDS.has(bestCls)) {
      if (bestConf >= 0.3) {
        rawVetoes.push({ bbox, confidence: bestConf, classId: bestCls });
      }
      continue;
    }

    const species: Species | undefined = isCustom5
      ? CUSTOM_5_SPECIES[bestCls]
      : COCO_SPECIES[bestCls];
    if (!species) continue;

    rawLivestock.push({
      bbox,
      species,
      confidence: bestConf,
      trackId: null,
    });
  }

  // NMS on vetoes too so we keep only clean non-livestock boxes
  rawVetoes.sort((a, b) => b.confidence - a.confidence);
  const keptVetoes: VetoBox[] = [];
  for (const v of rawVetoes) {
    if (!keptVetoes.some((k) => boxIoU(v.bbox, k.bbox) > 0.55)) {
      keptVetoes.push(v);
    }
  }

  const filtered = vetoNonLivestock(dedupDetections(rawLivestock, 0.52), keptVetoes);
  return { livestock: filtered, vetoes: keptVetoes };
}

type OrtModule = typeof import("onnxruntime-web");
type OrtSession = import("onnxruntime-web").InferenceSession;

interface LoadedRuntime {
  ort: OrtModule;
  session: OrtSession;
  provider: "webgpu" | "wasm";
  inputName: string;
  outputName: string;
  inW: number;
  inH: number;
  tensorBuf: Float32Array;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

let runtimePromise: Promise<LoadedRuntime> | null = null;
let activeBackend: "webgpu" | "wasm" | null = null;

export function getBrowserYoloBackend(): "webgpu" | "wasm" | null {
  return activeBackend;
}

async function loadRuntime(): Promise<LoadedRuntime> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("browser-only");
  }
  if (runtimePromise) return runtimePromise;

  runtimePromise = (async () => {
    const ort = await import("onnxruntime-web");
    ort.env.wasm.wasmPaths = ORT_WASM_PATHS;
    // Keep numThreads=1 unless page is crossOriginIsolated so browsers without COOP/COEP never throw SharedArrayBuffer errors
    ort.env.wasm.numThreads =
      typeof self !== "undefined" && self.crossOriginIsolated
        ? Math.min(4, navigator.hardwareConcurrency || 2)
        : 1;
    ort.env.wasm.simd = true;

    let session: OrtSession | null = null;
    let provider: "webgpu" | "wasm" = "wasm";

    const hasWebGpu = typeof navigator !== "undefined" && "gpu" in navigator;
    if (hasWebGpu) {
      try {
        session = await ort.InferenceSession.create(MODEL_URL, {
          executionProviders: ["webgpu"],
          graphOptimizationLevel: "all",
        });
        provider = "webgpu";
      } catch {
        session = null;
      }
    }

    if (!session) {
      session = await ort.InferenceSession.create(MODEL_URL, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      provider = "wasm";
    }

    const inputName = session.inputNames[0] ?? "images";
    const outputName = session.outputNames[0] ?? "output0";
    const meta = session.inputMetadata[0] as { shape?: readonly (number | string)[] } | undefined;
    const rawH = meta?.shape?.[2];
    const rawW = meta?.shape?.[3];
    const inH = typeof rawH === "number" && rawH > 0 ? rawH : 480;
    const inW = typeof rawW === "number" && rawW > 0 ? rawW : 640;

    const canvas = document.createElement("canvas");
    canvas.width = inW;
    canvas.height = inH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("canvas-2d-unavailable");

    activeBackend = provider;
    return {
      ort,
      session,
      provider,
      inputName,
      outputName,
      inW,
      inH,
      tensorBuf: new Float32Array(3 * inH * inW),
      canvas,
      ctx,
    };
  })().catch((err) => {
    runtimePromise = null;
    throw err;
  });

  return runtimePromise;
}

/** Pre-warm the ONNX model in the background so the first click starts immediately. */
export async function warmupBrowserYolo(): Promise<{ ok: boolean; provider?: "webgpu" | "wasm" }> {
  try {
    const rt = await loadRuntime();
    return { ok: true, provider: rt.provider };
  } catch {
    return { ok: false };
  }
}

async function runSingleCrop(
  rt: LoadedRuntime,
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  minConf: number,
): Promise<DecodedYoloResult> {
  const { ort, session, inputName, outputName, inW, inH, tensorBuf, ctx } = rt;
  const lb = computeLetterbox(sw, sh, inW, inH);
  const drawW = Math.round(sw * lb.scale);
  const drawH = Math.round(sh * lb.scale);
  const dx = Math.round(lb.padX);
  const dy = Math.round(lb.padY);

  // Standard YOLO grey padding (114, 114, 114) + high-quality bilinear resampling for 360p/480p clips
  ctx.fillStyle = "rgb(114,114,114)";
  ctx.fillRect(0, 0, inW, inH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, drawW, drawH);

  const rgba = ctx.getImageData(0, 0, inW, inH).data;
  const planeSize = inW * inH;
  const inv255 = 1 / 255;

  for (let p = 0, i = 0; p < planeSize; p++, i += 4) {
    tensorBuf[p] = (rgba[i] ?? 0) * inv255;
    tensorBuf[planeSize + p] = (rgba[i + 1] ?? 0) * inv255;
    tensorBuf[2 * planeSize + p] = (rgba[i + 2] ?? 0) * inv255;
  }

  const inputTensor = new ort.Tensor("float32", tensorBuf, [1, 3, inH, inW]);
  const outputs = await session.run({ [inputName]: inputTensor });
  const out = outputs[outputName];
  if (!out) return { livestock: [], vetoes: [] };

  const outData = out.data as Float32Array;
  return decodeYoloOutput(outData, out.dims, lb, minConf);
}

export interface AdaptiveTilePlan {
  tier: "single" | "medium-2x" | "band-3x";
  /** Pixel crop rectangles `[x0, y0, x1, y1]` in source frame coordinates. */
  tiles: [number, number, number, number][];
  tileConf: number;
  nmsIou: number;
}

/**
 * Dynamically adapts detection crop scale to the observed size and vertical band of animals:
 * - `single`: Large / close-up animals (`medArea >= 0.018`) — fast single pass, prevents sub-box splitting.
 * - `medium-2x`: Medium pasture animals (`0.0065 <= medArea < 0.018`) — 2 overlapping pasture tiles.
 * - `band-3x`: Small / distant horizon-line herds (`medArea < 0.0065` or `medHeight < 0.088` or `mode === "on"`)
 *   — 3 overlapping 2.5–3× tiles tightly focused around the herd's vertical band `[p10..p90]`.
 */
export function planAdaptiveStreamTiles(
  fullDets: Detection[],
  srcW: number,
  srcH: number,
  mode: "auto" | "on" | "off" = "auto",
  emptyProbe = false,
): AdaptiveTilePlan {
  if (mode === "off" || srcW < 180 || srcH < 180) {
    return { tier: "single", tiles: [], tileConf: 0.2, nmsIou: 0.52 };
  }

  const isPortrait = srcH > srcW * 1.1;

  const areas = fullDets
    .map((d) => Math.max(0, d.bbox[2] - d.bbox[0]) * Math.max(0, d.bbox[3] - d.bbox[1]))
    .sort((a, b) => a - b);
  const heights = fullDets
    .map((d) => Math.max(0, d.bbox[3] - d.bbox[1]))
    .sort((a, b) => a - b);

  const medArea = areas.length > 0 ? (areas[Math.floor(areas.length / 2)] ?? 0) : 0;
  const medHeight = heights.length > 0 ? (heights[Math.floor(heights.length / 2)] ?? 0) : 0;

  let p10 = 0.34;
  let p90 = 0.72;
  if (fullDets.length > 0) {
    const y1s = fullDets.map((d) => d.bbox[1]).sort((a, b) => a - b);
    const y2s = fullDets.map((d) => d.bbox[3]).sort((a, b) => a - b);
    p10 = y1s[Math.floor((y1s.length - 1) * 0.1)] ?? 0.34;
    p90 = y2s[Math.ceil((y2s.length - 1) * 0.9)] ?? 0.72;
  }

  // Portrait 9:16 videos (e.g. 360x640 or 1080x1920): full-frame letterbox into 640x480 wastes >55% width on side padding.
  // Cropping the horizontal valley/river band + left/right overlapping crops boosts effective resolution by 2.4x-3.9x.
  if (
    isPortrait &&
    (mode === "on" ||
      (mode === "auto" &&
        ((fullDets.length >= 1 && (medArea < 0.03 || medHeight < 0.16)) ||
          (fullDets.length === 0 && emptyProbe))))
  ) {
    const spanY = Math.max(0.32, Math.min(0.56, p90 - p10 + 0.18));
    const centerY = (p10 + p90) * 0.5;
    const ny0 = Math.max(0, Math.min(1 - spanY, centerY - spanY * 0.5));
    const ny1 = Math.min(1, ny0 + spanY);
    const y0 = Math.round(srcH * ny0);
    const y1 = Math.round(srcH * ny1);
    return {
      tier: "band-3x",
      tiles: [
        [0, y0, srcW, y1],
        [0, y0, Math.round(srcW * 0.58), y1],
        [Math.round(srcW * 0.42), y0, srcW, y1],
      ],
      tileConf: 0.17,
      nmsIou: 0.6,
    };
  }

  const useBand3x =
    mode === "on" ||
    (mode === "auto" &&
      srcW >= 320 &&
      ((fullDets.length >= 2 && (medArea < 0.0065 || medHeight < 0.088)) ||
        (fullDets.length === 0 && emptyProbe)));

  if (useBand3x) {
    const spanY = Math.max(0.32, Math.min(0.62, p90 - p10 + 0.22));
    const centerY = (p10 + p90) * 0.5;
    const ny0 = Math.max(0, Math.min(1 - spanY, centerY - spanY * 0.5));
    const ny1 = Math.min(1, ny0 + spanY);
    const y0 = Math.round(srcH * ny0);
    const y1 = Math.round(srcH * ny1);
    return {
      tier: "band-3x",
      tiles: [
        [0, y0, Math.round(srcW * 0.4), y1],
        [Math.round(srcW * 0.3), y0, Math.round(srcW * 0.7), y1],
        [Math.round(srcW * 0.6), y0, srcW, y1],
      ],
      tileConf: 0.18,
      nmsIou: 0.6,
    };
  }

  const useMedium2x =
    mode === "auto" && srcW >= 320 && fullDets.length >= 3 && medArea < 0.018;

  if (useMedium2x) {
    const spanY = Math.max(0.54, Math.min(0.85, p90 - p10 + 0.28));
    const centerY = (p10 + p90) * 0.5;
    const ny0 = Math.max(0, Math.min(1 - spanY, centerY - spanY * 0.5));
    const ny1 = Math.min(1, ny0 + spanY);
    const y0 = Math.round(srcH * ny0);
    const y1 = Math.round(srcH * ny1);
    return {
      tier: "medium-2x",
      tiles: [
        [0, y0, Math.round(srcW * 0.56), y1],
        [Math.round(srcW * 0.44), y0, srcW, y1],
      ],
      tileConf: 0.2,
      nmsIou: 0.55,
    };
  }

  return { tier: "single", tiles: [], tileConf: 0.2, nmsIou: 0.5 };
}

/**
 * Scale-aware fusion of coarse full-frame detections with zoomed tile detections:
 * 1) Protects large close-up animals (`area >= 0.02`) from being split into head/leg fragments.
 * 2) Splits under-segmented coarse boxes (e.g. 2 touching distant horses merged into one coarse box)
 *    whenever >= 2 distinct zoomed detections fall inside a small/medium coarse box.
 * 3) Upgrades small coarse detections (`area < 0.02`) with sharper zoomed boxes & species labels
 *    (e.g. distant horse misread as blurry `cattle` at full frame -> resolved as `horse` at 3x zoom).
 */
export function mergeMultiScaleDetections(
  baseDets: Detection[],
  tileDets: Detection[],
  vetoes: VetoBox[],
  nmsIou = 0.55,
): Detection[] {
  if (tileDets.length === 0) {
    return dedupDetections(vetoNonLivestock(baseDets, vetoes), nmsIou);
  }

  const cleanTiles = dedupDetections(tileDets, nmsIou);
  const droppedTileIdx = new Set<number>();
  const keptBase: Detection[] = [];

  for (const fb of baseDets) {
    const fbArea = Math.max(0, fb.bbox[2] - fb.bbox[0]) * Math.max(0, fb.bbox[3] - fb.bbox[1]);

    if (fbArea >= 0.02) {
      keptBase.push(fb);
      for (let ti = 0; ti < cleanTiles.length; ti++) {
        const td = cleanTiles[ti]!;
        const tdH = Math.max(1e-6, td.bbox[3] - td.bbox[1]);
        const peeksAbove = td.bbox[1] < fb.bbox[1] - 0.06 * tdH;
        if (!peeksAbove && boxIoA(td.bbox, fb.bbox) > 0.72) {
          droppedTileIdx.add(ti);
        }
      }
      continue;
    }

    // Small / medium coarse box: check how many distinct zoomed detections resolve inside it
    const innerTiles: Detection[] = [];
    for (let ti = 0; ti < cleanTiles.length; ti++) {
      if (droppedTileIdx.has(ti)) continue;
      const td = cleanTiles[ti]!;
      if (boxIoA(td.bbox, fb.bbox) >= 0.52 || boxIoU(td.bbox, fb.bbox) >= 0.38) {
        innerTiles.push(td);
      }
    }

    // Split merged coarse box when zoomed tiles separate >= 2 distinct animals inside it
    if (innerTiles.length >= 2) {
      continue;
    }

    // Upgrade single small coarse box when zoomed pass has comparable or higher confidence
    if (innerTiles.length === 1 && innerTiles[0]!.confidence >= fb.confidence - 0.06) {
      continue;
    }

    keptBase.push(fb);
  }

  const survivingTiles = cleanTiles.filter((_, idx) => !droppedTileIdx.has(idx));
  const merged = dedupDetections(vetoNonLivestock([...keptBase, ...survivingTiles], vetoes), nmsIou);

  // Stabilize distant Bod-mal (horse vs cattle) low-confidence silhouettes in coherent herds
  const smallBod = merged.filter((d) => {
    const area = (d.bbox[2] - d.bbox[0]) * (d.bbox[3] - d.bbox[1]);
    return area < 0.008 && (d.species === "horse" || d.species === "cattle");
  });
  if (smallBod.length >= 4) {
    let horseWeight = 0;
    let cattleWeight = 0;
    for (const d of smallBod) {
      if (d.confidence < 0.34) continue;
      if (d.species === "horse") horseWeight += d.confidence;
      else cattleWeight += d.confidence;
    }
    const totalWeight = horseWeight + cattleWeight;
    if (totalWeight > 0) {
      const dominant: Species | null =
        horseWeight / totalWeight >= 0.72
          ? "horse"
          : cattleWeight / totalWeight >= 0.72
            ? "cattle"
            : null;
      if (dominant) {
        for (const d of smallBod) {
          if (d.species !== dominant && d.confidence < 0.44) {
            d.species = dominant;
          }
        }
      }
    }
  }

  return merged;
}

/**
 * Real-time in-browser YOLO11n + ByteTrackLite client for camera and video streams.
 * Zero network round-trips; reads frames directly from `<video>` or `<canvas>`.
 */
export class BrowserYoloStreamDetector {
  private trackers: Record<CameraRole, ByteTrackLite> = {
    primary: new ByteTrackLite({ highThresh: 0.26, lowThresh: 0.15 }),
    secondary: new ByteTrackLite({ highThresh: 0.26, lowThresh: 0.15 }),
  };
  private busy = false;
  private frameSeq = 0;

  reset() {
    this.trackers.primary.reset();
    this.trackers.secondary.reset();
    this.frameSeq = 0;
  }

  async detectFromElement(
    camera: CameraRole,
    el: HTMLVideoElement | HTMLCanvasElement | null,
    timestamp: number,
    options?: { wideScene?: "auto" | "on" | "off" },
  ): Promise<FrameResult> {
    if (!el) throw new Error("no-frame");
    const srcW = el instanceof HTMLVideoElement ? el.videoWidth : el.width;
    const srcH = el instanceof HTMLVideoElement ? el.videoHeight : el.height;
    if (!srcW || !srcH) throw new Error("no-frame");

    if (this.busy) {
      throw new Error("busy");
    }
    this.busy = true;
    const seq = ++this.frameSeq;
    const started = performance.now();
    try {
      const rt = await loadRuntime();
      const full = await runSingleCrop(rt, el, 0, 0, srcW, srcH, 0.18);
      const baseDets: Detection[] = [...full.livestock];
      const vetoes: VetoBox[] = [...full.vetoes];

      const wideMode = options?.wideScene ?? "auto";
      const plan = planAdaptiveStreamTiles(baseDets, srcW, srcH, wideMode, seq % 4 === 1);

      let candidates: Detection[];
      if (plan.tiles.length > 0) {
        const seamMargin = 0.025;
        const tileDets: Detection[] = [];

        for (const [x0, y0, x1, y1] of plan.tiles) {
          const tw = x1 - x0;
          const th = y1 - y0;
          if (tw < 64 || th < 64) continue;
          const tileRes = await runSingleCrop(rt, el, x0, y0, tw, th, plan.tileConf);

          for (const v of tileRes.vetoes) {
            vetoes.push({
              ...v,
              bbox: [
                (x0 + v.bbox[0] * tw) / srcW,
                (y0 + v.bbox[1] * th) / srcH,
                (x0 + v.bbox[2] * tw) / srcW,
                (y0 + v.bbox[3] * th) / srcH,
              ],
            });
          }

          for (const d of tileRes.livestock) {
            const touchesSeam =
              (x0 > 0 && d.bbox[0] < seamMargin) ||
              (x1 < srcW && d.bbox[2] > 1 - seamMargin) ||
              (y0 > 0 && d.bbox[1] < seamMargin) ||
              (y1 < srcH && d.bbox[3] > 1 - seamMargin);

            const gbox: [number, number, number, number] = [
              (x0 + d.bbox[0] * tw) / srcW,
              (y0 + d.bbox[1] * th) / srcH,
              (x0 + d.bbox[2] * tw) / srcW,
              (y0 + d.bbox[3] * th) / srcH,
            ];

            if (touchesSeam && baseDets.some((fb) => boxIoA(gbox, fb.bbox) > 0.35)) {
              continue;
            }
            tileDets.push({ ...d, bbox: gbox });
          }
        }

        candidates = mergeMultiScaleDetections(baseDets, tileDets, vetoes, plan.nmsIou);
      } else {
        candidates = dedupDetections(vetoNonLivestock(baseDets, vetoes), plan.nmsIou);
      }

      const tracked = this.trackers[camera].update(candidates, timestamp);
      return {
        camera,
        timestamp,
        detections: tracked,
        latencyMs: performance.now() - started,
      };
    } finally {
      this.busy = false;
    }
  }
}

function loadHtmlImage(source: File | Blob | string | HTMLImageElement): Promise<HTMLImageElement> {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    if (source.complete && source.naturalWidth > 0) return Promise.resolve(source);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let objectUrl: string | null = null;
    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = (e) => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      reject(e);
    };
    if (typeof source === "string") {
      img.src = source;
    } else if (source instanceof Blob) {
      objectUrl = URL.createObjectURL(source);
      img.src = objectUrl;
    }
  });
}

/**
 * High-recall offline photo counting using YOLO11n in the browser:
 * Runs 1 full-frame pass + 2x2 overlapping tiles + adaptive 4x3 / 5x3 deep grids for distant hillside herds,
 * merging coarse-to-fine via `mergeMultiScaleDetections`.
 */
export async function detectPhotoWithYoloInBrowser(
  source: File | Blob | string | HTMLImageElement,
): Promise<Detection[]> {
  const img = await loadHtmlImage(source);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return [];

  const rt = await loadRuntime();
  const full = await runSingleCrop(rt, img, 0, 0, w, h, 0.18);
  let candidates: Detection[] = [...full.livestock];
  const vetoes: VetoBox[] = [...full.vetoes];
  const seamMargin = 0.03;

  const runTileGrid = async (
    rects: [number, number, number, number][],
    tileConf: number,
    maxRelArea = 1.0,
    nmsIou = 0.56,
  ) => {
    const tileDets: Detection[] = [];
    for (const [x0, y0, x1, y1] of rects) {
      const tw = x1 - x0;
      const th = y1 - y0;
      if (tw < 64 || th < 64) continue;
      const tileRes = await runSingleCrop(rt, img, x0, y0, tw, th, tileConf);

      for (const v of tileRes.vetoes) {
        vetoes.push({
          ...v,
          bbox: [
            (x0 + v.bbox[0] * tw) / w,
            (y0 + v.bbox[1] * th) / h,
            (x0 + v.bbox[2] * tw) / w,
            (y0 + v.bbox[3] * th) / h,
          ],
        });
      }

      for (const d of tileRes.livestock) {
        const touchesSeam =
          (x0 > 0 && d.bbox[0] < seamMargin) ||
          (x1 < w && d.bbox[2] > 1 - seamMargin) ||
          (y0 > 0 && d.bbox[1] < seamMargin) ||
          (y1 < h && d.bbox[3] > 1 - seamMargin);

        const gbox: [number, number, number, number] = [
          (x0 + d.bbox[0] * tw) / w,
          (y0 + d.bbox[1] * th) / h,
          (x0 + d.bbox[2] * tw) / w,
          (y0 + d.bbox[3] * th) / h,
        ];

        const relArea = (gbox[2] - gbox[0]) * (gbox[3] - gbox[1]);
        if (relArea > maxRelArea) continue;
        if (touchesSeam && candidates.some((fb) => boxIoA(gbox, fb.bbox) > 0.35)) continue;

        tileDets.push({ ...d, bbox: gbox });
      }
    }
    candidates = mergeMultiScaleDetections(candidates, tileDets, vetoes, nmsIou);
  };

  // Pass 2: 2x2 overlapping tiles (25% overlap) — skip only when scene clearly has <= 4 huge close-up animals
  const medianBoxArea = (items: Detection[]): number => {
    if (items.length === 0) return 1;
    const areas = items
      .map((c) => (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]))
      .sort((a, b) => a - b);
    return areas[Math.floor(areas.length / 2)] ?? 1;
  };

  const initialMedArea = medianBoxArea(candidates);
  if (!(candidates.length >= 1 && candidates.length <= 4 && initialMedArea >= 0.045)) {
    const ov = 0.25;
    const xs2: [number, number][] = [
      [0, Math.round(w * (0.5 + ov * 0.5))],
      [Math.round(w * (0.5 - ov * 0.5)), w],
    ];
    const ys2: [number, number][] = [
      [0, Math.round(h * (0.5 + ov * 0.5))],
      [Math.round(h * (0.5 - ov * 0.5)), h],
    ];
    await runTileGrid(
      xs2.flatMap(([x0, x1]) => ys2.map(([y0, y1]): [number, number, number, number] => [x0, y0, x1, y1])),
      0.18,
      1.0,
      0.55,
    );
  }

  const medArea = medianBoxArea(candidates);

  // Pass 3: Mutually-exclusive deep grid (5x3 aerial micro-grid for tiny hillside animals, OR 4x3 for dense flocks)
  if (candidates.length >= 3 && medArea < 0.0038) {
    const cols5: [number, number][] = [
      [0, Math.round(w * 0.27)],
      [Math.round(w * 0.18), Math.round(w * 0.45)],
      [Math.round(w * 0.36), Math.round(w * 0.64)],
      [Math.round(w * 0.55), Math.round(w * 0.82)],
      [Math.round(w * 0.73), w],
    ];
    const rowsHill: [number, number][] = [
      [Math.round(h * 0.12), Math.round(h * 0.45)],
      [Math.round(h * 0.34), Math.round(h * 0.68)],
      [Math.round(h * 0.56), Math.round(h * 0.94)],
    ];
    await runTileGrid(
      cols5.flatMap(([x0, x1]) =>
        rowsHill.map(([y0, y1]): [number, number, number, number] => [x0, y0, x1, y1]),
      ),
      0.14,
      0.015,
      0.58,
    );
  } else if (candidates.length >= 12 || (candidates.length >= 3 && medArea < 0.008)) {
    const cols4: [number, number][] = [
      [0, Math.round(w * 0.32)],
      [Math.round(w * 0.22), Math.round(w * 0.55)],
      [Math.round(w * 0.45), Math.round(w * 0.78)],
      [Math.round(w * 0.68), w],
    ];
    const rows3: [number, number][] = [
      [0, Math.round(h * 0.42)],
      [Math.round(h * 0.29), Math.round(h * 0.71)],
      [Math.round(h * 0.58), h],
    ];
    await runTileGrid(
      cols4.flatMap(([x0, x1]) => rows3.map(([y0, y1]): [number, number, number, number] => [x0, y0, x1, y1])),
      0.16,
      0.035,
      0.57,
    );

    if (candidates.length >= 25) {
      const ry0 = Math.round(h * 0.03);
      const ry1 = Math.round(h * 0.46);
      const ridgeCols: [number, number, number, number][] = [
        [0, ry0, Math.round(w * 0.26), ry1],
        [Math.round(w * 0.18), ry0, Math.round(w * 0.44), ry1],
        [Math.round(w * 0.37), ry0, Math.round(w * 0.63), ry1],
        [Math.round(w * 0.56), ry0, Math.round(w * 0.82), ry1],
        [Math.round(w * 0.74), ry0, w, ry1],
      ];
      await runTileGrid(ridgeCols, 0.15, 0.018, 0.58);
    }
  }

  const finalNms = medArea < 0.008 || candidates.length >= 30 ? 0.58 : 0.52;
  const merged = dedupDetections(vetoNonLivestock(candidates, vetoes), finalNms);
  return merged.map((d, idx) => ({
    ...d,
    trackId: idx + 1,
  }));
}
