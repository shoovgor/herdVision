import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { CameraOff, FlaskConical, SwitchCamera } from "lucide-react";
import { SPECIES_LABEL } from "@/lib/vision/constants";
import { captureFrame, type VideoSource } from "@/lib/vision/sources";
import type { SimulatedWorld } from "@/lib/vision/client";
import type { CameraRole, Detection } from "@/lib/vision/types";

export interface ObservationStageHandle {
  capture(): Promise<Blob | null>;
  video(): HTMLVideoElement | null;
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
}

export const ObservationStage = forwardRef<ObservationStageHandle, Props>(function ObservationStage(
  { title, source, detections, connected, demoWorld, demoCamera = "primary", onFlipCamera },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const v = videoRef.current;
    if (!source || !v) return;
    source.attach(v).catch(() => {});
    return () => {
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
  }));

  return (
    <div className="relative aspect-video overflow-hidden rounded-2xl bg-forest text-stage-foreground shadow-soft">
      {demoWorld ? (
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      ) : source ? (
        <video ref={videoRef} autoPlay muted playsInline className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 opacity-60">
          <CameraOff className="h-8 w-8" />
          <span className="text-sm">Камер асаагаагүй байна</span>
        </div>
      )}

      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none">
        {detections.filter((d) => d.mask?.length).map((d, i) => (
          <polygon key={`m${d.trackId ?? i}`} points={d.mask!.map(([x, y]) => `${x},${y}`).join(" ")} className="fill-accent/25 stroke-accent" strokeWidth={0.003} />
        ))}
      </svg>
      {detections.map((d, i) => {
        const [x1, y1, x2, y2] = d.bbox;
        return (
          <div
            key={d.trackId ?? `n${i}`}
            className={`absolute rounded-md border-2 border-accent transition-all duration-200 ease-linear ${d.occluded ? "border-dashed" : ""}`}
            style={{ left: `${x1 * 100}%`, top: `${y1 * 100}%`, width: `${(x2 - x1) * 100}%`, height: `${(y2 - y1) * 100}%` }}
          >
            <span className="absolute -top-6 left-0 whitespace-nowrap rounded bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-accent-foreground">
              #{d.globalId ?? d.trackId ?? "?"} {SPECIES_LABEL[d.species]} · {Math.round(d.confidence * 100)}%{d.occluded ? " · далдлагдсан" : ""}
            </span>
          </div>
        );
      })}

      <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-stage/70 px-3 py-1 text-xs font-medium">
        <span className={`h-2 w-2 rounded-full ${connected ? "bg-success animate-pulse" : "bg-muted-foreground"}`} />
        {title}
      </div>

      {demoWorld && (
        <div className="absolute right-3 top-3 flex items-center gap-1.5 rounded-full bg-warning/90 px-3 py-1 text-xs font-semibold text-accent-foreground">
          <FlaskConical className="h-3.5 w-3.5" /> Туршилтын мэдээлэл
        </div>
      )}

      {onFlipCamera && (
        <button
          type="button"
          onClick={onFlipCamera}
          aria-label="Камер солих"
          className="absolute bottom-3 right-3 flex h-11 w-11 items-center justify-center rounded-full bg-stage/70 transition-colors hover:bg-stage"
        >
          <SwitchCamera className="h-5 w-5" />
        </button>
      )}
    </div>
  );
});
