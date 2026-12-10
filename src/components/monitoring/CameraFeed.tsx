import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Camera, CameraOff } from "lucide-react";
import { SPECIES_LABEL, VISION } from "@/lib/vision/constants";
import type { Detection } from "@/lib/vision/types";

export interface CameraFeedHandle {
  capture(): Promise<Blob | null>;
  video(): HTMLVideoElement | null;
}

interface Props {
  title: string;
  deviceId: string | null;
  detections: Detection[];
  connected: boolean;
}

export const CameraFeed = forwardRef<CameraFeedHandle, Props>(function CameraFeed(
  { title, deviceId, detections, connected },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!deviceId) return;
    let stream: MediaStream | null = null;
    navigator.mediaDevices
      .getUserMedia({ video: deviceId === "default" ? true : { deviceId: { exact: deviceId } } })
      .then((s) => {
        stream = s;
        if (videoRef.current) videoRef.current.srcObject = s;
      })
      .catch(() => {});
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, [deviceId]);

  useImperativeHandle(ref, () => ({
    async capture() {
      const v = videoRef.current;
      if (!v || !v.videoWidth) return null;
      const c = (canvasRef.current ??= document.createElement("canvas"));
      c.width = VISION.CAPTURE_WIDTH;
      c.height = Math.round((v.videoHeight / v.videoWidth) * VISION.CAPTURE_WIDTH);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      return new Promise((r) => c.toBlob(r, "image/jpeg", VISION.JPEG_QUALITY));
    },
    video: () => videoRef.current,
  }));

  return (
    <div className="relative aspect-video overflow-hidden rounded-2xl bg-forest text-stage-foreground shadow-soft">
      {deviceId ? (
        <video ref={videoRef} autoPlay muted playsInline className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 opacity-60">
          <CameraOff className="h-8 w-8" />
          <span className="text-sm">Камер сонгоогүй — жишээ горим</span>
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
            className={`absolute rounded-md border-2 border-accent transition-all duration-150 ease-linear ${d.occluded ? "border-dashed" : ""}`}
            style={{ left: `${x1 * 100}%`, top: `${y1 * 100}%`, width: `${(x2 - x1) * 100}%`, height: `${(y2 - y1) * 100}%` }}
          >
            <span className="absolute -top-6 left-0 whitespace-nowrap rounded bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-accent-foreground">
              #{d.globalId ?? d.trackId ?? "?"} {SPECIES_LABEL[d.species]} · {Math.round(d.confidence * 100)}%{d.occluded ? " · далдлагдсан" : ""}
            </span>
          </div>
        );
      })}
      <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-stage/70 px-3 py-1 text-xs font-medium">
        <Camera className="h-3.5 w-3.5" /> {title}
        <span className={`h-2 w-2 rounded-full ${connected ? "bg-success animate-pulse" : "bg-muted-foreground"}`} />
      </div>
    </div>
  );
});
