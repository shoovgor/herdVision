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
  ) {
    this.url = URL.createObjectURL(file);
  }

  async attach(video: HTMLVideoElement) {
    video.srcObject = null;
    video.src = this.url;
    video.loop = this.loop;
    video.muted = true;
    await video.play().catch(() => {});
  }

  detach() {
    URL.revokeObjectURL(this.url);
  }
}

/** Draw the current video frame to a JPEG blob for the inference service. */
export function captureFrame(video: HTMLVideoElement | null): Promise<Blob | null> {
  if (!video || !video.videoWidth) return Promise.resolve(null);
  const c = document.createElement("canvas");
  c.width = VISION.CAPTURE_WIDTH;
  c.height = Math.round((video.videoHeight / video.videoWidth) * VISION.CAPTURE_WIDTH);
  c.getContext("2d")!.drawImage(video, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", VISION.JPEG_QUALITY));
}
