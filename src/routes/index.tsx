import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, Clapperboard, Crosshair, ImagePlus, Loader2, Pause, Play,
  RefreshCw, RotateCcw, Settings2, Smartphone, Square, Upload, Wifi, WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CameraFeed, type CameraFeedHandle } from "@/components/monitoring/CameraFeed";
import { ObservationStage, type ObservationStageHandle } from "@/components/monitoring/ObservationStage";
import { CalibrationPanel } from "@/components/monitoring/CalibrationPanel";
import { HerdCounter } from "@/lib/vision/counter";
import { HttpInferenceClient, SIM_CALIBRATION, SimulatedWorld } from "@/lib/vision/client";
import { FusionTracker, type Calibration } from "@/lib/vision/fusion";
import { CameraSource, VideoFileSource, type VideoSource } from "@/lib/vision/sources";
import { SPECIES_LABEL, STORAGE_KEYS, VISION } from "@/lib/vision/constants";
import type { CameraRole, Detection, FrameResult, SessionStatus } from "@/lib/vision/types";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Мал тоолох — HerdVision" },
      { name: "description", content: "Утасныхаа камераар эсвэл бичлэг дээр малаа тоолж, давхардалгүй нийт тоог хараарай." },
      { property: "og:title", content: "Мал тоолох — HerdVision" },
      { property: "og:description", content: "Утасныхаа камераар эсвэл бичлэг дээр малаа тоолж, давхардалгүй нийт тоог хараарай." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: LiveCounting,
});

const STATUS: Record<SessionStatus, { label: string; tone: string }> = {
  idle: { label: "Бэлэн", tone: "bg-muted text-muted-foreground" },
  processing: { label: "Холбогдож байна…", tone: "bg-secondary text-secondary-foreground" },
  counting: { label: "Тоолж байна", tone: "bg-success/15 text-success" },
  uncertain: { label: "Түр эргэлзээтэй", tone: "bg-warning/20 text-accent-foreground" },
  paused: { label: "Түр зогссон", tone: "bg-secondary text-secondary-foreground" },
  completed: { label: "Дууссан", tone: "bg-primary text-primary-foreground" },
  failed: { label: "Алдаа гарлаа", tone: "bg-destructive/15 text-destructive" },
};

type Mode = "camera" | "demo";
type DemoKind = "animated" | "upload";
type ServiceCheck = "none" | "checking" | "ok" | "down";

function LiveCounting() {
  const [mode, setMode] = useState<Mode | null>(null);
  const [demoKind, setDemoKind] = useState<DemoKind>("animated");
  const [file, setFile] = useState<File | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [cameraOn, setCameraOn] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camB, setCamB] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<SessionStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [dets, setDets] = useState<Record<CameraRole, Detection[]>>({ primary: [], secondary: [] });
  const [stats, setStats] = useState({ fps: 0, latency: 0 });
  const [tick, setTick] = useState(0);
  const [manual, setManual] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [simDual, setSimDual] = useState(false);
  const [calibration, setCalibration] = useState<Calibration | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [svcCheck, setSvcCheck] = useState<ServiceCheck>("none");

  const counter = useRef(new HerdCounter());
  const [world] = useState(() => new SimulatedWorld());
  const stageRef = useRef<ObservationStageHandle>(null);
  const secondaryRef = useRef<CameraFeedHandle>(null);

  const live = !!url.trim();
  const animated = mode === "demo" && demoKind === "animated";
  const dual = animated ? simDual : !!camB;
  /** Simulated cameras have a known layout; real cameras need the herder's 4-point setup. */
  const activeCal = mode === "camera" && live ? calibration : SIM_CALIBRATION;
  const running = status === "counting" || status === "uncertain" || status === "processing";
  /** Uploaded videos only produce detections when the inference service is connected. */
  const canCount = live || animated;

  const source = useMemo<VideoSource | null>(() => {
    if (mode === "camera" && cameraOn) return new CameraSource(facing);
    if (mode === "demo" && demoKind === "upload" && file) return new VideoFileSource(file);
    return null;
  }, [mode, cameraOn, facing, demoKind, file]);

  useEffect(() => {
    setUrl(localStorage.getItem(STORAGE_KEYS.inferenceUrl) ?? "");
    try {
      const c = localStorage.getItem(STORAGE_KEYS.calibration);
      if (c) setCalibration(JSON.parse(c));
    } catch { /* ignore corrupt calibration */ }
  }, []);

  // Session clock
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [running]);

  /** Ping the YOLO service /health endpoint without triggering unnecessary CORS preflights on Cloudflare tunnels. */
  const checkService = async () => {
    const u = url.trim();
    if (!u) { setSvcCheck("none"); return; }
    setSvcCheck("checking");
    const res = await new HttpInferenceClient(u).checkHealth();
    setSvcCheck(res.ok ? "ok" : "down");
  };

  // Re-check the service shortly after the address changes.
  useEffect(() => {
    if (!live) { setSvcCheck("none"); return; }
    const t = setTimeout(checkService, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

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
    } catch {
      setError("Камерт хандах зөвшөөрөл олгогдсонгүй. Хөтчийн тохиргооноос зөвшөөрнө үү.");
    }
  };

  // Counting loop — the same pipeline for camera, uploaded video and demo scene.
  useEffect(() => {
    if (!running || !canCount) return;
    const http = live ? new HttpInferenceClient(url.trim()) : null;
    let fusion: FusionTracker | null = null;
    try { fusion = dual && activeCal ? new FusionTracker(activeCal) : null; } catch { fusion = null; }
    const grab = async () => (await stageRef.current?.capture()) ?? null;
    const grabB = async () => (await secondaryRef.current?.capture()) ?? null;
    const next = async (): Promise<FrameResult[]> => {
      const now = Date.now();
      if (http) {
        return dual
          ? http.detectPair(await grab(), await grabB(), now, activeCal)
          : [await http.detect("primary", await grab(), now)];
      }
      // Animated demo herd (the stage advances the world; here we only read views).
      if (!dual) return [world.view("primary", now, false)];
      return [world.view("primary", now), world.view("secondary", now)];
    };
    let stop = false, errors = 0, frames = 0, t0 = performance.now();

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
          results.forEach((res) => counter.current.ingest(res));
          setDets((p) => ({ ...p, ...Object.fromEntries(results.map((r) => [r.camera, r.detections])) }));
          frames++;
          const el = (performance.now() - t0) / 1000;
          setStats({ fps: frames / el, latency: results.reduce((s, r) => s + r.latencyMs, 0) / results.length });
          if (el > 3) { frames = 0; t0 = performance.now(); }
          const e = counter.current.estimate();
          setStatus(e.total && (e.avgConf < VISION.UNCERTAIN_CONFIDENCE || e.disagreement > 0.3) ? "uncertain" : "counting");
          setTick((t) => t + 1);
        } catch (err) {
          if (++errors >= VISION.MAX_CONSECUTIVE_ERRORS) {
            setError(err instanceof Error && err.message === "no-frame"
              ? "Дүрс ирэхгүй байна. Камераа шалгана уу."
              : "Тоолох үйлчилгээтэй холбогдож чадсангүй. Хаягаа шалгаад, Colab ажиллаж байгаа эсэхийг нягтална уу.");
            setStatus("failed");
            break;
          }
        }
        await new Promise((r) => setTimeout(r, Math.max(0, VISION.FRAME_INTERVAL_MS - (performance.now() - start))));
      }
    };
    loop();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, canCount, url, dual, activeCal, animated]);

  const estimate = useMemo(() => counter.current.estimate(), [tick]);

  const start = async () => {
    setError(null);
    localStorage.setItem(STORAGE_KEYS.inferenceUrl, url.trim());
    if (status !== "paused") {
      counter.current.reset();
      world.reset();
      setManual("");
      setDets({ primary: [], secondary: [] });
      setElapsed(0);
    }
    if (mode === "camera" && !cameraOn) await enableCamera();
    const v = stageRef.current?.video();
    if (mode === "demo" && v) v.play().catch(() => {});
    if (canCount) setStatus("processing");
  };

  const finish = () => {
    stageRef.current?.video()?.pause();
    setStatus("completed");
  };

  const backToModes = () => {
    setStatus("idle");
    setMode(null);
    setError(null);
    setDets({ primary: [], secondary: [] });
    counter.current.reset();
  };

  const final = manual !== "" ? Number(manual) : estimate.total;

  if (!mode) return <ModeSelect onPick={setMode} />;

  return (
    <main className="mx-auto max-w-3xl px-4 py-5 md:py-8">
      <header className="mb-4 flex items-center justify-between gap-3">
        <button type="button" onClick={backToModes} className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Буцах
        </button>
        <span className={`rounded-full px-4 py-1.5 text-sm font-semibold ${STATUS[status].tone}`}>{STATUS[status].label}</span>
      </header>

      {mode === "demo" && (
        <div className="mb-3 flex gap-2">
          <DemoTab active={animated} onClick={() => setDemoKind("animated")} icon={Clapperboard} label="Хөдөлгөөнт жишээ" />
          <label className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors ${demoKind === "upload" ? "border-primary bg-primary/5 text-primary" : "bg-card text-muted-foreground"}`}>
            <Upload className="h-4 w-4" /> {file ? file.name.slice(0, 18) : "Өөрийн бичлэг"}
            <input type="file" accept="video/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setDemoKind("upload"); } }} />
          </label>
        </div>
      )}

      <section className="space-y-4">
        <div className={`grid gap-4 ${dual ? "md:grid-cols-2" : ""}`}>
          <ObservationStage
            ref={stageRef}
            title={mode === "camera" ? "Утасны камер" : "Жишээ бичлэг"}
            source={source}
            demoWorld={animated ? world : null}
            detections={dets.primary}
            connected={running}
            onFlipCamera={mode === "camera" && cameraOn ? () => setFacing((f) => (f === "environment" ? "user" : "environment")) : undefined}
          />
          {dual && animated && (
            <ObservationStage title="Камер Б · туслах" source={null} demoWorld={world} demoCamera="secondary" detections={dets.secondary} connected={running} />
          )}
          {dual && !animated && (
            <CameraFeed ref={secondaryRef} title="Камер Б · туслах" deviceId={camB} detections={dets.secondary} connected={running} />
          )}
        </div>

        {mode === "camera" && !cameraOn && (
          <Button size="lg" className="h-14 w-full text-base" onClick={enableCamera}>
            <Smartphone /> Камер асаах
          </Button>
        )}
        {mode === "camera" && cameraOn && (
          <p className="text-center text-sm text-muted-foreground">Утсаа мал руу чиглүүлж, тогтмол барина уу. Баруун доод товшлуураар урд/арын камер солино.</p>
        )}

        {mode === "demo" && demoKind === "upload" && (
          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" size="sm" onClick={() => { const v = stageRef.current?.video(); if (v) v.paused ? v.play() : v.pause(); }}>
              <Play /> / <Pause /> Тоглуулах
            </Button>
            <Button variant="outline" size="sm" onClick={() => { const v = stageRef.current?.video(); if (v) { v.currentTime = 0; v.play(); } }}>
              <RotateCcw /> Эхнээс
            </Button>
          </div>
        )}
        {mode === "demo" && demoKind === "upload" && (
          <div className="rounded-2xl border bg-card p-4 shadow-soft">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                {svcCheck === "ok" ? (
                  <Wifi className="h-4 w-4 text-success" />
                ) : svcCheck === "checking" ? (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                ) : (
                  <WifiOff className="h-4 w-4 text-destructive" />
                )}
                Тоолох үйлчилгээ (YOLO)
              </div>
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${
                svcCheck === "ok" ? "bg-success/15 text-success"
                : svcCheck === "checking" ? "bg-secondary text-secondary-foreground"
                : "bg-destructive/15 text-destructive"
              }`}>
                {svcCheck === "ok" ? "Холбогдсон" : svcCheck === "checking" ? "Шалгаж байна…" : live ? "Холбогдсонгүй" : "Хаяг оруулаагүй"}
              </span>
            </div>

            {svcCheck === "ok" ? (
              <p className="mt-2 text-sm text-muted-foreground">Үйлчилгээ бэлэн байна. «Эхлүүлэх» дарж бичлэг дээр илрүүлэлт хийгээрэй.</p>
            ) : (
              <div className="mt-3 space-y-2 text-sm text-muted-foreground">
                <p>Бичлэг дээр илрүүлэлт хийхийн тулд YOLO үйлчилгээ (Colab + ngrok) ажиллаж байгаа хэрэгтэй:</p>
                <ol className="list-decimal space-y-1 pl-5">
                  <li>Colab дээрх vision-service ажиллаж байгаа эсэхийг шалгана уу.</li>
                  <li>ngrok хаягийг доорх «Нарийн тохиргоо» хэсэгт оруулна уу.</li>
                  <li>«Дахин шалгах» дарж холболтыг баталгаажуулна уу.</li>
                </ol>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button variant="outline" size="sm" onClick={checkService} disabled={!live || svcCheck === "checking"}>
                    <RefreshCw /> Дахин шалгах
                  </Button>
                  {!live && (
                    <Button variant="ghost" size="sm" onClick={() => setAdvanced(true)}>
                      <Settings2 /> Хаяг оруулах
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {status !== "completed" ? (
          <div className="flex gap-3">
            {!running ? (
              <Button size="lg" className="h-14 flex-1 text-base" onClick={start} disabled={mode === "camera" ? false : !canCount && demoKind === "upload"}>
                <Play /> {status === "paused" ? "Үргэлжлүүлэх" : "Эхлүүлэх"}
              </Button>
            ) : (
              <Button size="lg" variant="secondary" className="h-14 flex-1 text-base" onClick={() => setStatus("paused")}>
                <Pause /> Түр зогсоох
              </Button>
            )}
            <Button size="lg" variant="outline" className="h-14 px-6 text-base" disabled={status === "idle"} onClick={finish}>
              <Square /> Дуусгах
            </Button>
          </div>
        ) : (
          <div className="rounded-2xl border bg-card p-5 shadow-soft">
            <h2 className="text-base font-semibold">Тооллогын дүн</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} минут ажиглалаа.
              {animated && " Энэ бол туршилтын мэдээлэл — бодит тооллого биш."}
            </p>
            <div className="mt-3 flex items-end justify-between gap-3">
              <p className="font-display text-5xl font-semibold tabular-nums">{final}</p>
              <div className="flex flex-wrap justify-end gap-2">
                {Object.entries(estimate.bySpecies).map(([s, n]) => (
                  <span key={s} className="rounded-full bg-secondary px-3 py-1 text-sm">{SPECIES_LABEL[s as keyof typeof SPECIES_LABEL]} {n}</span>
                ))}
              </div>
            </div>
            <label className="mt-4 block text-sm font-medium">Тоог гараар засах</label>
            <Input type="number" min={0} className="mt-1.5 h-12 text-lg" placeholder={String(estimate.total)} value={manual} onChange={(e) => setManual(e.target.value)} />
            <Button size="lg" className="mt-4 h-12 w-full" onClick={() => { setStatus("idle"); setManual(""); }}>
              <RotateCcw /> Шинэ тооллого
            </Button>
          </div>
        )}

        {status !== "completed" && (
          <div className="rounded-2xl bg-forest p-5 text-stage-foreground shadow-soft">
            <div className="flex items-end justify-between gap-3">
              <div>
                <p className="text-sm opacity-75">Тооцоолсон нийт тоо</p>
                <p className="font-display text-5xl font-semibold tabular-nums">{estimate.total}</p>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {Object.entries(estimate.bySpecies).map(([s, n]) => (
                  <span key={s} className="rounded-full bg-stage-foreground/10 px-3 py-1 text-sm">{SPECIES_LABEL[s as keyof typeof SPECIES_LABEL]} {n}</span>
                ))}
              </div>
            </div>
            <p className="mt-2 text-xs opacity-70">
              {animated ? "Туршилтын мэдээлэл — бодит мал биш" : "Ойролцоо тоо — бүх мал камерт харагдсан эсэхийг шалгана уу"}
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
                {live && (
                  <Button variant="ghost" size="sm" onClick={checkService} disabled={svcCheck === "checking"}>
                    <Wifi /> Үйлчилгээ шалгах
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {calibrating && <CalibrationPanel snapshot={async () => (await stageRef.current?.capture()) ?? null} onSave={saveCalibration} onCancel={() => setCalibrating(false)} />}

        <div className="rounded-2xl border bg-card shadow-soft">
          <button type="button" className="flex w-full items-center justify-between p-4 text-sm font-semibold" onClick={() => setAdvanced((a) => !a)}>
            <span className="flex items-center gap-2"><Settings2 className="h-4 w-4" /> Нарийн тохиргоо</span>
            <ChevronDown className={`h-4 w-4 transition-transform ${advanced ? "rotate-180" : ""}`} />
          </button>
          {advanced && (
            <div className="space-y-4 border-t p-4">
              <div>
                <label className="text-sm font-medium">Тоолох үйлчилгээний хаяг (Colab / ngrok)</label>
                <Input className="mt-1.5 h-12" placeholder="https://xxxx.ngrok-free.app" value={url} disabled={running} onChange={(e) => setUrl(e.target.value)} />
                <p className="mt-1.5 text-xs text-muted-foreground">Хоосон бол жишээ горимд ажиллана.</p>
              </div>

              {mode === "camera" && devices.length > 0 && (
                <div>
                  <label className="text-sm font-medium">Хоёр дахь камер (заавал биш)</label>
                  <select className="mt-1.5 h-12 w-full rounded-md border bg-background px-3" value={camB ?? ""} disabled={running} onChange={(e) => setCamB(e.target.value || null)}>
                    <option value="">— Ашиглахгүй —</option>
                    {devices.map((d, i) => <option key={d.deviceId || i} value={d.deviceId || "default"}>{d.label || `Камер ${i + 1}`}</option>)}
                  </select>
                  {camB && live && (
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <Button variant="outline" disabled={running} onClick={() => setCalibrating(true)}><Crosshair /> {calibration ? "Дахин тааруулах" : "Хоёр камерыг тааруулах"}</Button>
                      <span className="text-xs text-muted-foreground">{calibration ? "Тааруулсан" : "Тааруулаагүй"}</span>
                    </div>
                  )}
                </div>
              )}

              {animated && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4" checked={simDual} disabled={running} onChange={(e) => setSimDual(e.target.checked)} />
                  Хоёр камерын жишээ (нэг мал нөгөөгийнхөө ард нуугдана)
                </label>
              )}

              {dual && estimate.fused && (
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-secondary/60 p-3 text-center text-sm">
                  <div><p className="text-lg font-semibold tabular-nums">{estimate.both}</p><p className="text-xs text-muted-foreground">Хоёуланд</p></div>
                  <div><p className="text-lg font-semibold tabular-nums">{estimate.onlyA}</p><p className="text-xs text-muted-foreground">Зөвхөн А</p></div>
                  <div><p className="text-lg font-semibold tabular-nums">{estimate.onlyB}</p><p className="text-xs text-muted-foreground">Зөвхөн Б</p></div>
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                Хурд: {stats.fps.toFixed(1)} кадр/с · Хариу: {Math.round(stats.latency)} мс · Одоо харагдаж буй: {counter.current.inFrame("primary") + (dual ? counter.current.inFrame("secondary") : 0)}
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
        <p className="mt-2 text-muted-foreground">Хэрхэн ажиглахаа сонгоно уу</p>
      </header>

      <div className="grid gap-4 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => onPick("camera")}
          className="group rounded-2xl border bg-card p-6 text-left shadow-soft transition-colors hover:border-primary"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary"><Smartphone className="h-6 w-6" /></span>
          <h2 className="mt-4 text-lg font-semibold">Утсаар ажиглах</h2>
          <p className="mt-1 text-sm text-muted-foreground">Утасныхаа камерыг мал руу чиглүүлж шууд тоолно.</p>
        </button>
        <button
          type="button"
          onClick={() => onPick("demo")}
          className="group rounded-2xl border bg-card p-6 text-left shadow-soft transition-colors hover:border-primary"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent/20 text-accent-foreground"><Clapperboard className="h-6 w-6" /></span>
          <h2 className="mt-4 text-lg font-semibold">Бичлэгээр турших</h2>
          <p className="mt-1 text-sm text-muted-foreground">Жишээ сүрэг эсвэл өөрийн бичлэг дээр туршина. Бодит тооллого биш.</p>
        </button>
      </div>

      <p className="mt-8 text-center text-sm">
        <Link to="/photo" className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
          <ImagePlus className="h-4 w-4" /> Эсвэл зураг дээр тоолох
        </Link>
      </p>
    </main>
  );
}

function DemoTab({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: typeof Clapperboard; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-1 items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors ${active ? "border-primary bg-primary/5 text-primary" : "bg-card text-muted-foreground"}`}
    >
      <Icon className="h-4 w-4" /> {label}
    </button>
  );
}
