import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Fingerprint,
  Loader2,
  Plus,
  Sparkles,
  UserPlus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  computeCountDropAlert,
  enrollAnimals,
  extractAnimalCropAndSignature,
  listRegisteredAnimals,
  markAnimalsSeen,
  matchDetectionsToRoster,
  type CroppedAnimalCandidate,
  type RegisteredAnimal,
} from "@/lib/herdAnimals";
import { formatSupabaseError, listRecords, type PastureRecord } from "@/lib/records";
import { SPECIES_LABEL } from "@/lib/vision/constants";
import type { Detection, Species } from "@/lib/vision/types";

interface Props {
  userId: string | null;
  sourceElement: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | null;
  detections: Detection[];
  currentAnimals: { species: string; count: number }[];
  onHoverDetection?: ((index: number | null) => void) | undefined;
}

function formatRelativeDate(epochMs: number): string {
  const diffMin = Math.max(0, Math.round((Date.now() - epochMs) / 60000));
  if (diffMin < 2) return "Дөнгөж сая";
  if (diffMin < 60) return `${diffMin} мин өмнө`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} цагийн өмнө`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay} өдрийн өмнө`;
}

export function HerdReIdPanel({
  userId,
  sourceElement,
  detections,
  currentAnimals,
  onHoverDetection,
}: Props) {
  const [roster, setRoster] = useState<RegisteredAnimal[]>([]);
  const [lastRecord, setLastRecord] = useState<PastureRecord | null>(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [candidates, setCandidates] = useState<CroppedAnimalCandidate[]>([]);
  const [customNames, setCustomNames] = useState<Record<number, string>>({});
  const [savingIdx, setSavingIdx] = useState<number | "all" | "seen" | null>(null);
  const [enrolledIndices, setEnrolledIndices] = useState<Set<number>>(new Set());
  const [seenSynced, setSeenSynced] = useState(false);
  const [showAllUnregistered, setShowAllUnregistered] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  // Load herder's registered animals & most recent saved pasture record
  useEffect(() => {
    if (!userId) {
      setRoster([]);
      setLastRecord(null);
      return;
    }
    let cancelled = false;
    setLoadingCloud(true);
    Promise.all([
      listRegisteredAnimals(userId).catch(() => []),
      listRecords(userId).catch(() => []),
    ])
      .then(([animals, recs]) => {
        if (cancelled) return;
        setRoster(animals);
        setLastRecord(recs[0] ?? null);
      })
      .finally(() => {
        if (!cancelled) setLoadingCloud(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Reset user selections only when a brand-new image/video source is mounted
  useEffect(() => {
    setEnrolledIndices(new Set());
    setCustomNames({});
    setSeenSynced(false);
    setShowAllUnregistered(false);
  }, [sourceElement]);

  // Stable value signature of detections so parent hover re-renders never re-crop canvases or collapse the list
  const detectionsSignature = useMemo(
    () =>
      detections
        .map(
          (d) =>
            `${d.bbox[0].toFixed(4)},${d.bbox[1].toFixed(4)},${d.bbox[2].toFixed(4)},${d.species},${d.confidence.toFixed(3)}`,
        )
        .join("|"),
    [detections],
  );

  // Extract portrait thumbnails + 48-D coat descriptors only when actual detections change
  useEffect(() => {
    if (!sourceElement || detections.length === 0) {
      setCandidates([]);
      return;
    }

    // Prioritize Bod mal (horse/cattle/camel) and goats first, capping crop extraction at 60 cards for instant UI
    const indexed = detections.map((d, idx) => ({ d, idx }));
    const priority: Record<Species, number> = {
      horse: 0,
      cattle: 0,
      camel: 0,
      goat: 1,
      sheep: 2,
    };
    const selected = [...indexed]
      .sort((a, b) => priority[a.d.species] - priority[b.d.species] || b.d.confidence - a.d.confidence)
      .slice(0, 60)
      .sort((a, b) => a.idx - b.idx);

    const extracted = selected.map(({ d, idx }) =>
      extractAnimalCropAndSignature(sourceElement, d, idx),
    );
    setCandidates(extracted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceElement, detectionsSignature]);

  const reid = useMemo(() => matchDetectionsToRoster(roster, candidates), [roster, candidates]);
  const countDrop = useMemo(
    () => computeCountDropAlert(currentAnimals, lastRecord),
    [currentAnimals, lastRecord],
  );

  // Auto-mark matched animals as seen in this scan (once per scan)
  useEffect(() => {
    if (!userId || seenSynced || reid.matched.length === 0) return;
    setSeenSynced(true);
    const byDetIdx = new Map(candidates.map((c) => [c.detectionIndex, c]));
    const updates = reid.matched.map((m) => ({
      animal: m.animal,
      newEmbedding: byDetIdx.get(m.detectionIndex)?.detection.embedding,
    }));
    void markAnimalsSeen(userId, updates).catch(() => {});
  }, [userId, reid.matched, candidates, seenSynced]);

  const existingBySpecies = useMemo(() => {
    const counts: Partial<Record<Species, number>> = {};
    for (const a of roster) {
      counts[a.species] = (counts[a.species] ?? 0) + 1;
    }
    return counts;
  }, [roster]);

  const unregisteredCandidates = useMemo(() => {
    const unregSet = new Set(reid.unregisteredIndices);
    return candidates.filter(
      (c) => unregSet.has(c.detectionIndex) && !enrolledIndices.has(c.detectionIndex),
    );
  }, [candidates, reid.unregisteredIndices, enrolledIndices]);

  const defaultNameFor = (c: CroppedAnimalCandidate, offsetInSpecies: number): string => {
    const baseCount = (existingBySpecies[c.detection.species] ?? 0) + offsetInSpecies + 1;
    return `${c.coatLabel} ${SPECIES_LABEL[c.detection.species]} #${baseCount}`;
  };

  const handleEnrollOne = async (cand: CroppedAnimalCandidate, suggestedName: string) => {
    if (!userId || savingIdx !== null) return;
    setSavingIdx(cand.detectionIndex);
    setErr(null);
    try {
      const chosenName = (customNames[cand.detectionIndex] ?? suggestedName).trim() || suggestedName;
      const created = await enrollAnimals(
        userId,
        [
          {
            name: chosenName,
            species: cand.detection.species,
            coatLabel: cand.coatLabel,
            cropDataUrl: cand.cropDataUrl,
            embedding: cand.detection.embedding,
            coatSignature: cand.coatSignature,
          },
        ],
        existingBySpecies,
      );
      setEnrolledIndices((prev) => new Set(prev).add(cand.detectionIndex));
      setRoster((prev) => [...created, ...prev]);
    } catch (e) {
      setErr(formatSupabaseError(e));
    } finally {
      setSavingIdx(null);
    }
  };

  const handleEnrollAll = async () => {
    if (!userId || savingIdx !== null || unregisteredCandidates.length === 0) return;
    setSavingIdx("all");
    setErr(null);
    try {
      const runningSpeciesOffsets: Partial<Record<Species, number>> = {};
      const batch = unregisteredCandidates.map((cand) => {
        const sp = cand.detection.species;
        const off = runningSpeciesOffsets[sp] ?? 0;
        runningSpeciesOffsets[sp] = off + 1;
        const fallback = defaultNameFor(cand, off);
        return {
          name: (customNames[cand.detectionIndex] ?? fallback).trim() || fallback,
          species: sp,
          coatLabel: cand.coatLabel,
          cropDataUrl: cand.cropDataUrl,
          embedding: cand.detection.embedding,
          coatSignature: cand.coatSignature,
        };
      });
      const created = await enrollAnimals(userId, batch, existingBySpecies);
      setEnrolledIndices((prev) => {
        const next = new Set(prev);
        unregisteredCandidates.forEach((c) => next.add(c.detectionIndex));
        return next;
      });
      setRoster((prev) => [...created, ...prev]);
    } catch (e) {
      setErr(formatSupabaseError(e));
    } finally {
      setSavingIdx(null);
    }
  };

  if (detections.length === 0 && !countDrop) return null;

  const visibleUnregistered = showAllUnregistered
    ? unregisteredCandidates
    : unregisteredCandidates.slice(0, 12);

  // Precompute per-species offset for clean sequential suggested names
  const speciesOffsets: Partial<Record<Species, number>> = {};
  const suggestedNames = new Map<number, string>();
  for (const c of unregisteredCandidates) {
    const sp = c.detection.species;
    const off = speciesOffsets[sp] ?? 0;
    speciesOffsets[sp] = off + 1;
    suggestedNames.set(c.detectionIndex, defaultNameFor(c, off));
  }

  return (
    <section className="rounded-2xl border bg-card shadow-soft overflow-hidden">
      {/* Layer A: Count-Drop Missing Alert vs Previous Saved Record */}
      {userId && lastRecord && (
        <div
          className={`border-b px-4 py-3 text-sm ${
            countDrop
              ? "bg-amber-500/15 text-amber-950 dark:text-amber-100"
              : "bg-emerald-500/10 text-emerald-900 dark:text-emerald-200"
          }`}
        >
          {countDrop ? (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                <span className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  Өмнөх тооллогоос ({formatRelativeDate(countDrop.previousRecordAt)}){" "}
                  {countDrop.totalMissing > 0
                    ? `нийт ${countDrop.totalMissing} мал дутуу байна!`
                    : "төрлийн тоо буурсан байна!"}
                </span>
                <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-xs">
                  Өмнөх: {countDrop.previousTotal} → Одоо: {countDrop.currentTotal}
                </span>
              </div>
              {countDrop.drops.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1 text-xs font-medium">
                  {countDrop.drops.map((d) => (
                    <span
                      key={d.label}
                      className="rounded-md border border-amber-500/30 bg-background/70 px-2 py-0.5"
                    >
                      {d.label}: {d.previous} → {d.current} (−{d.missing} дутуу)
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 text-xs font-semibold">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Өмнөх хадгалсан тооллоготой ({lastRecord.total} мал) тулгахад тоо толгой бүрэн байна.
              </span>
            </div>
          )}
        </div>
      )}

      {/* Header */}
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Fingerprint className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-sm font-semibold">
              Мал тус бүрийн бүртгэл ба зүсээр тулгалт
            </h3>
            <p className="text-xs text-muted-foreground">
              {!userId
                ? "Нэвтэрч ороод мал тус бүрийг профайлдаа хадгалж, дутуу малыг хянаарай"
                : roster.length > 0
                  ? `Танигдсан: ${reid.matched.length} · Харагдаагүй: ${reid.missing.length} · Шинэ илэрсэн: ${unregisteredCandidates.length}`
                  : `Илэрсэн ${candidates.length} малыг нэг бүрчлэн эсвэл бөөнөөр профайлд хадгалах боломжтой`}
            </p>
          </div>
        </div>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>

      {expanded && (
        <div className="space-y-4 border-t px-4 py-4">
          {!userId ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-secondary/50 p-3.5 text-xs">
              <span>Мал тус бүрийг өөрийн профайлд хадгалж, дараагийн тооллогоор дутуу малыг мэдэгдэхийн тулд нэвтэрнэ үү.</span>
              <Button size="sm" asChild>
                <Link to="/auth">Нэвтрэх →</Link>
              </Button>
            </div>
          ) : loadingCloud ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Бүртгэлтэй малын мэдээллийг тулгаж байна…
            </div>
          ) : (
            <>
              {/* Layer B-1: Specific Missing Individual Animals Alert */}
              {reid.missing.length > 0 && (
                <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-destructive">
                      <AlertTriangle className="h-4 w-4" />
                      Анхаар: Бүртгэлтэй {reid.missing.length} мал энэ зураг/бичлэгт харагдсангүй!
                    </p>
                    <Link to="/account" className="text-xs font-semibold text-primary hover:underline">
                      Профайл харах →
                    </Link>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                    {reid.missing.slice(0, 9).map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-2.5 rounded-lg border bg-background/90 p-2 shadow-2xs"
                      >
                        {m.cropUrl ? (
                          <img
                            src={m.cropUrl}
                            alt={m.name}
                            className="h-11 w-11 shrink-0 rounded-md object-cover border"
                          />
                        ) : (
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-muted text-[10px]">
                            Зураггүй
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold">{m.name}</p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {SPECIES_LABEL[m.species]} · Сүүлд: {formatRelativeDate(m.lastSeenAt)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                  {reid.missing.length > 9 && (
                    <p className="text-[11px] text-muted-foreground">
                      + бусад {reid.missing.length - 9} бүртгэлтэй мал харагдсангүй.
                    </p>
                  )}
                </div>
              )}

              {/* Layer B-2: Recognized / Matched Registered Animals */}
              {reid.matched.length > 0 && (
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Танигдсан бүртгэлтэй мал ({reid.matched.length}) — ирц шинэчлэгдлээ
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                    {reid.matched.slice(0, 9).map((m) => (
                      <div
                        key={m.animal.id}
                        onMouseEnter={() => onHoverDetection?.(m.detectionIndex)}
                        onMouseLeave={() => onHoverDetection?.(null)}
                        className="flex items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2 transition-colors hover:bg-emerald-500/10"
                      >
                        {m.animal.cropUrl && (
                          <img
                            src={m.animal.cropUrl}
                            alt={m.animal.name}
                            className="h-10 w-10 shrink-0 rounded-md object-cover border"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold">
                            #{m.detectionIndex + 1} · {m.animal.name}
                          </p>
                          <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
                            <Check className="h-3 w-3 text-emerald-600" />
                            {Math.round(m.similarity * 100)}% ижил
                            {m.method === "embeddinggemma" && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1 py-0 text-[9px] font-semibold text-primary">
                                <Sparkles className="h-2.5 w-2.5" /> Gemma
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Layer B-3: Save New Animals One-by-One or All at Once */}
              {unregisteredCandidates.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold">
                      Профайлд бүртгэгдээгүй шинэ мал ({unregisteredCandidates.length})
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={savingIdx !== null}
                        onClick={handleEnrollAll}
                        className="h-8 text-xs gap-1.5"
                      >
                        {savingIdx === "all" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <UserPlus className="h-3.5 w-3.5" />
                        )}
                        Бүгдийг профайлд хадгалах ({unregisteredCandidates.length})
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3">
                    {visibleUnregistered.map((cand) => {
                      const suggested = suggestedNames.get(cand.detectionIndex) ?? SPECIES_LABEL[cand.detection.species];
                      const currentVal = customNames[cand.detectionIndex] ?? suggested;
                      const isSavingThis = savingIdx === cand.detectionIndex;
                      return (
                        <div
                          key={cand.detectionIndex}
                          onMouseEnter={() => onHoverDetection?.(cand.detectionIndex)}
                          onMouseLeave={() => onHoverDetection?.(null)}
                          className="flex items-center gap-2.5 rounded-xl border bg-background p-2.5 shadow-2xs transition-colors hover:border-primary/50"
                        >
                          <div className="relative shrink-0">
                            {cand.cropDataUrl ? (
                              <img
                                src={cand.cropDataUrl}
                                alt={suggested}
                                className="h-12 w-12 rounded-lg object-cover border"
                              />
                            ) : (
                              <div className="h-12 w-12 rounded-lg bg-muted" />
                            )}
                            <span className="absolute -left-1 -top-1 rounded bg-primary px-1 py-0 text-[9px] font-bold text-primary-foreground">
                              #{cand.detectionIndex + 1}
                            </span>
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <Input
                              value={currentVal}
                              onChange={(e) =>
                                setCustomNames((prev) => ({
                                  ...prev,
                                  [cand.detectionIndex]: e.target.value,
                                }))
                              }
                              className="h-7 px-2 text-xs font-medium"
                              aria-label={`Мал #${cand.detectionIndex + 1} нэр`}
                            />
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-[10px] text-muted-foreground">
                                {cand.coatLabel} · {Math.round(cand.detection.confidence * 100)}%
                                {cand.detection.embedding ? " · Gemma" : ""}
                              </span>
                              <button
                                type="button"
                                disabled={savingIdx !== null}
                                onClick={() => void handleEnrollOne(cand, suggested)}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                              >
                                {isSavingThis ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Plus className="h-3 w-3" />
                                )}
                                Хадгалах
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {unregisteredCandidates.length > 12 && (
                    <button
                      type="button"
                      onClick={() => setShowAllUnregistered((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-primary transition-colors hover:bg-primary/10"
                    >
                      {showAllUnregistered
                        ? "Хураах ↑"
                        : `Бусад ${unregisteredCandidates.length - 12} малыг бүгдийг харах →`}
                    </button>
                  )}
                </div>
              )}

              {enrolledIndices.size > 0 && (
                <div className="flex items-center justify-between rounded-lg bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                  <span>✓ {enrolledIndices.size} мал таны профайлд шинээр бүртгэгдлээ.</span>
                  <Link to="/account" className="underline">
                    Миний бүртгэл дээр харах →
                  </Link>
                </div>
              )}
            </>
          )}

          {err && <p className="text-xs text-destructive">{err}</p>}
        </div>
      )}
    </section>
  );
}
