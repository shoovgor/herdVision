import { supabase } from "@/integrations/supabase/client";
import type { PastureRecord } from "@/lib/records";
import { SPECIES_LABEL } from "@/lib/vision/constants";
import type { Detection, Species } from "@/lib/vision/types";

export interface RegisteredAnimal {
  id: string;
  name: string;
  species: Species;
  /** Auto-detected Mongolian coat/marking descriptor (e.g. "Хүрэн / Хээр", "Алаг", "Цагаан"). */
  coatLabel: string;
  cropUrl: string;
  /** 128-D L2-normalized EmbeddingGemma 2 MRL visual embedding when available. */
  embedding: number[] | null;
  /** 48-D multi-zone torso coat & contrast descriptor (always available, works offline). */
  coatSignature: number[];
  seenCount: number;
  notes: string;
  lastSeenAt: number;
  createdAt: number;
}

export interface CroppedAnimalCandidate {
  detectionIndex: number;
  detection: Detection;
  cropDataUrl: string;
  coatSignature: number[];
  coatLabel: string;
}

export interface AnimalMatch {
  animal: RegisteredAnimal;
  detectionIndex: number;
  similarity: number;
  method: "embeddinggemma" | "coat";
}

export interface HerdReIdReport {
  matched: AnimalMatch[];
  missing: RegisteredAnimal[];
  unregisteredIndices: number[];
}

export interface SpeciesDropItem {
  label: string;
  previous: number;
  current: number;
  missing: number;
}

export interface CountDropReport {
  previousRecordAt: number;
  previousTotal: number;
  currentTotal: number;
  totalMissing: number;
  drops: SpeciesDropItem[];
}

export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] ?? 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-6) return vec.map(() => 0);
  return vec.map((v) => Number((v / norm).toFixed(4)));
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-6 ? dot / denom : 0;
}

/**
 * Classifies Mongolian livestock coat color ("Зүс") from RGB statistics of the animal's torso.
 */
export function classifyMongolianCoat(
  meanR: number,
  meanG: number,
  meanB: number,
  lumStd: number,
  darkFrac: number,
  brightFrac: number,
): string {
  if (lumStd >= 0.19 && darkFrac >= 0.16 && brightFrac >= 0.16) {
    return "Алаг";
  }
  const lum = 0.299 * meanR + 0.587 * meanG + 0.114 * meanB;
  const maxC = Math.max(meanR, meanG, meanB);
  const minC = Math.min(meanR, meanG, meanB);
  const sat = maxC > 0.01 ? (maxC - minC) / maxC : 0;

  if (lum < 0.25 || darkFrac > 0.65) return "Хар / Бараан";
  if (lum > 0.68 && sat < 0.22) return "Цагаан / Цайвар";
  if (meanR > meanG * 1.12 && meanG >= meanB * 0.95) {
    return lum > 0.52 ? "Хонгор / Шаргал" : "Хүрэн / Хээр";
  }
  if (sat < 0.18) return "Бор / Саарал";
  return "Хүрэн / Бор";
}

/**
 * Extracts a 192px portrait thumbnail and a 48-D 6-zone coat & pattern descriptor
 * from an image/video/canvas element for a single animal bounding box.
 */
export function extractAnimalCropAndSignature(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  detection: Detection,
  index: number,
): CroppedAnimalCandidate {
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;

  if (typeof document === "undefined" || !srcW || !srcH) {
    return {
      detectionIndex: index,
      detection,
      cropDataUrl: "",
      coatSignature: new Array<number>(48).fill(0),
      coatLabel: "Бор / Цайвар",
    };
  }

  const [x1, y1, x2, y2] = detection.bbox;
  const bw = Math.max(0.01, x2 - x1);
  const bh = Math.max(0.01, y2 - y1);

  // Add 6% context padding for the visual portrait thumbnail
  const padX = bw * 0.06;
  const padY = bh * 0.06;
  const cx1 = Math.max(0, (x1 - padX) * srcW);
  const cy1 = Math.max(0, (y1 - padY) * srcH);
  const cx2 = Math.min(srcW, (x2 + padX) * srcW);
  const cy2 = Math.min(srcH, (y2 + padY) * srcH);
  const cw = Math.max(8, cx2 - cx1);
  const ch = Math.max(8, cy2 - cy1);

  const maxThumb = 180;
  const scale = Math.min(1, maxThumb / Math.max(cw, ch));
  const tw = Math.max(16, Math.round(cw * scale));
  const th = Math.max(16, Math.round(ch * scale));

  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const tctx = thumbCanvas.getContext("2d");
  if (tctx) {
    tctx.drawImage(source, cx1, cy1, cw, ch, 0, 0, tw, th);
  }
  const cropDataUrl = tctx ? thumbCanvas.toDataURL("image/jpeg", 0.76) : "";

  // Sample inner 64% torso region on a 24x24 grid so grass/sky borders don't pollute coat features
  const grid = 24;
  const sigCanvas = document.createElement("canvas");
  sigCanvas.width = grid;
  sigCanvas.height = grid;
  const sctx = sigCanvas.getContext("2d", { willReadFrequently: true });
  if (!sctx) {
    return {
      detectionIndex: index,
      detection,
      cropDataUrl,
      coatSignature: new Array<number>(48).fill(0),
      coatLabel: "Бор / Цайвар",
    };
  }

  const ix1 = Math.max(0, (x1 + bw * 0.18) * srcW);
  const iy1 = Math.max(0, (y1 + bh * 0.18) * srcH);
  const iw = Math.max(4, bw * 0.64 * srcW);
  const ih = Math.max(4, bh * 0.64 * srcH);
  sctx.drawImage(source, ix1, iy1, iw, ih, 0, 0, grid, grid);
  const rgba = sctx.getImageData(0, 0, grid, grid).data;

  // 3 vertical rows x 2 horizontal cols = 6 spatial zones x 8 features = 48-D signature
  const rawFeatures: number[] = [];
  let globalR = 0;
  let globalG = 0;
  let globalB = 0;
  let globalN = 0;
  let globalDark = 0;
  let globalBright = 0;
  const allLums: number[] = [];

  for (let zr = 0; zr < 3; zr++) {
    for (let zc = 0; zc < 2; zc++) {
      const yStart = zr * 8;
      const yEnd = yStart + 8;
      const xStart = zc * 12;
      const xEnd = xStart + 12;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumSat = 0;
      let darkCount = 0;
      let count = 0;
      const zoneLums: number[] = [];

      for (let py = yStart; py < yEnd; py++) {
        for (let px = xStart; px < xEnd; px++) {
          const off = (py * grid + px) * 4;
          const r = (rgba[off] ?? 0) / 255;
          const g = (rgba[off + 1] ?? 0) / 255;
          const b = (rgba[off + 2] ?? 0) / 255;

          // Skip obvious green pasture background pixels leaking inside bbox corners
          const isGreenGrass = g > r * 1.12 && g > b * 1.15 && g > 0.25;
          if (isGreenGrass) continue;

          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = maxC > 0.01 ? (maxC - minC) / maxC : 0;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;

          sumR += r;
          sumG += g;
          sumB += b;
          sumSat += sat;
          if (maxC < 0.3) darkCount++;
          zoneLums.push(lum);
          count++;

          globalR += r;
          globalG += g;
          globalB += b;
          globalN++;
          if (lum < 0.28) globalDark++;
          if (lum > 0.64) globalBright++;
          allLums.push(lum);
        }
      }

      if (count === 0) {
        rawFeatures.push(0.5, 0.5, 0.5, 0.5, 0, 0.5, 0, 0);
        continue;
      }

      const mR = sumR / count;
      const mG = sumG / count;
      const mB = sumB / count;
      const mLum = 0.299 * mR + 0.587 * mG + 0.114 * mB;
      const variance =
        zoneLums.reduce((s, l) => s + (l - mLum) * (l - mLum), 0) / Math.max(1, zoneLums.length);
      const stdLum = Math.sqrt(variance);
      const warmth = (mR - mB + 1) * 0.5;
      const mSat = sumSat / count;
      const darkFrac = darkCount / count;

      rawFeatures.push(mR, mG, mB, mLum, stdLum * 2, warmth, mSat, darkFrac);
    }
  }

  const gCount = Math.max(1, globalN);
  const gR = globalR / gCount;
  const gG = globalG / gCount;
  const gB = globalB / gCount;
  const gLum = 0.299 * gR + 0.587 * gG + 0.114 * gB;
  const gStd = Math.sqrt(
    allLums.reduce((s, l) => s + (l - gLum) * (l - gLum), 0) / Math.max(1, allLums.length),
  );

  const coatLabel = classifyMongolianCoat(
    gR,
    gG,
    gB,
    gStd,
    globalDark / gCount,
    globalBright / gCount,
  );

  return {
    detectionIndex: index,
    detection,
    cropDataUrl,
    coatSignature: l2Normalize(rawFeatures),
    coatLabel,
  };
}

/**
 * Matches detected animal crops in the current scan against the herder's registered animals
 * using EmbeddingGemma 2 visual embeddings (when available) blended with 48-D coat descriptors.
 * Returns matched individuals, missing registered individuals, and unregistered new detections.
 */
export function matchDetectionsToRoster(
  roster: RegisteredAnimal[],
  candidates: CroppedAnimalCandidate[],
): HerdReIdReport {
  if (roster.length === 0) {
    return {
      matched: [],
      missing: [],
      unregisteredIndices: candidates.map((c) => c.detectionIndex),
    };
  }

  interface Pair {
    ri: number;
    ci: number;
    score: number;
    method: "embeddinggemma" | "coat";
  }

  const pairs: Pair[] = [];
  for (let ri = 0; ri < roster.length; ri++) {
    const reg = roster[ri]!;
    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci]!;
      const sameExact = reg.species === cand.detection.species;
      const bothBog =
        (reg.species === "sheep" || reg.species === "goat") &&
        (cand.detection.species === "sheep" || cand.detection.species === "goat");
      if (!sameExact && !bothBog) continue;

      const speciesPenalty = sameExact ? 0 : 0.06;
      const hasGemma =
        reg.embedding &&
        reg.embedding.length >= 32 &&
        cand.detection.embedding &&
        cand.detection.embedding.length >= 32;

      const coatSim =
        reg.coatSignature.length > 0 && cand.coatSignature.length > 0
          ? cosineSimilarity(reg.coatSignature, cand.coatSignature)
          : 0;

      if (hasGemma) {
        const gemmaSim = cosineSimilarity(reg.embedding!, cand.detection.embedding!);
        const blended = 0.72 * gemmaSim + 0.28 * (coatSim > 0 ? coatSim : gemmaSim) - speciesPenalty;
        if (blended >= 0.68) {
          pairs.push({ ri, ci, score: blended, method: "embeddinggemma" });
        }
      } else if (coatSim > 0) {
        const score = coatSim - speciesPenalty;
        if (score >= 0.86) {
          pairs.push({ ri, ci, score, method: "coat" });
        }
      }
    }
  }

  // Global highest-similarity one-to-one assignment
  pairs.sort((a, b) => b.score - a.score);
  const usedRoster = new Set<number>();
  const usedCand = new Set<number>();
  const matched: AnimalMatch[] = [];

  for (const p of pairs) {
    if (usedRoster.has(p.ri) || usedCand.has(p.ci)) continue;
    usedRoster.add(p.ri);
    usedCand.add(p.ci);
    matched.push({
      animal: roster[p.ri]!,
      detectionIndex: candidates[p.ci]!.detectionIndex,
      similarity: p.score,
      method: p.method,
    });
  }

  const missing = roster.filter((_, ri) => !usedRoster.has(ri));
  const unregisteredIndices = candidates
    .filter((_, ci) => !usedCand.has(ci))
    .map((c) => c.detectionIndex);

  return { matched, missing, unregisteredIndices };
}

function canonicalGroupLabel(rawSpecies: string): string {
  const s = rawSpecies.toLowerCase();
  if (s.includes("бог") || s.includes("хонь") || s.includes("ямаа") || s === "sheep" || s === "goat") {
    return "Бог мал (Хонь, ямаа)";
  }
  if (s.includes("адуу") || s === "horse") return "Адуу";
  if (s.includes("үхэр") || s === "cattle" || s === "cow") return "Үхэр";
  if (s.includes("тэмээ") || s === "camel") return "Тэмээ";
  return rawSpecies;
}

/**
 * Compares the current scan's species totals against the herder's last saved PastureRecord
 * so even 100+ identical white sheep trigger an immediate count-drop warning if any are missing.
 */
export function computeCountDropAlert(
  currentAnimals: { species: string; count: number }[],
  previousRecord: PastureRecord | null | undefined,
): CountDropReport | null {
  if (!previousRecord || previousRecord.total <= 0) return null;

  const prevGroups = new Map<string, number>();
  for (const a of previousRecord.animals) {
    if (a.count <= 0) continue;
    const g = canonicalGroupLabel(a.species);
    prevGroups.set(g, (prevGroups.get(g) ?? 0) + a.count);
  }

  const currGroups = new Map<string, number>();
  let currentTotal = 0;
  for (const a of currentAnimals) {
    if (a.count <= 0) continue;
    currentTotal += a.count;
    const g = canonicalGroupLabel(a.species);
    currGroups.set(g, (currGroups.get(g) ?? 0) + a.count);
  }

  const drops: SpeciesDropItem[] = [];
  for (const [label, prevCount] of prevGroups.entries()) {
    const currCount = currGroups.get(label) ?? 0;
    if (currCount < prevCount) {
      drops.push({
        label,
        previous: prevCount,
        current: currCount,
        missing: prevCount - currCount,
      });
    }
  }

  const totalMissing = Math.max(0, previousRecord.total - currentTotal);
  if (drops.length === 0 && totalMissing === 0) return null;

  return {
    previousRecordAt: previousRecord.createdAt,
    previousTotal: previousRecord.total,
    currentTotal,
    totalMissing,
    drops,
  };
}

// ---- Cloud + Fallback Persistence --------------------------------------------

const LOCAL_ROSTER_PREFIX = "herdvision.roster.";
const STORAGE_ROSTER_FILENAME = "herd_roster.json";

function readLocalRoster(uid: string): RegisteredAnimal[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(LOCAL_ROSTER_PREFIX + uid);
    return raw ? (JSON.parse(raw) as RegisteredAnimal[]) : [];
  } catch {
    return [];
  }
}

function writeLocalRoster(uid: string, list: RegisteredAnimal[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(LOCAL_ROSTER_PREFIX + uid, JSON.stringify(list));
  } catch {
    /* ignore storage quota */
  }
}

async function syncFallbackRosterToStorage(uid: string, list: RegisteredAnimal[]): Promise<void> {
  writeLocalRoster(uid, list);
  try {
    const blob = new Blob([JSON.stringify(list)], { type: "application/json" });
    await supabase.storage
      .from("pasture_photos")
      .upload(`${uid}/${STORAGE_ROSTER_FILENAME}`, blob, {
        cacheControl: "0",
        upsert: true,
        contentType: "application/json",
      });
  } catch {
    /* local cache already updated */
  }
}

async function loadFallbackRosterFromStorage(uid: string): Promise<RegisteredAnimal[]> {
  try {
    const { data, error } = await supabase.storage
      .from("pasture_photos")
      .download(`${uid}/${STORAGE_ROSTER_FILENAME}`);
    if (!error && data) {
      const parsed = JSON.parse(await data.text()) as RegisteredAnimal[];
      if (Array.isArray(parsed)) {
        writeLocalRoster(uid, parsed);
        return parsed;
      }
    }
  } catch {
    /* fall back to localStorage */
  }
  return readLocalRoster(uid);
}

function isMissingTableError(err: unknown): boolean {
  const code = String((err as any)?.code ?? "");
  const msg = String((err as any)?.message ?? "");
  return code === "PGRST205" || code === "42P01" || /herd_animals|schema cache|does not exist/i.test(msg);
}

function rowToAnimal(row: any): RegisteredAnimal {
  return {
    id: String(row.id),
    name: String(row.name || ""),
    species: (row.species as Species) || "sheep",
    coatLabel: String(row.coat_label || ""),
    cropUrl: String(row.crop_url || ""),
    embedding: Array.isArray(row.embedding) ? (row.embedding as number[]) : null,
    coatSignature: Array.isArray(row.coat_signature) ? (row.coat_signature as number[]) : [],
    seenCount: Number(row.seen_count ?? 1),
    notes: String(row.notes || ""),
    lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).getTime() : Date.now(),
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
  };
}

export async function listRegisteredAnimals(uid: string): Promise<RegisteredAnimal[]> {
  const { data, error } = await supabase
    .from("herd_animals")
    .select("*")
    .eq("user_id", uid)
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    if (isMissingTableError(error)) {
      return loadFallbackRosterFromStorage(uid);
    }
    throw error;
  }

  const list = (data ?? []).map(rowToAnimal);
  writeLocalRoster(uid, list);
  return list;
}

export interface EnrollAnimalInput {
  name?: string;
  species: Species;
  coatLabel: string;
  cropDataUrl: string;
  embedding?: number[] | undefined;
  coatSignature: number[];
  notes?: string;
}

export async function enrollAnimals(
  uid: string,
  inputs: EnrollAnimalInput[],
  existingCountBySpecies: Partial<Record<Species, number>> = {},
): Promise<RegisteredAnimal[]> {
  if (inputs.length === 0) return [];
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const counters: Partial<Record<Species, number>> = { ...existingCountBySpecies };

  const prepared = inputs.map((inp) => {
    const nextNum = (counters[inp.species] ?? 0) + 1;
    counters[inp.species] = nextNum;
    const autoName =
      inp.name?.trim() ||
      `${inp.coatLabel ? inp.coatLabel + " " : ""}${SPECIES_LABEL[inp.species]} #${nextNum}`;
    return {
      user_id: uid,
      name: autoName,
      species: inp.species,
      coat_label: inp.coatLabel,
      crop_url: inp.cropDataUrl,
      embedding: inp.embedding ?? null,
      coat_signature: inp.coatSignature,
      seen_count: 1,
      notes: inp.notes?.trim() ?? "",
      last_seen_at: nowIso,
      created_at: nowIso,
      _ms: nowMs,
    };
  });

  const { data, error } = await supabase
    .from("herd_animals")
    .insert(
      prepared.map(({ _ms: _, ...row }) => row) as any,
    )
    .select("*");

  if (error) {
    if (isMissingTableError(error)) {
      const current = await loadFallbackRosterFromStorage(uid);
      const created: RegisteredAnimal[] = prepared.map((p, idx) => ({
        id:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `local-${nowMs}-${idx}`,
        name: p.name,
        species: p.species,
        coatLabel: p.coat_label,
        cropUrl: p.crop_url,
        embedding: p.embedding,
        coatSignature: p.coat_signature,
        seenCount: 1,
        notes: p.notes,
        lastSeenAt: nowMs,
        createdAt: nowMs,
      }));
      const merged = [...created, ...current];
      await syncFallbackRosterToStorage(uid, merged);
      return created;
    }
    throw error;
  }

  return (data ?? []).map(rowToAnimal);
}

/** Update `last_seen_at`, increment `seen_count`, and upgrade embedding if a Colab scan provided one. */
export async function markAnimalsSeen(
  uid: string,
  matches: { animal: RegisteredAnimal; newEmbedding?: number[] | undefined }[],
): Promise<void> {
  if (matches.length === 0) return;
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const first = matches[0]!;
  const probe = await supabase
    .from("herd_animals")
    .update({
      last_seen_at: nowIso,
      seen_count: first.animal.seenCount + 1,
      ...(first.newEmbedding ? { embedding: first.newEmbedding } : {}),
    } as any)
    .eq("id", first.animal.id)
    .eq("user_id", uid);

  if (probe.error && isMissingTableError(probe.error)) {
    const current = await loadFallbackRosterFromStorage(uid);
    const byId = new Map(matches.map((m) => [m.animal.id, m]));
    const updated = current.map((a) => {
      const hit = byId.get(a.id);
      if (!hit) return a;
      return {
        ...a,
        seenCount: a.seenCount + 1,
        lastSeenAt: nowMs,
        embedding: hit.newEmbedding ?? a.embedding,
      };
    });
    await syncFallbackRosterToStorage(uid, updated);
    return;
  }

  for (let i = 1; i < matches.length; i++) {
    const m = matches[i]!;
    await supabase
      .from("herd_animals")
      .update({
        last_seen_at: nowIso,
        seen_count: m.animal.seenCount + 1,
        ...(m.newEmbedding ? { embedding: m.newEmbedding } : {}),
      } as any)
      .eq("id", m.animal.id)
      .eq("user_id", uid);
  }
}

export async function renameRegisteredAnimal(
  uid: string,
  animalId: string,
  name: string,
  notes?: string,
): Promise<void> {
  const cleanName = name.trim();
  if (!cleanName) return;
  const { error } = await supabase
    .from("herd_animals")
    .update({ name: cleanName, ...(notes !== undefined ? { notes: notes.trim() } : {}) })
    .eq("id", animalId)
    .eq("user_id", uid);

  if (error) {
    if (isMissingTableError(error)) {
      const current = await loadFallbackRosterFromStorage(uid);
      const updated = current.map((a) =>
        a.id === animalId
          ? { ...a, name: cleanName, ...(notes !== undefined ? { notes: notes.trim() } : {}) }
          : a,
      );
      await syncFallbackRosterToStorage(uid, updated);
      return;
    }
    throw error;
  }
}

export async function deleteRegisteredAnimal(uid: string, animalId: string): Promise<void> {
  const { error } = await supabase
    .from("herd_animals")
    .delete()
    .eq("id", animalId)
    .eq("user_id", uid);

  if (error) {
    if (isMissingTableError(error)) {
      const current = await loadFallbackRosterFromStorage(uid);
      await syncFallbackRosterToStorage(
        uid,
        current.filter((a) => a.id !== animalId),
      );
      return;
    }
    throw error;
  }
}
