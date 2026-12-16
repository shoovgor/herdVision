import { VISION } from "./constants";

/**
 * Video input sources for the observation screen. Live camera, uploaded video and
 * sample video all implement this one interface, so the detection/tracking/counting
 * pipeline stays identical no matter where frames come from. Future sources (a second
 * phone, IP cameras, synchronized streams) plug in here without touching the pipeline.
 */
export interface VideoSource {
  readonly kind: "camera" | "video";
  /** Attach the source to a video element and start playback. */
  attach(video: HTMLVideoElement): Promise<void>;
  /** Release the stream / object URL. */
  detach(): void;
}

/** Smartphone camera. `facing` picks rear (environment) or front (user) camera. */
export class CameraSource implements VideoSource {
  readonly kind = "camera" as const;
  private stream: MediaStream | null = null;

  constructor(private facing: "environment" | "user" = "environment") {}

  async attach(video: HTMLVideoElement) {
    this.detach();
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: this.facing }, width: { ideal: 1280 } },
      audio: false,
    });
    video.srcObject = this.stream;
    await video.play().catch(() => {});
  }

  detach() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}

/** A video file the herder uploaded from their phone. */
export class VideoFileSource implements VideoSource {
  readonly kind = "video" as const;
  private url: string;

  constructor(
    file: File,
    private loop = false,
    private autoPlay = true,
  ) {
    this.url = URL.createObjectURL(file);
  }

  async attach(video: HTMLVideoElement) {
    video.srcObject = null;
    video.src = this.url;
    video.loop = this.loop;
    video.muted = true;
    video.preload = "auto";
    if (this.autoPlay) {
      await video.play().catch(() => {});
    } else {
      video.pause();
      const showFirstFrame = () => {
        if (video.paused && video.currentTime === 0 && video.duration > 0.1) {
          video.currentTime = 0.05;
        }
      };
      if (video.readyState >= 1) showFirstFrame();
      else video.addEventListener("loadedmetadata", showFirstFrame, { once: true });
    }
  }

  detach() {
    URL.revokeObjectURL(this.url);
  }
}

/** Draw the current video frame to a JPEG blob for the inference service (preserving portrait & landscape aspect). */
export function captureFrame(video: HTMLVideoElement | null): Promise<Blob | null> {
  if (!video || !video.videoWidth || !video.videoHeight) return Promise.resolve(null);
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.min(1.5, VISION.CAPTURE_WIDTH / Math.max(vw, vh));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(vw * scale));
  c.height = Math.max(1, Math.round(vh * scale));
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(video, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", VISION.JPEG_QUALITY));
}
