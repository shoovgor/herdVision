import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { CameraOff, Check, FlaskConical, SwitchCamera } from "lucide-react";
import { SPECIES_LABEL } from "@/lib/vision/constants";
import { gateMidpoint, gateNormal, type GateCrossingEvent, type GateLine } from "@/lib/vision/gateCounter";
import { captureFrame, type VideoSource } from "@/lib/vision/sources";
import type { SimulatedWorld } from "@/lib/vision/client";
import type { CameraRole, Detection, Species } from "@/lib/vision/types";

export interface ObservationStageHandle {
  capture(): Promise<Blob | null>;
  video(): HTMLVideoElement | null;
  frameElement(): HTMLVideoElement | HTMLCanvasElement | null;
}

interface Props {
  title: string;
  /** Camera or video file input. Null when the animated demo scene is shown instead. */
  source: VideoSource | null;
  detections: Detection[];
  connected: boolean;
  /** Animated demonstration herd (drawn on canvas). Clearly labeled as demo data. */
  demoWorld?: SimulatedWorld | null;
  demoCamera?: CameraRole;
  onFlipCamera?: (() => void) | undefined;
  /** Interactive virtual gate line (normalized 0..1). When set, renders draggable handles and crossing pulses. */
  gate?: GateLine | null | undefined;
  onGateChange?: ((next: GateLine) => void) | undefined;
  recentCrossings?: GateCrossingEvent[] | undefined;
  countedTrackIds?: ReadonlySet<number> | undefined;
  mergeBogMal?: boolean | undefined;
}

function stageSpeciesLabel(species: Species, mergeBog: boolean): string {
  if (mergeBog && (species === "sheep" || species === "goat")) {
    return "Бог мал";
  }
  return SPECIES_LABEL[species];
}

const STAGE_SPECIES_COLORS: Record<Species, { border: string; badge: string }> = {
  sheep: { border: "border-emerald-400", badge: "bg-emerald-600 text-white" },
  goat: { border: "border-violet-400", badge: "bg-violet-600 text-white" },
  horse: { border: "border-amber-400", badge: "bg-amber-500 text-slate-950" },
  cattle: { border: "border-sky-400", badge: "bg-sky-500 text-white" },
  camel: { border: "border-rose-400", badge: "bg-rose-500 text-white" },
};

export const ObservationStage = forwardRef<ObservationStageHandle, Props>(function ObservationStage(
  {
    title,
    source,
    detections,
    connected,
    demoWorld,
    demoCamera = "primary",
    onFlipCamera,
    gate,
    onGateChange,
    recentCrossings = [],
    countedTrackIds,
    mergeBogMal = false,
  },
  ref,
) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [availBounds, setAvailBounds] = useState({ w: 720, maxH: 560 });
  const [draggingHandle, setDraggingHandle] = useState<"a" | "b" | null>(null);
  const [stageSize, setStageSize] = useState({ w: 720, h: 405 });

  useEffect(() => {
    const outer = wrapperRef.current;
    if (!outer) return;
    const syncOuter = () => {
      const rect = outer.getBoundingClientRect();
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;
      if (rect.width > 0) {
        setAvailBounds({
          w: Math.floor(rect.width),
          maxH: Math.max(280, Math.min(680, Math.floor(vh * 0.68))),
        });
      }
    };
    syncOuter();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncOuter) : null;
    ro?.observe(outer);
    if (typeof window !== "undefined") window.addEventListener("resize", syncOuter);
    return () => {
      ro?.disconnect();
      if (typeof window !== "undefined") window.removeEventListener("resize", syncOuter);
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    setVideoDims(null);
    if (!source || !v) return;
    const updateDims = () => {
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        setVideoDims((prev) =>
          prev && prev.w === v.videoWidth && prev.h === v.videoHeight
            ? prev
            : { w: v.videoWidth, h: v.videoHeight },
        );
      }
    };
    v.addEventListener("loadedmetadata", updateDims);
    v.addEventListener("loadeddata", updateDims);
    v.addEventListener("playing", updateDims);
    v.addEventListener("resize", updateDims);
    source.attach(v).then(updateDims).catch(() => {});
    if (v.readyState >= 1) updateDims();
    return () => {
      v.removeEventListener("loadedmetadata", updateDims);
      v.removeEventListener("loadeddata", updateDims);
      v.removeEventListener("playing", updateDims);
      v.removeEventListener("resize", updateDims);
      source.detach();
      v.srcObject = null;
      v.removeAttribute("src");
    };
  }, [source]);

  // Animate the demo herd; the counting loop only reads views, the stage owns stepping.
  useEffect(() => {
    if (!demoWorld) return;
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const dpr = window.devicePixelRatio || 1;
      const w = (c.width = Math.round(c.clientWidth * dpr));
      const h = (c.height = Math.round(c.clientHeight * dpr));
      demoWorld.step(dt);
      demoWorld.draw(ctx, w, h, demoCamera);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [demoWorld, demoCamera]);

  useImperativeHandle(ref, () => ({
    capture() {
      if (demoWorld && canvasRef.current) {
        const c = canvasRef.current;
        return new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.7));
      }
      return captureFrame(videoRef.current);
    },
    video: () => videoRef.current,
    frameElement: () => (demoWorld ? canvasRef.current : videoRef.current),
  }));

  const handlePointerMove = (which: "a" | "b", e: React.PointerEvent<HTMLButtonElement>) => {
    if (draggingHandle !== which || !gate || !onGateChange || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0.03, Math.min(0.97, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.04, Math.min(0.96, (e.clientY - rect.top) / rect.height));
    const other = which === "a" ? gate.b : gate.a;
    if (Math.hypot(nx - other[0], ny - other[1]) < 0.12) return;
    onGateChange(which === "a" ? { a: [nx, ny], b: gate.b } : { a: gate.a, b: [nx, ny] });
  };

  const nowMs = Date.now();
  const hasRecentFlash = recentCrossings.some((ev) => ev.direction === 1 && nowMs - ev.timestamp < 420);

  // Compute gate arrow geometry in percentage / 0..1000 SVG space so arrowheads stay crisp and proportional
  const gateGeom = gate
    ? (() => {
        const [mx, my] = gateMidpoint(gate);
        const [nx, ny] = gateNormal(gate);
        const tipX = mx + nx * 0.075;
        const tipY = my + ny * 0.075;
        const wingBackX = mx + nx * 0.042;
        const wingBackY = my + ny * 0.042;
        const perpX = -ny * 0.022;
        const perpY = nx * 0.022;
        return {
          mx,
          my,
          tipX,
          tipY,
          leftX: wingBackX + perpX,
          leftY: wingBackY + perpY,
          rightX: wingBackX - perpX,
          rightY: wingBackY - perpY,
        };
      })()
    : null;

  // Compute exact pixel-fitted dimensions so portrait (9:16), square, and landscape (16:9) videos NEVER stretch
  const fittedStageStyle = (() => {
    if (demoWorld || !source || !videoDims || availBounds.w <= 0) return undefined;
    const scale = Math.min(availBounds.w / videoDims.w, availBounds.maxH / videoDims.h);
    const exactW = Math.max(160, Math.round(videoDims.w * scale));
    const exactH = Math.max(160, Math.round(videoDims.h * scale));
    return { width: `${exactW}px`, height: `${exactH}px` };
  })();
  const uiScale = Math.max(0.76, Math.min(1.28, stageSize.w / 720));

  return (
    <div
      ref={wrapperRef}
      className="flex w-full items-center justify-center rounded-xl bg-forest/95 shadow-soft sm:rounded-2xl"
    >
      <div
        ref={containerRef}
        className={`relative mx-auto overflow-hidden rounded-xl bg-forest text-stage-foreground sm:rounded-2xl ${
          fittedStageStyle ? "" : "aspect-video w-full"
        }`}
        style={fittedStageStyle}
      >
        {demoWorld ? (
          <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
        ) : source ? (
          <video
            ref={videoRef}
            muted
            playsInline
            className={`absolute inset-0 h-full w-full ${fittedStageStyle ? "object-contain" : "object-cover"}`}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 opacity-60">
            <CameraOff className="h-8 w-8" />
            <span className="text-sm">Камер асаагаагүй байна</span>
          </div>
        )}

      {/* Masks + Virtual Gate Line SVG */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none">
        {detections
          .filter((d) => d.mask?.length)
          .map((d, i) => (
            <polygon
              key={`m${d.trackId ?? i}`}
              points={d.mask!.map(([x, y]) => `${x},${y}`).join(" ")}
              className="fill-accent/25 stroke-accent"
              strokeWidth={0.003}
            />
          ))}

        {gate && gateGeom && (
          <g>
            {/* Dark backdrop stroke for contrast on snow/white wool */}
            <line
              x1={gate.a[0]}
              y1={gate.a[1]}
              x2={gate.b[0]}
              y2={gate.b[1]}
              stroke="rgba(0,0,0,0.55)"
              strokeWidth={hasRecentFlash ? 0.014 : 0.009}
              strokeLinecap="round"
            />
            {/* Main glowing gate line */}
            <line
              x1={gate.a[0]}
              y1={gate.a[1]}
              x2={gate.b[0]}
              y2={gate.b[1]}
              stroke={hasRecentFlash ? "#34d399" : "#fbbf24"}
              strokeWidth={hasRecentFlash ? 0.008 : 0.005}
              strokeDasharray="0.022 0.014"
              strokeLinecap="round"
            />
            {/* Direction arrow shaft & head */}
            <line
              x1={gateGeom.mx}
              y1={gateGeom.my}
              x2={gateGeom.tipX}
              y2={gateGeom.tipY}
              stroke="rgba(0,0,0,0.55)"
              strokeWidth={0.009}
              strokeLinecap="round"
            />
            <line
              x1={gateGeom.mx}
              y1={gateGeom.my}
              x2={gateGeom.tipX}
              y2={gateGeom.tipY}
              stroke={hasRecentFlash ? "#34d399" : "#fbbf24"}
              strokeWidth={0.005}
              strokeLinecap="round"
            />
            <polygon
              points={`${gateGeom.tipX},${gateGeom.tipY} ${gateGeom.leftX},${gateGeom.leftY} ${gateGeom.rightX},${gateGeom.rightY}`}
              fill={hasRecentFlash ? "#34d399" : "#fbbf24"}
              stroke="rgba(0,0,0,0.45)"
              strokeWidth={0.002}
            />
          </g>
        )}
      </svg>

      {/* Scale-responsive bounding boxes & anti-collision ID badges */}
      {detections.map((d, i) => {
        const [x1, y1, x2, y2] = d.bbox;
        const bw = Math.max(0, x2 - x1);
        const bh = Math.max(0, y2 - y1);
        const boxPxW = bw * stageSize.w;
        const boxPxH = bh * stageSize.h;
        const minSidePx = Math.min(boxPxW, boxPxH);
        const isCounted = d.trackId != null && (countedTrackIds?.has(d.trackId) ?? false);
        const isMicro = minSidePx < 30 || detections.length >= 20;
        const isCompact = !isMicro && (minSidePx < 62 || detections.length >= 10);
        const colorKey: Species = mergeBogMal && d.species === "goat" ? "sheep" : d.species;
        const palette = STAGE_SPECIES_COLORS[colorKey];

        // Place micro/compact badge below box when a close left neighbor sits at the same top row
        const crowdedTopLeft =
          (isMicro || isCompact) &&
          y1 < 0.88 &&
          detections.some((other, j) => {
            if (j === i) return false;
            const dxPx = (x1 - other.bbox[0]) * stageSize.w;
            const dyPx = Math.abs(y1 - other.bbox[1]) * stageSize.h;
            return dxPx > 2 && dxPx < 30 && dyPx < 14;
          });
        const placeBelow = y1 < 0.045 || crowdedTopLeft;

        return (
          <div
            key={d.trackId ?? `n${i}`}
            className={`pointer-events-none absolute transition-all duration-100 ease-linear ${
              isMicro
                ? "rounded-[2px] border"
                : isCompact
                  ? "rounded-xs border-[1.5px]"
                  : "rounded-md border-2"
            } ${
              isCounted ? "border-emerald-300 bg-emerald-400/15" : palette.border
            } ${d.occluded ? "border-dashed opacity-80" : ""}`}
            style={{
              left: `${x1 * 100}%`,
              top: `${y1 * 100}%`,
              width: `${bw * 100}%`,
              height: `${bh * 100}%`,
            }}
          >
            {isMicro ? (
              <span
                style={{
                  fontSize: `${Math.round(8.5 * uiScale * 2) / 2}px`,
                  lineHeight: 1.2,
                  ...(placeBelow ? { top: "calc(100% + 1px)" } : { bottom: "calc(100% + 1px)" }),
                }}
                className={`absolute left-0 inline-flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0 font-bold shadow-xs ${
                  isCounted ? "bg-emerald-500 text-white" : palette.badge
                }`}
              >
                {isCounted && <Check className="h-2 w-2 stroke-[3]" />}
                #{d.globalId ?? d.trackId ?? i + 1}
              </span>
            ) : isCompact ? (
              <span
                style={{
                  fontSize: `${Math.round(9.5 * uiScale * 2) / 2}px`,
                  lineHeight: 1.25,
                  ...(placeBelow ? { top: "calc(100% + 2px)" } : { bottom: "calc(100% + 2px)" }),
                }}
                className={`absolute left-0 inline-flex items-center gap-0.5 whitespace-nowrap rounded-xs px-1.5 py-0 font-bold shadow-xs ${
                  isCounted ? "bg-emerald-500 text-white" : palette.badge
                }`}
              >
                {isCounted && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                #{d.globalId ?? d.trackId ?? i + 1}
                {boxPxW >= 54 ? ` ${stageSpeciesLabel(d.species, mergeBogMal)}` : ""}
              </span>
            ) : (
              <span
                style={{
                  fontSize: `${Math.round(11 * uiScale * 2) / 2}px`,
                  ...(placeBelow ? { top: "calc(100% + 2px)" } : { bottom: "calc(100% + 2px)" }),
                }}
                className={`absolute left-0 inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-semibold shadow-sm ${
                  isCounted ? "bg-emerald-500 text-white" : palette.badge
                }`}
              >
                {isCounted && <Check className="h-3 w-3 stroke-[3]" />}
                #{d.globalId ?? d.trackId ?? "?"} {stageSpeciesLabel(d.species, mergeBogMal)} ·{" "}
                {Math.round(d.confidence * 100)}%{d.occluded ? " · далд" : ""}
              </span>
            )}
          </div>
        );
      })}

      {/* Floating +1/-1 crossing pulse badges */}
      {recentCrossings.map((ev) => (
        <div
          key={ev.id}
          className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 animate-bounce rounded-full px-2.5 py-1 text-xs font-bold shadow-md ${
            ev.direction === 1 ? "bg-emerald-500 text-white" : "bg-amber-500 text-slate-950"
          }`}
          style={{ left: `${ev.point[0] * 100}%`, top: `${ev.point[1] * 100}%` }}
        >
          {ev.direction === 1 ? "+1" : "−1"} {stageSpeciesLabel(ev.species, mergeBogMal)}
        </div>
      ))}

      {/* Draggable Gate Line Endpoints A & B */}
      {gate && onGateChange && (
        <>
          {(["a", "b"] as const).map((which) => {
            const pt = gate[which];
            return (
              <button
                key={which}
                type="button"
                aria-label={which === "a" ? "Шугамын эхлэл цэг" : "Шугамын төгсгөл цэг"}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingHandle(which);
                }}
                onPointerMove={(e) => handlePointerMove(which, e)}
                onPointerUp={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                  setDraggingHandle(null);
                }}
                onPointerCancel={() => setDraggingHandle(null)}
                className="absolute z-20 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full active:cursor-grabbing sm:h-8 sm:w-8"
                style={{ left: `${pt[0] * 100}%`, top: `${pt[1] * 100}%` }}
              >
                <span
                  className={`h-3.5 w-3.5 rounded-full border-2 border-slate-950 shadow-md transition-transform sm:h-4 sm:w-4 ${
                    draggingHandle === which ? "scale-125 bg-emerald-400" : "bg-amber-400"
                  }`}
                />
              </button>
            );
          })}
        </>
      )}

      <div className="pointer-events-none absolute left-2.5 top-2.5 flex max-w-[65%] items-center gap-2 rounded-full bg-stage/75 px-2.5 py-1 text-[11px] font-medium backdrop-blur-xs sm:left-3 sm:top-3 sm:px-3 sm:text-xs">
        <span className={`h-2 w-2 shrink-0 rounded-full ${connected ? "bg-success animate-pulse" : "bg-muted-foreground"}`} />
        <span className="truncate">{title}</span>
      </div>

      {demoWorld && (
        <div className="pointer-events-none absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-warning/90 px-2.5 py-1 text-[11px] font-semibold text-accent-foreground sm:right-3 sm:top-3 sm:gap-1.5 sm:px-3 sm:text-xs">
          <FlaskConical className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" />
          <span className="hidden min-[420px]:inline">Туршилтын мэдээлэл</span>
          <span className="min-[420px]:hidden">Жишээ</span>
        </div>
      )}

        {onFlipCamera && (
          <button
            type="button"
            onClick={onFlipCamera}
            aria-label="Камер солих"
            className="absolute bottom-3 right-3 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-stage/75 transition-colors hover:bg-stage"
          >
            <SwitchCamera className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
});
