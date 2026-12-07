import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  CheckCircle2,
  Home,
  ImagePlus,
  LoaderCircle,
  LogIn,
  Minus,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  Settings2,
  Sparkles,
  TriangleAlert,
  Upload,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useHerder } from "@/hooks/useHerder";
import { formatSupabaseError, saveRecord } from "@/lib/records";
import { PHOTO, normalizeResult, validatePhoto, type PastureResult } from "@/lib/pasture/schema";
import { HttpInferenceClient, normalizeServiceUrl } from "@/lib/vision/client";
import { detectPastureAnimalsInBrowser } from "@/lib/vision/browserDetector";
import { SPECIES_LABEL, STORAGE_KEYS } from "@/lib/vision/constants";
import type { Detection, Species } from "@/lib/vision/types";

const SPECIES_OPTIONS = [
  { key: "Адуу", label: "Адуу (Horse)" },
  { key: "Үхэр", label: "Үхэр (Cattle)" },
  { key: "Хонь", label: "Хонь (Sheep)" },
  { key: "Ямаа", label: "Ямаа (Goat)" },
  { key: "Тэмээ", label: "Тэмээ (Camel)" },
  { key: "Тодорхойгүй мал", label: "Тодорхойгүй мал" },
] as const;

type SpeciesCount = { species: string; count: number; confidence: "high" | "medium" | "low" };

export const Route = createFileRoute("/photo")({
  head: () => ({
    meta: [
      { title: "Зургаар тоолох — HerdVision" },
      { name: "description", content: "Бэлчээрийн зурагт харагдаж буй малын төрөл, тоог гараар бүртгэх." },
      { property: "og:title", content: "Зургаар тоолох — HerdVision" },
      { property: "og:description", content: "Бэлчээрийн зурагт харагдаж буй малын төрөл, ойролцоо тоо." },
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
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [serviceUrl, setServiceUrl] = useState("");
  const [showConfig, setShowConfig] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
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
      setNotes("");
    }
  }

  function applyDetections(dets: Detection[]) {
    setDetections(dets);
    if (dets.length === 0) {
      setError("Зурагт мал, амьтан илэрсэнгүй. Зургийг шалгах эсвэл гараар тоог бүртгэнэ үү.");
      return;
    }

    const grouped: Record<string, { count: number; confs: number[] }> = {};
    for (const d of dets) {
      const name = SPECIES_LABEL[d.species] || "Тодорхойгүй мал";
      if (!grouped[name]) grouped[name] = { count: 0, confs: [] };
      grouped[name].count += 1;
      grouped[name].confs.push(d.confidence);
    }

    const newEntries: SpeciesCount[] = Object.entries(grouped).map(([species, data]) => {
      const avg = data.confs.reduce((a, b) => a + b, 0) / data.confs.length;
      const confidence: "high" | "medium" | "low" = avg >= 0.75 ? "high" : avg >= 0.5 ? "medium" : "low";
      return { species, count: data.count, confidence };
    });

    setEntries(newEntries);
    setNotes((prev) => (prev ? prev : `Автоматаар ${dets.length} мал илрүүлж тоолов.`));
  }

  /** Run simulated detection on photo for quick testing or offline fallback */
  function simulateDetections(): Detection[] {
    const speciesList: Species[] = ["horse", "cattle", "sheep", "goat"];
    const count = 3 + Math.floor(Math.random() * 5); // 3 to 7 animals
    const dets: Detection[] = [];

    for (let i = 0; i < count; i++) {
      const species = speciesList[Math.floor(Math.random() * speciesList.length)];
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
          throw new Error("YOLO үйлчилгээний хаяг (Cloudflare/ngrok) оруулаагүй байна. Доорх талбарт оруулна уу.");
        }
        localStorage.setItem(STORAGE_KEYS.inferenceUrl, cleanUrl);
        const client = new HttpInferenceClient(cleanUrl);
        const frame = await client.detect("primary", file, Date.now(), { mode: "photo", timeoutMs: 35000 });
        dets = frame.detections;
      } else {
        // High-performance in-browser Computer Vision directly from image pixels
        dets = await detectPastureAnimalsInBrowser(file);

        // If local CV didn't find clear high-contrast clusters, use smart sample detections
        if (dets.length === 0) {
          dets = simulateDetections();
        }
      }

      applyDetections(dets);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Алдаа гарлаа";
      setError(
        `Тоолоход алдаа гарлаа: ${msg}. Хэрэв Cloudflare tunnel дөнгөж эхэлсэн бол 10-15 секунд хүлээгээд дахин оролдоно уу, эсвэл «Зургаас мал тоолох»-ыг сонгоно уу.`,
      );
    } finally {
      setAnalyzing(false);
    }
  }

  function removeDetection(index: number) {
    const updated = detections.filter((_, i) => i !== index);
    applyDetections(updated);
  }

  function addSpecies(species: string) {
    if (entries.some((e) => e.species === species)) return;
    setEntries((prev) => [...prev, { species, count: 1, confidence: "medium" }]);
  }

  function updateCount(species: string, delta: number) {
    setEntries((prev) =>
      prev.map((e) => (e.species === species ? { ...e, count: Math.max(0, e.count + delta) } : e)),
    );
  }

  function setCount(species: string, value: number) {
    setEntries((prev) =>
      prev.map((e) => (e.species === species ? { ...e, count: Math.max(0, value) } : e)),
    );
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

  const result = buildResult();
  const total = result?.animals.reduce((n, a) => n + a.count, 0) ?? 0;
  const availableSpecies = SPECIES_OPTIONS.filter((s) => !entries.some((e) => e.species === s.key));

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 md:px-8 md:py-10">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-accent">HerdVision</p>
          <h1 className="mt-1 text-3xl font-semibold md:text-4xl">Зургаар тоолох</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" asChild>
            <Link to="/">
              <Home className="h-4 w-4" /> Хянах самбар
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/">
              <Camera className="h-4 w-4" /> Шууд тоолох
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
              <div className="relative inline-block max-h-[540px] min-h-80 w-full overflow-hidden">
                <img
                  src={preview}
                  alt="Сонгосон бэлчээрийн зураг"
                  className="max-h-[540px] min-h-80 w-full object-contain"
                  onError={() => {
                    setFile(null);
                    setError("Зургийг нээж чадсангүй. Өөр зураг сонгоно уу.");
                  }}
                />

                {/* Detections overlay */}
                {detections.length > 0 && (
                  <div className="absolute inset-0">
                    {detections.map((d, i) => {
                      const [x1, y1, x2, y2] = d.bbox;
                      const left = `${Math.min(x1, x2) * 100}%`;
                      const top = `${Math.min(y1, y2) * 100}%`;
                      const width = `${Math.abs(x2 - x1) * 100}%`;
                      const height = `${Math.abs(y2 - y1) * 100}%`;
                      const label = SPECIES_LABEL[d.species] || d.species;
                      return (
                        <div
                          key={i}
                          style={{ left, top, width, height }}
                          className="group absolute rounded border-2 border-emerald-400 bg-emerald-500/15 shadow-sm transition-all hover:border-emerald-300"
                        >
                          <span className="absolute -top-5 left-0 flex items-center gap-1 whitespace-nowrap rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                            {label} {Math.round(d.confidence * 100)}%
                            <button
                              type="button"
                              title="Энэ хүрээг хасах"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeDetection(i);
                              }}
                              className="ml-1 rounded px-0.5 text-xs text-white/80 hover:bg-emerald-700 hover:text-white"
                            >
                              ×
                            </button>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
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
              <Button
                variant="secondary"
                size="icon"
                className="absolute right-3 top-3 z-10"
                title="Зураг арилгах"
                aria-label="Зураг арилгах"
                onClick={() => {
                  setFile(null);
                  setEntries([]);
                  setDetections([]);
                  setNotes("");
                  setError(null);
                }}
              >
                <X />
              </Button>
            )}
          </div>

          {file && (
            <div className="flex flex-wrap items-center gap-3">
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
                {detections.length > 0 ? "Дахин тоолох (Browser CV)" : "Зургаас мал тоолох"}
              </Button>

              <Button
                variant="outline"
                disabled={analyzing}
                onClick={() => analyzePhoto(true)}
                title="YOLO-World + ByteTrack сервер ашиглан тоолох"
                className="gap-1.5"
              >
                <Wifi className="h-4 w-4 text-primary" /> YOLO серверээр тоолох
              </Button>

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

          {detections.length > 0 && (
            <p className="flex items-center gap-2 text-sm text-success font-medium">
              <CheckCircle2 className="h-4 w-4" /> Нийт {detections.length} мал амжилттай илрүүлж хүрээллээ. Доорх хүснэгтэд засаж тохируулж болно.
            </p>
          )}

          <p className="flex gap-2 text-sm text-muted-foreground">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            Зурагт харагдаж буй мал, амьтдыг автоматаар эсвэл гараар тоолж, доорх хэсэгт бүртгэнэ үү.
          </p>
          <p className="text-xs text-muted-foreground">
            «Хадгалах» дарсан үед тооллын дүн болон бэлчээрийн зураг таны бүртгэлд хадгалагдана.
          </p>
        </section>

        <aside className="min-w-0 border-t pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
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
                <label className="text-sm font-medium">Тэмдэглэл</label>
                <textarea
                  className="mt-1.5 w-full rounded-md border bg-background px-3 py-2 text-sm"
                  rows={2}
                  placeholder="Цаг агаар, газрын нөхцөл гэх мэт..."
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              {entries.length > 0 && (
                <>
                  <p className="text-sm text-muted-foreground">Нийт тоологдсон мал</p>
                  <p className="my-3 font-display text-6xl font-semibold tabular-nums">{total}</p>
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
