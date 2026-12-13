import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  Clapperboard,
  Cpu,
  Crosshair,
  ImagePlus,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Scan,
  Settings2,
  Smartphone,
  SplitSquareVertical,
  Square,
  Upload,
  Wifi,
  WifiOff,
  ZoomIn,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HerdReIdPanel } from "@/components/HerdReIdPanel";
import { CameraFeed, type CameraFeedHandle } from "@/components/monitoring/CameraFeed";
import { ObservationStage, type ObservationStageHandle } from "@/components/monitoring/ObservationStage";
import { CalibrationPanel } from "@/components/monitoring/CalibrationPanel";
import { useHerder } from "@/hooks/useHerder";
import { formatSupabaseError, saveRecord } from "@/lib/records";
import { HerdCounter } from "@/lib/vision/counter";
import {
  DEFAULT_HORIZONTAL_GATE,
  DEFAULT_VERTICAL_GATE,
  flipGateLine,
  GateCounter,
  type GateCountDirectionMode,
  type GateLine,
} from "@/lib/vision/gateCounter";
import { HttpInferenceClient, SIM_CALIBRATION, SimulatedWorld } from "@/lib/vision/client";
import { FusionTracker, type Calibration } from "@/lib/vision/fusion";
import { CameraSource, VideoFileSource, type VideoSource } from "@/lib/vision/sources";
import { SPECIES_LABEL, STORAGE_KEYS, VISION } from "@/lib/vision/constants";
import { BrowserYoloStreamDetector, warmupBrowserYolo } from "@/lib/vision/yoloBrowser";
import type { CameraRole, Detection, FrameResult, SessionStatus, Species } from "@/lib/vision/types";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Мал тоолох — HerdVision" },
      { name: "description", content: "Утасныхаа камераар эсвэл бичлэг дээр малаа шугамаар болон талбайгаар давхардалгүй тоолоорой." },
      { property: "og:title", content: "Мал тоолох — HerdVision" },
      { property: "og:description", content: "Утасныхаа камераар эсвэл бичлэг дээр малаа шугамаар болон талбайгаар давхардалгүй тоолоорой." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: LiveCounting,
});

const STATUS: Record<SessionStatus, { label: string; tone: string }> = {
  idle: { label: "Бэлэн", tone: "bg-muted text-muted-foreground" },
  processing: { label: "Эхэлж байна…", tone: "bg-secondary text-secondary-foreground" },
  counting: { label: "Тоолж байна", tone: "bg-success/15 text-success" },
  uncertain: { label: "Түр эргэлзээтэй", tone: "bg-warning/20 text-accent-foreground" },
  paused: { label: "Түр зогссон", tone: "bg-secondary text-secondary-foreground" },
  completed: { label: "Дууссан", tone: "bg-primary text-primary-foreground" },
  failed: { label: "Алдаа гарлаа", tone: "bg-destructive/15 text-destructive" },
};

const BOG_MAL_LABEL = "Бог мал (Хонь, ямаа)";

type Mode = "camera" | "demo";
type DemoKind = "animated" | "upload";
type EngineKind = "browser" | "server";
type CountMethod = "gate" | "scene";
type ServiceCheck = "none" | "checking" | "ok" | "down";
type LocalModelStatus = "idle" | "loading" | "ready" | "error";

function groupDisplaySpecies(
  bySpecies: Partial<Record<Species, number>>,
  mergeBog: boolean,
): { entries: [string, number][]; bogCount: number; bodCount: number } {
  let bogCount = 0;
  let bodCount = 0;
  const map = new Map<string, number>();

  for (const [k, rawN] of Object.entries(bySpecies)) {
    const n = rawN ?? 0;
    if (n <= 0) continue;
    const sp = k as Species;
    if (sp === "sheep" || sp === "goat") bogCount += n;
    else bodCount += n;

    const label = mergeBog && (sp === "sheep" || sp === "goat") ? BOG_MAL_LABEL : SPECIES_LABEL[sp];
    map.set(label, (map.get(label) ?? 0) + n);
  }
  return { entries: [...map.entries()], bogCount, bodCount };
}

function LiveCounting() {
  const { user } = useHerder();
  const [mode, setMode] = useState<Mode | null>(null);
  const [demoKind, setDemoKind] = useState<DemoKind>("animated");
  const [file, setFile] = useState<File | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [cameraOn, setCameraOn] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camB, setCamB] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [engine, setEngine] = useState<EngineKind>("browser");
  const [countMethod, setCountMethod] = useState<CountMethod>("gate");
  const [gate, setGate] = useState<GateLine>(DEFAULT_VERTICAL_GATE);
  const [gateDirMode, setGateDirMode] = useState<GateCountDirectionMode>("forward");
  const [mergeBogMal, setMergeBogMal] = useState(true);
  const [wideScene, setWideScene] = useState<"auto" | "on">("auto");

  const [status, setStatus] = useState<SessionStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [dets, setDets] = useState<Record<CameraRole, Detection[]>>({ primary: [], secondary: [] });
  const [stats, setStats] = useState({ fps: 0, latency: 0 });
  const [tick, setTick] = useState(0);
  const [manual, setManual] = useState("");
  const [notes, setNotes] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [simDual, setSimDual] = useState(false);
  const [calibration, setCalibration] = useState<Calibration | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [svcCheck, setSvcCheck] = useState<ServiceCheck>("none");
  const [localModelStatus, setLocalModelStatus] = useState<LocalModelStatus>("idle");
  const [localBackend, setLocalBackend] = useState<"webgpu" | "wasm" | null>(null);

  const [snapshotBlob, setSnapshotBlob] = useState<Blob | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);

  const counter = useRef(new HerdCounter());
  const gateCounter = useRef(new GateCounter());
  const gateRef = useRef<GateLine>(gate);
  gateRef.current = gate;

  const browserDetector = useRef(new BrowserYoloStreamDetector());
  const [world] = useState(() => new SimulatedWorld());
  const stageRef = useRef<ObservationStageHandle>(null);
  const secondaryRef = useRef<CameraFeedHandle>(null);

  const hasUrl = !!url.trim();
  const animated = mode === "demo" && demoKind === "animated";
  const dual = animated ? simDual : !!camB;
  const effectiveCountMethod: CountMethod = dual ? "scene" : countMethod;
  const activeCal = mode === "camera" && engine === "server" && hasUrl ? calibration : SIM_CALIBRATION;
  const running = status === "counting" || status === "uncertain" || status === "processing";
  const useServer = !animated && engine === "server";
  const canCount = animated || (mode === "camera" ? true : !!file) && (!useServer || hasUrl);

  const source = useMemo<VideoSource | null>(() => {
    if (mode === "camera" && cameraOn) return new CameraSource(facing);
    if (mode === "demo" && demoKind === "upload" && file) return new VideoFileSource(file, false);
    return null;
  }, [mode, cameraOn, facing, demoKind, file]);

  useEffect(() => {
    setUrl(localStorage.getItem(STORAGE_KEYS.inferenceUrl) ?? "");
    try {
      const c = localStorage.getItem(STORAGE_KEYS.calibration);
      if (c) setCalibration(JSON.parse(c));
    } catch {
      /* ignore corrupt calibration */
    }
  }, []);

  // Pre-warm in-browser YOLO11n whenever entering real camera or uploaded-video mode with browser engine
  useEffect(() => {
    if (!mode || animated || engine !== "browser") return;
    if (localModelStatus === "ready" || localModelStatus === "loading") return;
    setLocalModelStatus("loading");
    warmupBrowserYolo().then((res) => {
      if (res.ok) {
        setLocalModelStatus("ready");
        setLocalBackend(res.provider ?? "wasm");
      } else {
        setLocalModelStatus("error");
      }
    });
  }, [mode, animated, engine, localModelStatus]);

  // Session clock
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [running]);

  const checkService = async () => {
    const u = url.trim();
    if (!u) {
      setSvcCheck("none");
      return;
    }
    setSvcCheck("checking");
    const res = await new HttpInferenceClient(u).checkHealth();
    setSvcCheck(res.ok ? "ok" : "down");
  };

  useEffect(() => {
    if (!hasUrl) {
      setSvcCheck("none");
      return;
    }
    const t = setTimeout(checkService, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const finish = async () => {
    const snap = await stageRef.current?.capture().catch(() => null);
    if (snap) setSnapshotBlob(snap);
    stageRef.current?.video()?.pause();
    setStatus("completed");
  };

  // Auto-complete when an uploaded video clip finishes playing so it never loops and double-counts
  useEffect(() => {
    if (!running || mode !== "demo" || demoKind !== "upload") return;
    const v = stageRef.current?.video();
    if (!v) return;
    const onEnded = () => {
      void finish();
    };
    v.addEventListener("ended", onEnded);
    return () => v.removeEventListener("ended", onEnded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, mode, demoKind, source]);

  const saveCalibration = (c: Calibration) => {
    localStorage.setItem(STORAGE_KEYS.calibration, JSON.stringify(c));
    setCalibration(c);
    setCalibrating(false);
  };

  const enableCamera = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
      setDevices(list);
      setCameraOn(true);
      setError(null);
      return true;
    } catch {
      setError("Камерт хандах зөвшөөрөл олгогдсонгүй. Хөтчийн тохиргооноос зөвшөөрнө үү.");
      return false;
    }
  };

  // Unified counting loop: animated demo, in-browser YOLO11n + ByteTrackLite, or Colab GPU server
  useEffect(() => {
    if (!running || !canCount) return;
    const http = useServer && hasUrl ? new HttpInferenceClient(url.trim()) : null;
    let fusion: FusionTracker | null = null;
    try {
      fusion = dual && activeCal ? new FusionTracker(activeCal) : null;
    } catch {
      fusion = null;
    }

    const grab = async () => (await stageRef.current?.capture()) ?? null;
    const grabB = async () => (await secondaryRef.current?.capture()) ?? null;

    const next = async (): Promise<FrameResult[]> => {
      const now = Date.now();
      if (animated) {
        if (!dual) return [world.view("primary", now, false)];
        return [world.view("primary", now), world.view("secondary", now)];
      }
      if (http) {
        return dual
          ? http.detectPair(await grab(), await grabB(), now, activeCal)
          : [await http.detect("primary", await grab(), now, { mode: "stream" })];
      }
      // Fast local in-browser YOLO11n + ByteTrackLite directly on <video> element
      const elA = stageRef.current?.frameElement() ?? null;
      if (!dual) {
        return [await browserDetector.current.detectFromElement("primary", elA, now, { wideScene })];
      }
      const elB = secondaryRef.current?.video() ?? null;
      return Promise.all([
        browserDetector.current.detectFromElement("primary", elA, now, { wideScene }),
        browserDetector.current.detectFromElement("secondary", elB, now, { wideScene }),
      ]);
    };

    const intervalMs = animated ? 120 : http ? 220 : VISION.FRAME_INTERVAL_MS;
    let stop = false;
    let errors = 0;
    let frames = 0;
    let t0 = performance.now();

    const loop = async () => {
      while (!stop) {
        const start = performance.now();
        try {
          let results = await next();
          if (stop) break;
          if (fusion && results.every((f) => f.detections.every((d) => d.globalId == null))) {
            const fused = fusion.fuse(results);
            fused.merges.forEach(([a, b]) => counter.current.merge(a, b));
            results = fused.frames;
          }
          errors = 0;
          for (const res of results) {
            counter.current.ingest(res);
            gateCounter.current.ingest(res, gateRef.current);
          }
          setDets((p) => ({ ...p, ...Object.fromEntries(results.map((r) => [r.camera, r.detections])) }));
          frames++;
          const el = (performance.now() - t0) / 1000;
          if (el > 0.25) {
            setStats({
              fps: frames / el,
              latency: results.reduce((s, r) => s + r.latencyMs, 0) / results.length,
            });
          }
          if (el > 3) {
            frames = 0;
            t0 = performance.now();
          }
          const sceneEst = counter.current.estimate();
          const gateEst = gateCounter.current.estimate(gateDirMode);
          const avgConf = effectiveCountMethod === "gate" ? gateEst.avgConf : sceneEst.avgConf;
          const total = effectiveCountMethod === "gate" ? gateEst.total : sceneEst.total;
          setStatus(
            total > 0 && (avgConf < VISION.UNCERTAIN_CONFIDENCE || sceneEst.disagreement > 0.3)
              ? "uncertain"
              : "counting",
          );
          setTick((t) => t + 1);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg === "busy") {
            // Frame still running; wait briefly
          } else if (msg === "no-frame") {
            // Video element still warming up metadata on first ~500ms
            if (++errors >= 18) {
              setError("Дүрс ирэхгүй байна. Камер эсвэл бичлэгээ шалгана уу.");
              setStatus("failed");
              break;
            }
          } else if (++errors >= VISION.MAX_CONSECUTIVE_ERRORS) {
            setError(
              http
                ? "Colab сервертэй холбогдож чадсангүй. «Төхөөрөмж дээр (YOLO26n)» горим руу шилжих эсвэл ngrok хаягаа шалгана уу."
                : "Төхөөрөмж дээрх AI загвар ачаалахад алдаа гарлаа. Хуудсаа дахин ачаална уу.",
            );
            setStatus("failed");
            break;
          }
        }
        await new Promise((r) => setTimeout(r, Math.max(8, intervalMs - (performance.now() - start))));
      }
    };
    loop();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, canCount, url, dual, activeCal, animated, useServer, effectiveCountMethod, gateDirMode, wideScene]);

  const sceneEstimate = useMemo(() => counter.current.estimate(), [tick]);
  const gateEstimate = useMemo(
    () => gateCounter.current.estimate(gateDirMode),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick, gateDirMode],
  );

  const activeTotal = effectiveCountMethod === "gate" ? gateEstimate.total : sceneEstimate.total;
  const activeBySpecies = effectiveCountMethod === "gate" ? gateEstimate.bySpecies : sceneEstimate.bySpecies;
  const groupedSpecies = useMemo(
    () => groupDisplaySpecies(activeBySpecies, mergeBogMal),
    [activeBySpecies, mergeBogMal],
  );

  const countedIds = useMemo(() => {
    const s = new Set<number>();
    if (effectiveCountMethod !== "gate") return s;
    for (const d of dets.primary) {
      if (d.trackId != null && gateCounter.current.hasCountedTrack(d.trackId)) {
        s.add(d.trackId);
      }
    }
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dets.primary, tick, effectiveCountMethod]);

  const recentCrossings = useMemo(
    () => (effectiveCountMethod === "gate" ? gateCounter.current.recentEvents(Date.now(), 900) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick, effectiveCountMethod],
  );

  const resetAllCounters = () => {
    counter.current.reset();
    gateCounter.current.reset();
    browserDetector.current.reset();
    world.reset();
    setManual("");
    setSavedId(null);
    setSnapshotBlob(null);
    setDets({ primary: [], secondary: [] });
    setElapsed(0);
    setTick((t) => t + 1);
  };

  const start = async () => {
    setError(null);
    if (url.trim()) {
      localStorage.setItem(STORAGE_KEYS.inferenceUrl, url.trim());
    }
    if (mode === "demo" && demoKind === "upload" && !file) {
      setError("Тоолох бичлэгээ сонгоно уу.");
      return;
    }
    if (useServer && !hasUrl) {
      setAdvanced(true);
      setError("Colab серверийн хаяг оруулаагүй байна. Хаяг оруулах эсвэл «Төхөөрөмж дээр (YOLO26n)» сонгоно уу.");
      return;
    }

    if (status !== "paused") {
      resetAllCounters();
      if (useServer && hasUrl) {
        void new HttpInferenceClient(url.trim()).resetSession();
      }
    }

    if (mode === "camera" && !cameraOn) {
      const ok = await enableCamera();
      if (!ok) return;
    }

    const v = stageRef.current?.video();
    if (mode === "demo" && demoKind === "upload" && v) {
      if (v.ended || status === "completed") v.currentTime = 0;
      await v.play().catch(() => {});
    }
    setStatus("processing");
  };

  const flipGateDirection = () => {
    setGate((g) => flipGateLine(g));
    gateCounter.current.flipRecordedDirections();
    setTick((t) => t + 1);
  };

  const handleSaveRecord = async () => {
    if (!user || saving || savedId) return;
    setSaving(true);
    setError(null);
    try {
      const finalCount = manual !== "" ? Math.max(0, Math.round(Number(manual))) : activeTotal;
      const animals =
        manual !== "" && finalCount !== activeTotal
          ? [{ species: mergeBogMal ? BOG_MAL_LABEL : "Хонь", count: finalCount, confidence: "high" as const }]
          : groupedSpecies.entries.map(([species, count]) => ({
              species,
              count,
              confidence: "high" as const,
            }));

      const autoSummary =
        notes.trim() ||
        `Шууд тооллого (${effectiveCountMethod === "gate" ? "шугамаар" : "талбайгаар"}, ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}): ${finalCount} мал.`;

      const id = await saveRecord(
        user.id,
        {
          animals: animals.length > 0 ? animals : [{ species: BOG_MAL_LABEL, count: finalCount, confidence: "medium" }],
          notes: autoSummary,
        },
        snapshotBlob,
      );
      setSavedId(id);
    } catch (e) {
      setError(formatSupabaseError(e));
    } finally {
      setSaving(false);
    }
  };

  const backToModes = () => {
    setStatus("idle");
    setMode(null);
    setError(null);
    resetAllCounters();
  };

  const final = manual !== "" ? Number(manual) : activeTotal;

  if (!mode) return <ModeSelect onPick={setMode} />;

  return (
    <main className="mx-auto max-w-3xl px-4 py-5 md:py-8">
      <header className="mb-4 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={backToModes}
          className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Буцах
        </button>
        <div className="flex items-center gap-2">
          {!animated && (
            <span className="hidden items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs font-medium text-muted-foreground sm:inline-flex">
              {useServer ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-success" /> Colab GPU
                </>
              ) : (
                <>
                  <Cpu className="h-3.5 w-3.5 text-primary" />
                  {localModelStatus === "loading"
                    ? "YOLO26n ачаалж байна…"
                    : `YOLO26n (${localBackend === "webgpu" ? "WebGPU" : "WASM"})`}
                </>
              )}
            </span>
          )}
          <span className={`rounded-full px-4 py-1.5 text-sm font-semibold ${STATUS[status].tone}`}>
            {STATUS[status].label}
          </span>
        </div>
      </header>

      {mode === "demo" && (
        <div className="mb-3 flex gap-2">
          <DemoTab
            active={animated}
            onClick={() => {
              setStatus("idle");
              resetAllCounters();
              setDemoKind("animated");
            }}
            icon={Clapperboard}
            label="Хөдөлгөөнт жишээ"
          />
          <label
            className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors ${
              demoKind === "upload" ? "border-primary bg-primary/5 text-primary" : "bg-card text-muted-foreground"
            }`}
          >
            <Upload className="h-4 w-4" /> {file ? file.name.slice(0, 20) : "Өөрийн бичлэг"}
            <input
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setStatus("idle");
                  resetAllCounters();
                  setFile(f);
                  setDemoKind("upload");
                }
              }}
            />
          </label>
        </div>
      )}

      {/* AI Engine Switcher for Real Camera & Uploaded Videos */}
      {!animated && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2 shadow-xs">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Cpu className="h-3.5 w-3.5 text-primary" /> Илрүүлэх хөдөлгүүр:
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={running}
              onClick={() => setEngine("browser")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                engine === "browser"
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary/70 text-secondary-foreground hover:bg-secondary"
              }`}
            >
              {localModelStatus === "loading" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Cpu className="h-3.5 w-3.5" />
              )}
              Төхөөрөмж дээр (YOLO26n)
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => {
                setEngine("server");
                if (!hasUrl) setAdvanced(true);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                engine === "server"
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary/70 text-secondary-foreground hover:bg-secondary"
              }`}
            >
              {svcCheck === "ok" ? (
                <Wifi className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <WifiOff className="h-3.5 w-3.5 opacity-70" />
              )}
              Colab сервер
            </button>
          </div>
        </div>
      )}

      <section className="space-y-4">
        <div className={`grid gap-4 ${dual ? "md:grid-cols-2" : ""}`}>
          <ObservationStage
            ref={stageRef}
            title={mode === "camera" ? "Утасны камер" : animated ? "Жишээ сүрэг" : file?.name ?? "Бичлэг"}
            source={source}
            demoWorld={animated ? world : null}
            detections={dets.primary}
            connected={running}
            onFlipCamera={
              mode === "camera" && cameraOn
                ? () => setFacing((f) => (f === "environment" ? "user" : "environment"))
                : undefined
            }
            gate={effectiveCountMethod === "gate" ? gate : null}
            onGateChange={effectiveCountMethod === "gate" ? setGate : undefined}
            recentCrossings={recentCrossings}
            countedTrackIds={countedIds}
            mergeBogMal={mergeBogMal}
          />
          {dual && animated && (
            <ObservationStage
              title="Камер Б · туслах"
              source={null}
              demoWorld={world}
              demoCamera="secondary"
              detections={dets.secondary}
              connected={running}
              mergeBogMal={mergeBogMal}
            />
          )}
          {dual && !animated && (
            <CameraFeed
              ref={secondaryRef}
              title="Камер Б · туслах"
              deviceId={camB}
              detections={dets.secondary}
              connected={running}
            />
          )}
        </div>

        {/* Gate-Line & Counting Mode Toolbar */}
        {!dual && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-card px-3.5 py-2.5 shadow-soft">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCountMethod("gate")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  effectiveCountMethod === "gate"
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary/70 text-secondary-foreground hover:bg-secondary"
                }`}
              >
                <SplitSquareVertical className="h-3.5 w-3.5" /> Шугамаар
              </button>
              <button
                type="button"
                onClick={() => setCountMethod("scene")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  effectiveCountMethod === "scene"
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary/70 text-secondary-foreground hover:bg-secondary"
                }`}
              >
                <Scan className="h-3.5 w-3.5" /> Талбайгаар
              </button>

              {effectiveCountMethod === "gate" && (
                <>
                  <span className="mx-0.5 h-4 w-px bg-border" />
                  <button
                    type="button"
                    onClick={flipGateDirection}
                    title="Тоолох сумны чиглэлийг эсрэг тийш эргүүлэх"
                    className="inline-flex items-center gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs font-semibold transition-colors hover:bg-secondary"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" /> Чиглэл солих
                  </button>
                  <button
                    type="button"
                    onClick={() => setGate(DEFAULT_VERTICAL_GATE)}
                    className="rounded-lg border bg-background px-2 py-1.5 text-xs font-medium hover:bg-secondary"
                  >
                    Босоо
                  </button>
                  <button
                    type="button"
                    onClick={() => setGate(DEFAULT_HORIZONTAL_GATE)}
                    className="rounded-lg border bg-background px-2 py-1.5 text-xs font-medium hover:bg-secondary"
                  >
                    Хэвтээ
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {effectiveCountMethod === "gate" && (
                <select
                  aria-label="Шугамаар тоолох чиглэл"
                  value={gateDirMode}
                  onChange={(e) => setGateDirMode(e.target.value as GateCountDirectionMode)}
                  className="h-7 rounded-lg border bg-background px-2 text-xs font-medium"
                >
                  <option value="forward">Нэг чиглэл (→)</option>
                  <option value="net">Цэвэр (Орсон − Буцсан)</option>
                  <option value="both">Хоёр тал (⇄)</option>
                </select>
              )}
              {!animated && (
                <button
                  type="button"
                  onClick={() => setWideScene((w) => (w === "on" ? "auto" : "on"))}
                  title="Алсын хөндий, өтгөн сүргийн бичлэгт жижиг малыг 2× томруулж илрүүлэх"
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    wideScene === "on"
                      ? "bg-amber-500/20 text-amber-800 dark:text-amber-300"
                      : "border bg-background text-muted-foreground hover:bg-secondary"
                  }`}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                  {wideScene === "on" ? "Холын сүрэг: 2×" : "Холын сүрэг"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setMergeBogMal((m) => !m)}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  mergeBogMal
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "border bg-background text-muted-foreground"
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                {mergeBogMal ? "Бог мал: Нэгтгэсэн" : "Хонь/Ямаа тусдаа"}
              </button>
            </div>
          </div>
        )}

        {/* Helpful auto-hint if animals cross opposite to the gate arrow */}
        {effectiveCountMethod === "gate" &&
          gateDirMode === "forward" &&
          gateEstimate.forward === 0 &&
          gateEstimate.reverse >= 2 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-foreground">
              <span>
                Сүрэг сумны эсрэг чиглэлд ({gateEstimate.reverse} мал) өнгөрч байна.
              </span>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={flipGateDirection}>
                <ArrowLeftRight className="h-3.5 w-3.5" /> Чиглэл солих
              </Button>
            </div>
          )}

        {mode === "camera" && !cameraOn && (
          <Button size="lg" className="h-14 w-full text-base" onClick={enableCamera}>
            <Smartphone /> Камер асаах
          </Button>
        )}
        {mode === "camera" && cameraOn && (
          <p className="text-center text-xs text-muted-foreground">
            Шар шугамын хоёр үзүүрийг чирж хаалга эсвэл малын замд тааруулна уу. Сумны дагуу өнгөрсөн мал бүр нэг удаа тоологдоно.
          </p>
        )}

        {mode === "demo" && demoKind === "upload" && file && (
          <div className="flex items-center justify-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const v = stageRef.current?.video();
                if (v) v.paused ? v.play() : v.pause();
              }}
            >
              <Play /> / <Pause /> Тоглуулах
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const v = stageRef.current?.video();
                resetAllCounters();
                if (v) {
                  v.currentTime = 0;
                  v.play().catch(() => {});
                }
              }}
            >
              <RotateCcw /> Эхнээс нь тоолох
            </Button>
          </div>
        )}

        {status !== "completed" ? (
          <div className="flex gap-3">
            {!running ? (
              <Button
                size="lg"
                className="h-14 flex-1 text-base"
                onClick={start}
                disabled={mode === "demo" && demoKind === "upload" && !file}
              >
                <Play /> {status === "paused" ? "Үргэлжлүүлэх" : "Эхлүүлэх"}
              </Button>
            ) : (
              <Button
                size="lg"
                variant="secondary"
                className="h-14 flex-1 text-base"
                onClick={() => {
                  stageRef.current?.video()?.pause();
                  setStatus("paused");
                }}
              >
                <Pause /> Түр зогсоох
              </Button>
            )}
            <Button
              size="lg"
              variant="outline"
              className="h-14 px-6 text-base"
              disabled={status === "idle"}
              onClick={() => void finish()}
            >
              <Square /> Дуусгах
            </Button>
          </div>
        ) : (
          <div className="rounded-2xl border bg-card p-5 shadow-soft">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Тооллогын дүн</h2>
              <span className="rounded-full bg-secondary px-3 py-0.5 text-xs font-medium">
                {effectiveCountMethod === "gate" ? "Шугамаар тоолсон" : "Талбайгаар тоолсон"}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} минут ажиглалаа.
              {animated && " Энэ бол туршилтын мэдээлэл — бодит тооллого биш."}
            </p>
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="font-display text-5xl font-semibold tabular-nums">{final}</p>
                {(groupedSpecies.bogCount > 0 || groupedSpecies.bodCount > 0) && (
                  <div className="mt-2 flex flex-wrap gap-1.5 text-xs font-semibold">
                    <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-emerald-700 dark:text-emerald-300">
                      Бог мал: {groupedSpecies.bogCount}
                    </span>
                    <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-amber-700 dark:text-amber-300">
                      Бод мал: {groupedSpecies.bodCount}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {groupedSpecies.entries.map(([label, n]) => (
                  <span key={label} className="rounded-full bg-secondary px-3 py-1 text-sm font-medium">
                    {label}: {n}
                  </span>
                ))}
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium">Тоог гараар засах</label>
                <Input
                  type="number"
                  min={0}
                  className="mt-1.5 h-11 text-base"
                  placeholder={String(activeTotal)}
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-sm font-medium">Тэмдэглэл</label>
                <Input
                  className="mt-1.5 h-11 text-sm"
                  placeholder="Хашааны гарах хаалга, оройн тооллого..."
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            {!animated && (
              <div className="mt-4">
                {savedId ? (
                  <div className="flex items-center justify-between rounded-xl bg-emerald-500/15 px-4 py-3 text-sm font-medium text-emerald-800 dark:text-emerald-200">
                    <span className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4" /> Бүртгэл амжилттай хадгалагдлаа!
                    </span>
                    <Link to="/account" className="underline">
                      Миний бүртгэл →
                    </Link>
                  </div>
                ) : user ? (
                  <Button
                    size="lg"
                    className="h-12 w-full"
                    disabled={saving || final <= 0}
                    onClick={handleSaveRecord}
                  >
                    {saving ? <Loader2 className="animate-spin" /> : <Save />}
                    Бүртгэлд хадгалах
                  </Button>
                ) : (
                  <Link
                    to="/auth"
                    className="flex h-11 w-full items-center justify-center rounded-xl border bg-secondary/50 text-sm font-medium hover:bg-secondary"
                  >
                    Хадгалахын тулд нэвтрэх →
                  </Link>
                )}
              </div>
            )}

            <Button
              size="lg"
              variant={animated || savedId ? "default" : "outline"}
              className="mt-3 h-12 w-full"
              onClick={() => {
                setStatus("idle");
                resetAllCounters();
              }}
            >
              <RotateCcw /> Шинэ тооллого
            </Button>

            {!animated && (
              <div className="mt-4">
                <HerdReIdPanel
                  userId={user?.id ?? null}
                  sourceElement={stageRef.current?.frameElement() ?? null}
                  detections={dets.primary}
                  currentAnimals={groupedSpecies.entries.map(([species, count]) => ({ species, count }))}
                />
              </div>
            )}
          </div>
        )}

        {status !== "completed" && (
          <div className="rounded-2xl bg-forest p-5 text-stage-foreground shadow-soft">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-sm opacity-75">
                  {effectiveCountMethod === "gate" ? "Шугамаар өнгөрсөн мал" : "Тооцоолсон нийт тоо"}
                </p>
                <p className="font-display text-5xl font-semibold tabular-nums">{activeTotal}</p>
                {effectiveCountMethod === "gate" && (gateEstimate.forward > 0 || gateEstimate.reverse > 0) && (
                  <p className="mt-1 text-xs opacity-80">
                    Сумны дагуу (→): {gateEstimate.forward} · Эсрэг (←): {gateEstimate.reverse}
                  </p>
                )}
              </div>
              <div className="flex flex-col items-end gap-2">
                <div className="flex flex-wrap justify-end gap-2">
                  {groupedSpecies.entries.map(([label, n]) => (
                    <span key={label} className="rounded-full bg-stage-foreground/15 px-3 py-1 text-sm font-medium">
                      {label} {n}
                    </span>
                  ))}
                </div>
                {(groupedSpecies.bogCount > 0 || groupedSpecies.bodCount > 0) && (
                  <p className="text-xs opacity-80">
                    Бог мал: {groupedSpecies.bogCount} · Бод мал: {groupedSpecies.bodCount}
                  </p>
                )}
              </div>
            </div>
            <p className="mt-2 text-xs opacity-70">
              {animated
                ? "Туршилтын мэдээлэл — шар шугамыг чирж эсвэл чиглэлийг сольж туршаарай"
                : effectiveCountMethod === "gate"
                  ? "Шугам давсан мал бүр нэг удаа тоологдож, ногоон (✓) хүрээтэй болно"
                  : "Талбайд харагдсан давхардалгүй малын тоо"}
            </p>
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-destructive/10 p-4 text-sm text-destructive">
            <p>{error}</p>
            {status === "failed" && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={start}>
                  <RefreshCw /> Дахин оролдох
                </Button>
                {useServer && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setEngine("browser");
                      setError(null);
                      setStatus("idle");
                    }}
                  >
                    <Cpu /> Төхөөрөмж дээр (YOLO26n) ашиглах
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {calibrating && (
          <CalibrationPanel
            snapshot={async () => (await stageRef.current?.capture()) ?? null}
            onSave={saveCalibration}
            onCancel={() => setCalibrating(false)}
          />
        )}

        <div className="rounded-2xl border bg-card shadow-soft">
          <button
            type="button"
            className="flex w-full items-center justify-between p-4 text-sm font-semibold"
            onClick={() => setAdvanced((a) => !a)}
          >
            <span className="flex items-center gap-2">
              <Settings2 className="h-4 w-4" /> Нарийн тохиргоо
            </span>
            <ChevronDown className={`h-4 w-4 transition-transform ${advanced ? "rotate-180" : ""}`} />
          </button>
          {advanced && (
            <div className="space-y-4 border-t p-4">
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium">Colab GPU серверийн хаяг (заавал биш)</label>
                  {hasUrl && (
                    <button
                      type="button"
                      onClick={checkService}
                      disabled={svcCheck === "checking"}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      {svcCheck === "checking"
                        ? "Шалгаж байна…"
                        : svcCheck === "ok"
                          ? "✓ Холбогдсон"
                          : "Холболт шалгах"}
                    </button>
                  )}
                </div>
                <Input
                  className="mt-1.5 h-11"
                  placeholder="https://xxxx.ngrok-free.dev"
                  value={url}
                  disabled={running}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Сервергүй үед «Төхөөрөмж дээр (YOLO26n)» хөдөлгүүр интернэт/Colab шаардахгүй шууд хөтөч дээр ажиллана.
                </p>
              </div>

              {mode === "camera" && devices.length > 0 && (
                <div>
                  <label className="text-sm font-medium">Хоёр дахь камер (заавал биш)</label>
                  <select
                    className="mt-1.5 h-11 w-full rounded-md border bg-background px-3 text-sm"
                    value={camB ?? ""}
                    disabled={running}
                    onChange={(e) => setCamB(e.target.value || null)}
                  >
                    <option value="">— Ашиглахгүй —</option>
                    {devices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId || "default"}>
                        {d.label || `Камер ${i + 1}`}
                      </option>
                    ))}
                  </select>
                  {camB && (
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <Button variant="outline" size="sm" disabled={running} onClick={() => setCalibrating(true)}>
                        <Crosshair /> {calibration ? "Дахин тааруулах" : "Хоёр камерыг тааруулах"}
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        {calibration ? "Тааруулсан" : "Тааруулаагүй"}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {animated && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={simDual}
                    disabled={running}
                    onChange={(e) => setSimDual(e.target.checked)}
                  />
                  Хоёр камерын жишээ (нэг мал нөгөөгийнхөө ард нуугдана)
                </label>
              )}

              {dual && sceneEstimate.fused && (
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-secondary/60 p-3 text-center text-sm">
                  <div>
                    <p className="text-lg font-semibold tabular-nums">{sceneEstimate.both}</p>
                    <p className="text-xs text-muted-foreground">Хоёуланд</p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold tabular-nums">{sceneEstimate.onlyA}</p>
                    <p className="text-xs text-muted-foreground">Зөвхөн А</p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold tabular-nums">{sceneEstimate.onlyB}</p>
                    <p className="text-xs text-muted-foreground">Зөвхөн Б</p>
                  </div>
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                Хурд: {stats.fps.toFixed(1)} кадр/с · Хариу: {Math.round(stats.latency)} мс · Одоо харагдаж буй:{" "}
                {effectiveCountMethod === "gate"
                  ? gateCounter.current.inFrame()
                  : counter.current.inFrame("primary") + (dual ? counter.current.inFrame("secondary") : 0)}
              </p>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

function ModeSelect({ onPick }: { onPick: (m: Mode) => void }) {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 md:py-16">
      <header className="mb-8 text-center">
        <p className="text-sm font-semibold uppercase tracking-widest text-accent">HerdVision</p>
        <h1 className="mt-2 text-3xl font-semibold md:text-4xl">Малаа тоолъё</h1>
        <p className="mt-2 text-muted-foreground">Камер, бичлэг эсвэл зургаар давхардалгүй тоолоорой</p>
      </header>

      <div className="grid gap-4 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => onPick("camera")}
          className="group rounded-2xl border bg-card p-6 text-left shadow-soft transition-colors hover:border-primary"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Smartphone className="h-6 w-6" />
          </span>
          <h2 className="mt-4 text-lg font-semibold">Утсаар шууд тоолох</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Камераа хашааны хаалга эсвэл малын зам руу чиглүүлж, шугамаар өнгөрөх малыг шууд тоолно.
          </p>
        </button>
        <button
          type="button"
          onClick={() => onPick("demo")}
          className="group rounded-2xl border bg-card p-6 text-left shadow-soft transition-colors hover:border-primary"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent/20 text-accent-foreground">
            <Clapperboard className="h-6 w-6" />
          </span>
          <h2 className="mt-4 text-lg font-semibold">Бичлэгээс тоолох</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Утсан дээрх сүргийн бичлэгээ оруулж эсвэл хөдөлгөөнт жишээгээр шугамын тооллогыг шалгана.
          </p>
        </button>
      </div>

      <p className="mt-8 text-center text-sm">
        <Link to="/photo" className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
          <ImagePlus className="h-4 w-4" /> Эсвэл зураг дээр тоолох (100+ өтгөн сүрэг)
        </Link>
      </p>
    </main>
  );
}

function DemoTab({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: typeof Clapperboard;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-1 items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors ${
        active ? "border-primary bg-primary/5 text-primary" : "bg-card text-muted-foreground"
      }`}
    >
      <Icon className="h-4 w-4" /> {label}
    </button>
  );
}
