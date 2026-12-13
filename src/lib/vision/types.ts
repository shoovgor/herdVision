export type Species = "horse" | "cattle" | "sheep" | "goat" | "camel";
export type CameraRole = "primary" | "secondary";

/** One detection, bbox normalized to 0..1 as [x1, y1, x2, y2]. */
export interface Detection {
  bbox: [number, number, number, number];
  species: Species;
  confidence: number;
  /** Persistent track id assigned by the tracker (ByteTrack) on the inference service. */
  trackId: number | null;
  /** Segmentation outline, normalized polygon points. */
  mask?: [number, number][] | undefined;
  /** 0 = nearest to the camera (from the depth model). */
  depthRank?: number | undefined;
  /** Partly hidden behind a nearer animal. */
  occluded?: boolean | undefined;
  /** Cross-camera id: the same animal seen by both cameras shares it. */
  globalId?: number | null | undefined;
  /** Compact L2-normalized EmbeddingGemma 2 visual Re-ID vector (128-D MRL slice) when provided by service. */
  embedding?: number[] | undefined;
}

export interface FrameResult {
  camera: CameraRole;
  timestamp: number;
  detections: Detection[];
  latencyMs: number;
}

export type SessionStatus = "idle" | "processing" | "counting" | "uncertain" | "paused" | "completed" | "failed";

export interface InferenceClient {
  detect(camera: CameraRole, frame: Blob | null, timestamp: number): Promise<FrameResult>;
}
