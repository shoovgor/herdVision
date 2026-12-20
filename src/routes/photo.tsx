import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  CheckCircle2,
  CircleDot,
  Download,
  Eye,
  EyeOff,
  ImagePlus,
  Layers,
  LoaderCircle,
  LogIn,
  Minus,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  Settings2,
  SlidersHorizontal,
  TriangleAlert,
  Upload,
  Wifi,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HerdReIdPanel } from "@/components/HerdReIdPanel";
import { useHerder } from "@/hooks/useHerder";
import { formatSupabaseError, saveRecord } from "@/lib/records";
import { LIMITS, sanitizeNotes, validateServiceUrl } from "@/lib/validation";
import { PHOTO, normalizeResult, validatePhoto, type PastureResult } from "@/lib/pasture/schema";
import { HttpInferenceClient, normalizeServiceUrl } from "@/lib/vision/client";
import { detectPastureAnimalsInBrowser } from "@/lib/vision/browserDetector";
import { detectPhotoWithYoloInBrowser } from "@/lib/vision/yoloBrowser";
import { computeRepelledDotAnchors, dedupDetections } from "@/lib/vision/postprocess";
import { SPECIES_LABEL, SPECIES_LIST, STORAGE_KEYS, VISION } from "@/lib/vision/constants";
import type { Detection, Species } from "@/lib/vision/types";

const SPECIES_STYLE: Record<Species, { border: string; hoverBg: string; badge: string; hex: string }> = {
  sheep: { border: "border-emerald-400", hoverBg: "hover:bg-emerald-400/15", badge: "bg-emerald-600/90", hex: "#10b981" },
  horse: { border: "border-amber-400", hoverBg: "hover:bg-amber-400/15", badge: "bg-amber-600/90", hex: "#f59e0b" },
  cattle: { border: "border-sky-400", hoverBg: "hover:bg-sky-400/15", badge: "bg-sky-600/90", hex: "#0ea5e9" },
  goat: { border: "border-violet-400", hoverBg: "hover:bg-violet-400/15", badge: "bg-violet-600/90", hex: "#8b5cf6" },
  camel: { border: "border-orange-400", hoverBg: "hover:bg-orange-400/15", badge: "bg-orange-600/90", hex: "#f97316" },
};

const BOG_MAL_LABEL = "Бог мал (Хонь, ямаа)";
const BOG_SPECIES_NAMES = new Set([BOG_MAL_LABEL, "Хонь", "Ямаа"]);
const BOD_SPECIES_NAMES = new Set(["Адуу", "Үхэр", "Тэмээ"]);

function displaySpeciesLabel(sp: Species, mergeBog: boolean): string {
  if (mergeBog && (sp === "sheep" || sp === "goat")) return BOG_MAL_LABEL;
  return SPECIES_LABEL[sp] || sp;
}

function displaySpeciesStyle(sp: Species, mergeBog: boolean) {
  if (mergeBog && (sp === "sheep" || sp === "goat")) return SPECIES_STYLE.sheep;
  return SPECIES_STYLE[sp] ?? SPECIES_STYLE.sheep;
}

type BoxMode = "dots" | "compact" | "labels" | "hidden";

const SPECIES_OPTIONS_MERGED = [
  { key: BOG_MAL_LABEL, label: "Бог мал (Хонь, ямаа)" },
  { key: "Адуу", label: "Адуу" },
  { key: "Үхэр", label: "Үхэр" },
  { key: "Тэмээ", label: "Тэмээ" },
  { key: "Тодорхойгүй мал", label: "Тодорхойгүй мал" },
] as const;

const SPECIES_OPTIONS_SPLIT = [
  { key: "Адуу", label: "Адуу" },
  { key: "Үхэр", label: "Үхэр" },
  { key: "Хонь", label: "Хонь" },
  { key: "Ямаа", label: "Ямаа" },
  { key: "Тэмээ", label: "Тэмээ" },
  { key: "Тодорхойгүй мал", label: "Тодорхойгүй мал" },
] as const;

type SpeciesCount = { species: string; count: number; confidence: "high" | "medium" | "low" };

export const Route = createFileRoute("/photo")({
  head: () => ({
    meta: [
      { title: "Гэрэл зургаар тоолох — HerdVision" },
      { name: "description", content: "Бэлчээрийн гэрэл зургаас мал сүргийн төрөл, тоо толгойг нарийвчлан тоолж бүртгэх." },
      { property: "og:title", content: "Гэрэл зургаар тоолох — HerdVision" },
      { property: "og:description", content: "Бэлчээрийн гэрэл зургаас мал сүргийн тоо толгойг тоолж бүртгэх." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: PhotoCounting,
});

function PhotoCounting() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [entries, setEntries] = useState<SpeciesCount[]>([]);
  const [detections, setDetections] = useState<Detection[]>([]);
  const [minConf, setMinConf] = useState(0.35);
  const [boxMode, setBoxMode] = useState<BoxMode>("compact");
  const [mergeBogMal, setMergeBogMal] = useState(true);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [addPinMode, setAddPinMode] = useState(false);
  const [pinSpecies, setPinSpecies] = useState<Species>("sheep");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [serviceUrl, setServiceUrl] = useState("");
  const [showConfig, setShowConfig] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const photoImgRef = useRef<HTMLImageElement>(null);
  const [photoLoaded, setPhotoLoaded] = useState(0);
  const [photoRenderSize, setPhotoRenderSize] = useState({ w: 720, h: 480 });

  useEffect(() => {
    const el = photoImgRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setPhotoRenderSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [preview, photoLoaded, zoomed]);
  const { user } = useHerder();
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setSavedId(null);
    setSaveError(null);
  }, [entries]);

  useEffect(() => {
    setServiceUrl(localStorage.getItem(STORAGE_KEYS.inferenceUrl) ?? "");
  }, []);

  useEffect(() => {
    if (!file) {
      setPreview("");
      setDetections([]);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function select(next?: File) {
    if (!next) return;
    const invalid = validatePhoto(next);
    setError(invalid);
    if (!invalid) {
      setFile(next);
      setEntries([]);
      setDetections([]);
      setZoomed(false);
      setAddPinMode(false);
      setNotes("");
    }
  }

  function syncEntriesFromDetections(active: Detection[], updateNote = false, mergeBog = mergeBogMal) {
    // Keep the auto-generated note in sync with the live count (slider, pins, removals),
    // but never overwrite a note the herder typed by hand.
    const autoNote = `Автоматаар ${active.length} мал илрүүлж тоолов.`;
    if (updateNote) {
      setNotes(autoNote);
    } else {
      setNotes((prev) => (/^Автоматаар \d+ мал илрүүлж тоолов\.$/.test(prev.trim()) ? autoNote : prev));
    }

    if (active.length === 0) {
      setEntries([]);
      return;
    }

    const grouped: Record<string, { count: number; confs: number[] }> = {};
    for (const d of active) {
      const name = displaySpeciesLabel(d.species, mergeBog);
      if (!grouped[name]) grouped[name] = { count: 0, confs: [] };
      grouped[name].count += 1;
      grouped[name].confs.push(d.confidence);
    }

    const newEntries: SpeciesCount[] = Object.entries(grouped).map(([species, data]) => {
      const avg = data.confs.reduce((a, b) => a + b, 0) / data.confs.length;
      const confidence: "high" | "medium" | "low" = avg >= 0.6 ? "high" : avg >= 0.4 ? "medium" : "low";
      return { species, count: data.count, confidence };
    });

    setEntries(newEntries);
  }

  function toggleMergeBogMal() {
    const next = !mergeBogMal;
    setMergeBogMal(next);
    if (detections.length > 0) {
      syncEntriesFromDetections(detections.filter((d) => d.confidence >= minConf), false, next);
    }
  }

  function applyDetections(dets: Detection[]) {
    const cleaned = dedupDetections(dets);
    setDetections(cleaned);
    setHoveredIdx(null);
    if (cleaned.length === 0) {
      setEntries([]);
      setError("Зурагт мал, амьтан илэрсэнгүй. Зургийг шалгах эсвэл гараар тоог бүртгэнэ үү.");
      return;
    }

    // Adaptive confidence threshold:
    // - Distant hillside / aerial micro-herds (median box < 0.38% area) score 15-30% -> auto 15% + dots
    // - Dense flocks (40+ animals) -> auto 22% + dots
    // - Close-up herds -> crisp 32%
    const sortedAreas = cleaned
      .map((d) => Math.abs(d.bbox[2] - d.bbox[0]) * Math.abs(d.bbox[3] - d.bbox[1]))
      .sort((a, b) => a - b);
    const medianArea = sortedAreas[Math.floor(sortedAreas.length / 2)] ?? 1;
    const isAerialMicroHerd = medianArea < 0.0038;
    const isLargeFlock = cleaned.filter((d) => d.confidence >= 0.22).length >= 40;
    const autoThreshold = isAerialMicroHerd ? 0.15 : isLargeFlock ? 0.22 : 0.32;
    setMinConf(autoThreshold);

    const active = cleaned.filter((d) => d.confidence >= autoThreshold);
    if (active.length >= 18 || isAerialMicroHerd) {
      setBoxMode("dots");
    } else if (boxMode === "hidden") {
      setBoxMode("compact");
    }
    if (active[0]) {
      setPinSpecies(active[0].species);
    }
    syncEntriesFromDetections(active, true);
  }

  function changeMinConf(next: number) {
    setMinConf(next);
    if (detections.length > 0) {
      syncEntriesFromDetections(detections.filter((d) => d.confidence >= next));
    }
  }

  /** Run simulated detection on photo for quick testing or offline fallback */
  function simulateDetections(): Detection[] {
    const speciesList: Species[] = ["horse", "cattle", "sheep", "goat"];
    const count = 3 + Math.floor(Math.random() * 5); // 3 to 7 animals
    const dets: Detection[] = [];

    for (let i = 0; i < count; i++) {
      const species = speciesList[Math.floor(Math.random() * speciesList.length)] ?? "sheep";
      const w = 0.12 + Math.random() * 0.16;
      const h = 0.12 + Math.random() * 0.16;
      const x = 0.08 + Math.random() * (0.84 - w);
      const y = 0.15 + Math.random() * (0.75 - h);
      const conf = 0.72 + Math.random() * 0.26;

      dets.push({
        bbox: [x, y, x + w, y + h],
        species,
        confidence: Math.round(conf * 100) / 100,
        trackId: i + 1,
      });
    }
    return dets;
  }

  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthStatus, setHealthStatus] = useState<string | null>(null);

  async function testConnection() {
    if (!serviceUrl.trim()) return;
    setCheckingHealth(true);
    setHealthStatus(null);
    try {
      const client = new HttpInferenceClient(serviceUrl.trim());
      const res = await client.checkHealth();
      if (res.ok) {
        setHealthStatus("ok");
      } else {
        setHealthStatus(`error: ${res.message}`);
      }
    } catch (e) {
      setHealthStatus(`error: ${e instanceof Error ? e.message : "Холбогдсонгүй"}`);
    } finally {
      setCheckingHealth(false);
    }
  }

  /** Normalize any browser-decoded photo (CMYK/AVIF-renamed JPEG/huge DSLR) into a crisp <=2048px RGB JPEG. */
  async function prepareUploadBlob(srcFile: File): Promise<Blob> {
    if (typeof window === "undefined") return srcFile;
    return new Promise((resolve) => {
      const url = URL.createObjectURL(srcFile);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const maxSide = 2200;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(srcFile);
          return;
        }
        if (Math.max(w, h) > maxSide) {
          const scale = maxSide / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(srcFile);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((blob) => resolve(blob ?? srcFile), "image/jpeg", 0.88);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(srcFile);
      };
      img.src = url;
    });
  }

  async function analyzePhoto(useYolo = false) {
    if (!file || analyzing) return;
    setAnalyzing(true);
    setError(null);

    try {
      const cleanUrl = serviceUrl.trim();
      let dets: Detection[] = [];

      if (useYolo) {
        if (!cleanUrl) {
          setShowConfig(true);
          throw new Error("YOLO үйлчилгээний хаяг оруулаагүй байна. Доорх тохиргооны хэсэгт оруулна уу.");
        }
        const urlValidationErr = validateServiceUrl(cleanUrl);
        if (urlValidationErr) {
          setShowConfig(true);
          throw new Error(urlValidationErr);
        }
        localStorage.setItem(STORAGE_KEYS.inferenceUrl, cleanUrl);
        const client = new HttpInferenceClient(cleanUrl);
        const uploadBlob = await prepareUploadBlob(file);
        const frame = await client.detect("primary", uploadBlob, Date.now(), {
          mode: "photo",
          timeoutMs: VISION.PHOTO_TIMEOUT_MS,
        });
        dets = frame.detections;
      } else {
        // In-browser YOLO11n neural detection (2x2 tiled + dog/person veto), with classic CV fallback
        try {
          dets = await detectPhotoWithYoloInBrowser(file);
        } catch {
          dets = await detectPastureAnimalsInBrowser(file);
        }
      }

      applyDetections(dets);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "Алдаа гарлаа";
      const isTimeout = /timed?\s*out|aborted|TimeoutError/i.test(rawMsg);
      if (isTimeout) {
        setError(
          "Colab серверийн хүлээх хугацаа хэтэрлээ (сервер загвар ачаалж байгаа эсвэл шинэчлэгдсэн service.py суугаагүй байж болзошгүй). Colab дээр шинэ service.py ажиллуулах эсвэл «Төхөөрөмж дээр тоолох» товчийг дарна уу.",
        );
      } else if (/failed to fetch|load failed|networkerror/i.test(rawMsg)) {
        setError(
          "Colab сервертэй холбогдож чадсангүй. ngrok хаягаа «Үйлчилгээ тохируулах» хэсэгт шалгах эсвэл «Төхөөрөмж дээр тоолох» товчийг ашиглана уу.",
        );
      } else {
        setError(`Тоолоход алдаа гарлаа: ${rawMsg}`);
      }
    } finally {
      setAnalyzing(false);
    }
  }

  function addManualPin(e: React.MouseEvent<HTMLDivElement>) {
    if (!addPinMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const cx = (e.clientX - rect.left) / rect.width;
    const cy = (e.clientY - rect.top) / rect.height;
    const halfW = 0.045;
    const h = 0.13;
    const next: Detection = {
      bbox: [
        Math.max(0, cx - halfW),
        Math.max(0, cy - h * 0.35),
        Math.min(1, cx + halfW),
        Math.min(1, cy + h * 0.65),
      ],
      species: pinSpecies,
      confidence: 1,
      trackId: Date.now(),
    };
    const updated = [...detections, next];
    setDetections(updated);
    syncEntriesFromDetections(updated.filter((d) => d.confidence >= minConf));
  }

  function removeDetection(target: Detection) {
    const updated = detections.filter((d) => d !== target);
    setDetections(updated);
    setHoveredIdx(null);
    syncEntriesFromDetections(updated.filter((d) => d.confidence >= minConf));
  }

  function addSpecies(species: string) {
    if (entries.some((e) => e.species === species)) return;
    setEntries((prev) => [...prev, { species, count: 1, confidence: "medium" }]);
  }

  function updateCount(species: string, delta: number) {
    setEntries((prev) =>
      prev.map((e) =>
        e.species === species
          ? { ...e, count: Math.min(LIMITS.MAX_ANIMAL_COUNT, Math.max(0, e.count + delta)) }
          : e,
      ),
    );
  }

  function setCount(species: string, value: number) {
    const safe = Number.isFinite(value)
      ? Math.min(LIMITS.MAX_ANIMAL_COUNT, Math.max(0, Math.round(value)))
      : 0;
    setEntries((prev) => prev.map((e) => (e.species === species ? { ...e, count: safe } : e)));
  }

  function setConfidence(species: string, confidence: "high" | "medium" | "low") {
    setEntries((prev) => prev.map((e) => (e.species === species ? { ...e, confidence } : e)));
  }

  function removeSpecies(species: string) {
    setEntries((prev) => prev.filter((e) => e.species !== species));
  }

  function buildResult(): PastureResult | null {
    const animals = entries.filter((e) => e.count > 0);
    if (animals.length === 0) return null;
    try {
      return normalizeResult({ animals, notes });
    } catch {
      return null;
    }
  }

  async function save() {
    const result = buildResult();
    if (!user || !file || !result || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const id = await saveRecord(user.id, result, file);
      setSavedId(id);
    } catch (e) {
      setSaveError(formatSupabaseError(e));
    } finally {
      setSaving(false);
    }
  }

  async function downloadAnnotatedPhoto() {
    if (!preview || visibleDetections.length === 0) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("load-failed"));
      img.src = preview;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const barH = Math.max(44, Math.round(h * 0.06));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h + barH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.drawImage(img, 0, 0, w, h);
    const useDots = boxMode === "dots";
    const dense = visibleDetections.length >= 40;
    const ultraDense = visibleDetections.length >= 90;
    const scale = Math.max(1, w / 1200);
    const exportAnchors = useDots ? computeRepelledDotAnchors(visibleDetections) : [];

    visibleDetections.forEach((d, idx) => {
      const [bx1, by1, bx2, by2] = d.bbox;
      const x = Math.min(bx1, bx2) * w;
      const y = Math.min(by1, by2) * h;
      const bw = Math.abs(bx2 - bx1) * w;
      const bh = Math.abs(by2 - by1) * h;
      const color = displaySpeciesStyle(d.species, mergeBogMal).hex;

      if (useDots) {
        const anchor = exportAnchors[idx];
        const cx = anchor ? anchor[0] * w : x + bw * 0.5;
        const cy = anchor ? anchor[1] * h : y + bh * 0.35;
        const r = (ultraDense ? 6.8 : dense ? 8 : 11) * scale;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.5 * scale;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.font = `bold ${Math.round((ultraDense ? 7.5 : dense ? 9 : 11) * scale)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(idx + 1), cx, cy + 0.5 * scale);
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * scale;
        ctx.strokeRect(x, y, bw, bh);

        const txt =
          boxMode === "labels"
            ? `#${idx + 1} ${displaySpeciesLabel(d.species, mergeBogMal)} ${Math.round(d.confidence * 100)}%`
            : `#${idx + 1}`;
        ctx.font = `bold ${Math.round(11 * scale)}px sans-serif`;
        const pad = 4 * scale;
        const tw = ctx.measureText(txt).width + pad * 2;
        const th = 16 * scale;
        ctx.fillStyle = color;
        ctx.fillRect(x, y, tw, th);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(txt, x + pad, y + th * 0.5);
      }
    });

    // Draw summary footer strip
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, h, w, barH);
    const summaryParts = entries.filter((e) => e.count > 0).map((e) => `${e.species}: ${e.count}`);
    const footerText = `HerdVision · Нийт: ${total}${summaryParts.length ? "  |  " + summaryParts.join(" · ") : ""}`;
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${Math.round(Math.max(14, barH * 0.38))}px sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(footerText, Math.round(18 * scale), h + barH * 0.5);

    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    const baseName = (file?.name ?? "pasture").replace(/\.[^.]+$/, "");
    a.download = `${baseName}-counted-${total}.png`;
    a.click();
  }

  const visibleDetections = useMemo(
    () => detections.filter((d) => d.confidence >= minConf),
    [detections, minConf],
  );
  const responsiveDotMetrics = useMemo(() => {
    const count = visibleDetections.length;
    const renderW = Math.max(260, photoRenderSize.w);
    const renderH = Math.max(180, photoRenderSize.h);
    const sideSamples = visibleDetections
      .map((d) =>
        Math.min(
          Math.abs(d.bbox[2] - d.bbox[0]) * renderW,
          Math.abs(d.bbox[3] - d.bbox[1]) * renderH,
        ),
      )
      .sort((a, b) => a - b);
    const medianAnimalPx =
      sideSamples.length > 0 ? (sideSamples[Math.floor(sideSamples.length / 2)] ?? 32) : 32;
    const densityCapPx =
      count >= 90 ? renderW / 54 : count >= 40 ? renderW / 42 : renderW / 28;
    const diameterPx = Math.round(
      Math.max(9, Math.min(22, Math.min(densityCapPx, Math.max(10, medianAnimalPx * 0.56)))),
    );
    const fontPx = Math.max(6.5, Math.min(11, Math.round(diameterPx * 0.52 * 2) / 2));
    const minDistNorm = (diameterPx + 2.5) / renderW;
    return { diameterPx, fontPx, minDistNorm, uiScale: Math.max(0.75, Math.min(1.25, renderW / 720)) };
  }, [visibleDetections, photoRenderSize.w, photoRenderSize.h]);

  const dotAnchors = useMemo(
    () =>
      boxMode === "dots"
        ? computeRepelledDotAnchors(visibleDetections, responsiveDotMetrics.minDistNorm)
        : [],
    [boxMode, visibleDetections, responsiveDotMetrics.minDistNorm],
  );
  const reidCurrentAnimals = useMemo(
    () => entries.map((e) => ({ species: e.species, count: e.count })),
    [entries],
  );
  const result = buildResult();
  const total = result?.animals.reduce((n, a) => n + a.count, 0) ?? 0;
  const bogTotal = entries.filter((e) => BOG_SPECIES_NAMES.has(e.species)).reduce((n, e) => n + e.count, 0);
  const bodTotal = entries.filter((e) => BOD_SPECIES_NAMES.has(e.species)).reduce((n, e) => n + e.count, 0);
  const activeSpeciesOptions = mergeBogMal ? SPECIES_OPTIONS_MERGED : SPECIES_OPTIONS_SPLIT;
  const availableSpecies = activeSpeciesOptions.filter((s) => !entries.some((e) => e.species === s.key));

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 md:px-8 md:py-10">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-accent">HerdVision</p>
          <h1 className="mt-1 text-3xl font-semibold md:text-4xl">Зургаар тоолох</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" asChild data-tour="photo-switch-live">
            <Link to="/" search={{ view: "stream" }}>
              <Camera className="h-4 w-4" /> Камер, бичлэгээр тоолох
            </Link>
          </Button>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <section className="min-w-0 space-y-4">
          <input
            ref={inputRef}
            type="file"
            accept={PHOTO.ACCEPT}
            className="sr-only"
            aria-label="Бэлчээрийн зураг"
            onChange={(e) => {
              select(e.target.files?.[0]);
              e.target.value = "";
            }}
          />

          <div
            data-tour="photo-dropzone"
            className={`relative flex min-h-80 items-center justify-center overflow-hidden rounded-lg border-2 border-dashed ${
              dragging ? "border-primary bg-primary/5" : "border-border bg-muted"
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              select(e.dataTransfer.files[0]);
            }}
          >
            {preview ? (
              <div
                className={
                  zoomed
                    ? "max-h-[600px] w-full overflow-auto p-1"
                    : "flex w-full items-center justify-center"
                }
              >
                <div
                  onClick={addManualPin}
                  className={`relative inline-block leading-none ${
                    zoomed ? "w-[180%] max-w-none" : "max-w-full"
                  } ${addPinMode ? "cursor-crosshair" : ""}`}
                >
                  <img
                    ref={photoImgRef}
                    src={preview}
                    alt="Сонгосон бэлчээрийн зураг"
                    className={`block select-none ${
                      zoomed ? "w-full h-auto" : "max-h-[560px] max-w-full h-auto w-auto"
                    }`}
                    onLoad={(ev) => {
                      const el = ev.currentTarget;
                      if (
                        el.naturalWidth < LIMITS.MIN_IMAGE_DIMENSION ||
                        el.naturalHeight < LIMITS.MIN_IMAGE_DIMENSION
                      ) {
                        setFile(null);
                        setError("Зургийн нягтрал хэт бага байна (хамгийн багадаа 80×80 пиксел байх шаардлагатай).");
                        return;
                      }
                      setPhotoLoaded((n) => n + 1);
                    }}
                    onError={() => {
                      setFile(null);
                      setError("Зургийг нээж чадсангүй. Өөр зураг сонгоно уу.");
                    }}
                  />

                  {/* Pixel-exact detections overlay */}
                  {boxMode !== "hidden" && visibleDetections.length > 0 && (
                    <div className={`absolute inset-0 ${addPinMode ? "pointer-events-none" : ""}`}>
                      {visibleDetections.map((d, i) => {
                        const [x1, y1, x2, y2] = d.bbox;
                        const left = `${Math.min(x1, x2) * 100}%`;
                        const top = `${Math.min(y1, y2) * 100}%`;
                        const width = `${Math.abs(x2 - x1) * 100}%`;
                        const height = `${Math.abs(y2 - y1) * 100}%`;
                        const label = displaySpeciesLabel(d.species, mergeBogMal);
                        const style = displaySpeciesStyle(d.species, mergeBogMal);
                        const isLowConf = d.confidence < 0.4;
                        const isHovered = hoveredIdx === i;
                        const dimmed = hoveredIdx !== null && !isHovered;

                        if (boxMode === "dots") {
                          const minBx = Math.min(x1, x2);
                          const minBy = Math.min(y1, y2);
                          const absBw = Math.max(1e-5, Math.abs(x2 - x1));
                          const absBh = Math.max(1e-5, Math.abs(y2 - y1));
                          const anchor = dotAnchors[i];
                          const relDotLeft = anchor ? `${((anchor[0] - minBx) / absBw) * 100}%` : "50%";
                          const relDotTop = anchor ? `${((anchor[1] - minBy) / absBh) * 100}%` : "35%";

                          return (
                            <div
                              key={`${d.trackId ?? i}-${x1}-${y1}`}
                              style={{ left, top, width, height }}
                              className={`pointer-events-none absolute rounded-[3px] transition-all ${
                                isHovered
                                  ? `z-20 border-[1.5px] ${style.border} ${style.hoverBg} ring-2 ring-white/80`
                                  : "z-10 border border-transparent"
                              } ${dimmed ? "opacity-45" : "opacity-100"}`}
                            >
                              <div
                                onMouseEnter={() => setHoveredIdx(i)}
                                onMouseLeave={() => setHoveredIdx(null)}
                                style={
                                  isHovered
                                    ? { left: relDotLeft, top: relDotTop }
                                    : {
                                        left: relDotLeft,
                                        top: relDotTop,
                                        height: `${responsiveDotMetrics.diameterPx}px`,
                                        minWidth: `${responsiveDotMetrics.diameterPx}px`,
                                        fontSize: `${responsiveDotMetrics.fontPx}px`,
                                      }
                                }
                                className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center shadow-md transition-transform ${
                                  isHovered
                                    ? `gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold text-white ${style.badge} ring-2 ring-white scale-110`
                                    : `rounded-full px-0.5 leading-none font-bold text-white ${style.badge} ${
                                        isLowConf ? "ring-1 ring-dashed ring-white/75 opacity-85" : "ring-1 ring-white/90"
                                      }`
                                }`}
                              >
                                {isHovered ? (
                                  <>
                                    <span className="opacity-85">#{i + 1}</span>
                                    <span>{label}</span>
                                    <span>{Math.round(d.confidence * 100)}%</span>
                                    <button
                                      type="button"
                                      title="Энэ хүрээг хасах"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        removeDetection(d);
                                      }}
                                      className="ml-0.5 rounded-full px-1 text-xs leading-none text-white/90 hover:bg-black/30 hover:text-white"
                                    >
                                      ×
                                    </button>
                                  </>
                                ) : (
                                  <span>{i + 1}</span>
                                )}
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div
                            key={`${d.trackId ?? i}-${x1}-${y1}`}
                            style={{ left, top, width, height }}
                            onMouseEnter={() => setHoveredIdx(i)}
                            onMouseLeave={() => setHoveredIdx(null)}
                            className={`group absolute rounded-[3px] border-[1.5px] transition-all ${style.border} ${style.hoverBg} ${
                              isLowConf ? "border-dashed" : "border-solid"
                            } ${isHovered ? "z-20 ring-2 ring-white/80" : "z-10"} ${dimmed ? "opacity-45" : "opacity-100"}`}
                          >
                            <span
                              style={{
                                fontSize: `${Math.round((visibleDetections.length >= 24 ? 8.5 : 10) * responsiveDotMetrics.uiScale * 2) / 2}px`,
                              }}
                              className={`absolute left-0.5 top-0.5 flex items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 font-semibold leading-none text-white shadow-sm backdrop-blur-[2px] ${style.badge}`}
                            >
                              {boxMode === "labels" || isHovered ? (
                                <>
                                  <span className="opacity-80">#{i + 1}</span>
                                  <span>{label}</span>
                                  <span>{Math.round(d.confidence * 100)}%</span>
                                  <button
                                    type="button"
                                    title="Энэ хүрээг хасах"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      removeDetection(d);
                                    }}
                                    className="ml-0.5 rounded px-1 text-xs leading-none text-white/90 hover:bg-black/30 hover:text-white"
                                  >
                                    ×
                                  </button>
                                </>
                              ) : (
                                <span>#{i + 1}</span>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-4 px-6 py-16 text-center">
                <ImagePlus className="h-12 w-12 text-muted-foreground" />
                <Button onClick={() => inputRef.current?.click()}>
                  <Upload /> Бэлчээрийн зураг сонгох
                </Button>
                <p className="text-sm text-muted-foreground">JPG · PNG · WebP / 10 МБ хүртэл</p>
              </div>
            )}

            {file && (
              <div className="absolute right-3 top-3 z-30 flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="icon"
                  title={zoomed ? "Хэвийн хэмжээнд буцаах" : "Зургийг 2× томруулах"}
                  aria-label={zoomed ? "Жижигрүүлэх" : "Томруулах"}
                  onClick={() => setZoomed((z) => !z)}
                >
                  {zoomed ? <ZoomOut /> : <ZoomIn />}
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  title="Зураг арилгах"
                  aria-label="Зураг арилгах"
                  onClick={() => {
                    setFile(null);
                    setEntries([]);
                    setDetections([]);
                    setZoomed(false);
                    setAddPinMode(false);
                    setNotes("");
                    setError(null);
                  }}
                >
                  <X />
                </Button>
              </div>
            )}
          </div>

          {/* Box display & confidence controls */}
          {detections.length > 0 && (
            <div data-tour="photo-markers" className="space-y-2 rounded-lg border bg-card/80 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                  <label htmlFor="conf-slider" className="font-medium text-foreground whitespace-nowrap">
                    Итгэлийн түвшин: {Math.round(minConf * 100)}%+
                  </label>
                  <input
                    id="conf-slider"
                    type="range"
                    min={10}
                    max={75}
                    step={5}
                    value={Math.round(minConf * 100)}
                    onChange={(e) => changeMinConf(Number(e.target.value) / 100)}
                    className="h-1.5 w-24 accent-primary cursor-pointer"
                  />
                  <span className="text-muted-foreground tabular-nums">
                    ({visibleDetections.length}/{detections.length})
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleMergeBogMal}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      mergeBogMal
                        ? "bg-emerald-600/15 text-emerald-700 ring-1 ring-emerald-600/30 dark:text-emerald-300"
                        : "border text-muted-foreground hover:bg-secondary"
                    }`}
                    title="Хонь, ямааг «Бог мал» болгон нэгтгэх эсвэл тусад нь ялгах"
                  >
                    <Layers className="h-3 w-3" /> {mergeBogMal ? "Бог мал: Нэгтгэсэн" : "Хонь / Ямаа тусдаа"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!addPinMode && detections[0]) {
                        setPinSpecies(detections[0].species);
                      }
                      setAddPinMode(!addPinMode);
                    }}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      addPinMode
                        ? "bg-emerald-600 text-white"
                        : "border text-foreground hover:bg-secondary"
                    }`}
                    title="Дутуу танигдсан мал дээр зураг дээр дарж нэмэх"
                  >
                    <Plus className="h-3 w-3" /> {addPinMode ? "Дуусгах" : "Мал нэмэх"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadAnnotatedPhoto()}
                    className="flex items-center gap-1 rounded-md border px-2 py-1 font-medium text-foreground transition-colors hover:bg-secondary"
                    title="Тоолсон тэмдэглэгээтэй зургийг PNG файлаар татах"
                  >
                    <Download className="h-3 w-3" /> Зураг татах
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoomed((z) => !z)}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      zoomed
                        ? "bg-secondary text-foreground ring-1 ring-primary/40"
                        : "text-muted-foreground hover:bg-secondary"
                    }`}
                    title="Зургийг 2× томруулах"
                  >
                    {zoomed ? <ZoomOut className="h-3 w-3" /> : <ZoomIn className="h-3 w-3" />} 2×
                  </button>
                  <button
                    type="button"
                    onClick={() => setBoxMode("dots")}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      boxMode === "dots"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-secondary"
                    }`}
                  >
                    <CircleDot className="h-3 w-3" /> Цэг
                  </button>
                  <button
                    type="button"
                    onClick={() => setBoxMode("compact")}
                    className={`rounded-md px-2 py-1 font-medium transition-colors ${
                      boxMode === "compact"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-secondary"
                    }`}
                  >
                    Хүрээ
                  </button>
                  <button
                    type="button"
                    onClick={() => setBoxMode("labels")}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      boxMode === "labels"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-secondary"
                    }`}
                  >
                    <Eye className="h-3 w-3" /> Шошго
                  </button>
                  <button
                    type="button"
                    onClick={() => setBoxMode("hidden")}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      boxMode === "hidden"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-secondary"
                    }`}
                  >
                    <EyeOff className="h-3 w-3" /> Нуух
                  </button>
                </div>
              </div>

              {addPinMode && (
                <div className="flex flex-wrap items-center gap-1.5 border-t pt-2">
                  <span className="text-muted-foreground">Нэмэх төрөл сонгоод зураг дээр дарна уу:</span>
                  {SPECIES_LIST.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => setPinSpecies(sp)}
                      className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                        pinSpecies === sp
                          ? `${SPECIES_STYLE[sp].badge} text-white`
                          : "bg-secondary text-muted-foreground hover:bg-secondary/80"
                      }`}
                    >
                      {SPECIES_LABEL[sp]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {file && (
            <div data-tour="photo-actions" className="flex flex-wrap items-center gap-3">
              {serviceUrl.trim() ? (
                <>
                  <Button
                    size="lg"
                    disabled={analyzing}
                    onClick={() => analyzePhoto(true)}
                    title="YOLO11x + EmbeddingGemma 2 сервер ашиглан тоолох"
                    className="gap-2"
                  >
                    {analyzing ? (
                      <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" />
                    ) : (
                      <Wifi className="h-4 w-4" />
                    )}
                    {detections.length > 0 ? "Сервероор дахин тоолох" : "Сервер ашиглан тоолох"}
                  </Button>

                  <Button
                    variant="outline"
                    disabled={analyzing}
                    onClick={() => analyzePhoto(false)}
                    className="gap-1.5"
                  >
                    <ScanSearch className="h-4 w-4" /> Төхөөрөмж дээр тоолох
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="lg"
                    disabled={analyzing}
                    onClick={() => analyzePhoto(false)}
                    className="gap-2"
                  >
                    {analyzing ? (
                      <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" />
                    ) : (
                      <ScanSearch className="h-4 w-4" />
                    )}
                    {detections.length > 0 ? "Дахин тоолох" : "Зургаас мал тоолох"}
                  </Button>

                  <Button
                    variant="outline"
                    disabled={analyzing}
                    onClick={() => analyzePhoto(true)}
                    title="YOLO11x + EmbeddingGemma 2 сервер ашиглан тоолох"
                    className="gap-1.5"
                  >
                    <Wifi className="h-4 w-4 text-primary" /> Сервер ашиглан тоолох
                  </Button>
                </>
              )}

              <Button variant="outline" onClick={() => inputRef.current?.click()}>
                <Upload /> Өөр зураг
              </Button>

              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowConfig(!showConfig)}
                className="gap-1.5 text-xs text-muted-foreground"
              >
                <Settings2 className="h-3.5 w-3.5" />
                {serviceUrl ? "YOLO холбогдсон" : "Үйлчилгээ тохируулах"}
              </Button>

              <p className="min-w-0 break-all text-xs text-muted-foreground">{file.name}</p>
            </div>
          )}

          {/* YOLO Service Configuration Dropdown */}
          {showConfig && (
            <div className="rounded-xl border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold flex items-center gap-1.5">
                  <Settings2 className="h-4 w-4 text-primary" /> YOLO Тоолох үйлчилгээний хаяг (Cloudflare / ngrok)
                </span>
                <span className="text-xs text-muted-foreground">
                  {serviceUrl ? "Хаяг хадгалагдсан" : "Оруулаагүй"}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  placeholder="https://xxxx.trycloudflare.com эсвэл https://xxxx.ngrok-free.app"
                  value={serviceUrl}
                  onChange={(e) => {
                    const u = e.target.value;
                    setServiceUrl(u);
                    setHealthStatus(null);
                    localStorage.setItem(STORAGE_KEYS.inferenceUrl, u.trim());
                  }}
                  className="text-xs flex-1"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={checkingHealth || !serviceUrl.trim()}
                  onClick={testConnection}
                  className="gap-1.5 whitespace-nowrap"
                >
                  {checkingHealth ? (
                    <LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Холболт шалгах
                </Button>
              </div>

              {healthStatus && (
                <div className={`text-xs px-2.5 py-2 rounded space-y-1.5 ${
                  healthStatus === "ok" ? "bg-success/15 text-success" : "bg-destructive/10 text-destructive"
                }`}>
                  <div className="flex items-start gap-1.5">
                    {healthStatus === "ok" ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>Colab YOLO сервертэй амжилттай холбогдлоо!</span>
                      </>
                    ) : (
                      <>
                        <TriangleAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>{healthStatus.replace(/^error:\s*/i, "")}</span>
                      </>
                    )}
                  </div>
                  {healthStatus !== "ok" && normalizeServiceUrl(serviceUrl) && (
                    <a
                      href={`${normalizeServiceUrl(serviceUrl)}/health`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block underline font-medium"
                    >
                      {normalizeServiceUrl(serviceUrl)}/health хаягийг шинэ цонхонд нээж шалгах ↗
                    </a>
                  )}
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                Colab дээрх `service.py` болон `cloudflared` ажиллаж байх үед хэвлэгдсэн `https://...trycloudflare.com` хаягийг энд оруулна.
              </p>
            </div>
          )}

          {error && <p role="alert" className="break-words rounded-lg bg-destructive/10 p-4 text-sm text-destructive">{error}</p>}

          {visibleDetections.length > 0 && (
            <>
              <p className="flex items-center gap-2 text-sm text-success font-medium">
                <CheckCircle2 className="h-4 w-4" /> Нийт {visibleDetections.length} мал амжилттай илрүүлж хүрээллээ. Хүрээ дээр хулгана аваачиж шалгах эсвэл × дарж хасаж болно.
              </p>

              <div data-tour="photo-reid">
                <HerdReIdPanel
                  key={`reid-${photoLoaded}`}
                  userId={user?.id ?? null}
                  sourceElement={photoImgRef.current}
                  detections={visibleDetections}
                  currentAnimals={reidCurrentAnimals}
                  onHoverDetection={setHoveredIdx}
                />
              </div>
            </>
          )}

          <p className="flex gap-2 text-sm text-muted-foreground">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            Зурагт харагдаж буй мал, амьтдыг автоматаар эсвэл гараар тоолж, доорх хэсэгт бүртгэнэ үү.
          </p>
          <p className="text-xs text-muted-foreground">
            «Хадгалах» дарсан үед тооллын дүн болон бэлчээрийн зураг таны бүртгэлд хадгалагдана.
          </p>
        </section>

        <aside data-tour="photo-summary" className="min-w-0 border-t pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          {file ? (
            <>
              <h2 className="mb-4 text-lg font-semibold">Малын тоо бүртгэх</h2>
              {entries.length > 0 && (
                <div className="mb-4 space-y-3">
                  {entries.map((e) => (
                    <div key={e.species} className="rounded-lg border p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="font-semibold">{e.species}</p>
                        <button
                          type="button"
                          onClick={() => removeSpecies(e.species)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`${e.species} хасах`}
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="mb-2 flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => updateCount(e.species, -1)}
                          disabled={e.count <= 0}
                        >
                          <Minus className="h-4 w-4" />
                        </Button>
                        <Input
                          type="number"
                          min={0}
                          className="h-8 w-16 text-center"
                          value={e.count}
                          onChange={(ev) => setCount(e.species, parseInt(ev.target.value) || 0)}
                        />
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => updateCount(e.species, 1)}
                        >
                          <Plus className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="flex gap-1">
                        {(["high", "medium", "low"] as const).map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setConfidence(e.species, c)}
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors ${
                              e.confidence === c
                                ? "bg-primary text-primary-foreground"
                                : "bg-secondary text-muted-foreground hover:bg-secondary/80"
                            }`}
                          >
                            {{ high: "Өндөр", medium: "Дунд", low: "Бага" }[c]}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {availableSpecies.length > 0 && (
                <div className="mb-4">
                  <p className="mb-2 text-sm text-muted-foreground">Төрөл нэмэх:</p>
                  <div className="flex flex-wrap gap-2">
                    {availableSpecies.map((s) => (
                      <Button key={s.key} variant="outline" size="sm" onClick={() => addSpecies(s.key)}>
                        <Plus className="h-3 w-3" /> {s.label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div className="mb-4">
                <div className="flex items-center justify-between">
                  <label htmlFor="photo-notes" className="text-sm font-medium">
                    Тэмдэглэл
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    {notes.length}/{LIMITS.MAX_NOTES_LEN}
                  </span>
                </div>
                <textarea
                  id="photo-notes"
                  maxLength={LIMITS.MAX_NOTES_LEN}
                  className="mt-1.5 w-full rounded-md border bg-background px-3 py-2 text-sm"
                  rows={2}
                  placeholder="Цаг агаар, бэлчээрийн байршил, тэмдэглэл..."
                  value={notes}
                  onChange={(e) => setNotes(sanitizeNotes(e.target.value))}
                />
              </div>
              {entries.length > 0 && (
                <>
                  <p className="text-sm text-muted-foreground">Нийт тоологдсон мал</p>
                  <p className="my-2 font-display text-6xl font-semibold tabular-nums">{total}</p>
                  {(bogTotal > 0 || bodTotal > 0) && (
                    <div className="mb-3 flex flex-wrap gap-2 text-xs font-medium">
                      {bogTotal > 0 && (
                        <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-emerald-700 dark:text-emerald-300">
                          Бог мал: {bogTotal}
                        </span>
                      )}
                      {bodTotal > 0 && (
                        <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-amber-800 dark:text-amber-300">
                          Бод мал: {bodTotal}
                        </span>
                      )}
                    </div>
                  )}
                  <p className="mb-6 text-sm font-medium text-accent-foreground">
                    {detections.length > 0 ? "Автомат + Баталгаажуулсан бүртгэл" : "Гарын бүртгэл"}
                  </p>
                </>
              )}
              <div className="mt-4">
                {!user ? (
                  <Button variant="outline" className="w-full" asChild>
                    <Link to="/auth">
                      <LogIn /> Хадгалахын тулд нэвтрэх
                    </Link>
                  </Button>
                ) : savedId ? (
                  <p className="flex items-center gap-2 text-sm text-success">
                    <Check className="h-4 w-4" /> Хадгаллаа ·{" "}
                    <Link to="/account" className="underline">
                      Тэмдэглэл харах
                    </Link>
                  </p>
                ) : (
                  <Button className="w-full" disabled={saving || !result} onClick={save}>
                    {saving ? <LoaderCircle className="motion-safe:animate-spin" /> : <Save />}{" "}
                    Тэмдэглэл хадгалах
                  </Button>
                )}
                {saveError && <p role="alert" className="mt-3 text-sm text-destructive">{saveError}</p>}
              </div>
            </>
          ) : (
            <div className="py-6">
              <ImagePlus className="mb-4 h-8 w-8 text-primary" />
              <h2 className="text-lg font-semibold">Малын тоо бүртгэх</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Бэлчээрийн зураг сонгоод, «Зургийг шинжлэх» товчийг дарж автоматаар тоолох эсвэл өөрөө нэмж бүртгэнэ үү.
              </p>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
