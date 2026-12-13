import { CLASS_ALIASES, SPECIES_LIST, VISION } from "./constants";
import type { Calibration } from "./fusion";
import type { CameraRole, Detection, FrameResult, InferenceClient, Species } from "./types";

/**
 * HTTP client for the external YOLO-World + ByteTrack service (vision-service/, run in Colab via ngrok).
 * POST {baseUrl}/detect       multipart: image, camera, timestamp
 * POST {baseUrl}/detect_pair  multipart: image_a, image_b, timestamp, calibration (JSON)
 * Detection JSON: { bbox:[x1,y1,x2,y2], class, confidence, track_id, mask?:[[x,y]..],
 *                   depth_rank?, occluded?, global_id? }  (bbox/mask in pixels or 0..1)
 * /detect response: { detections, image_width?, image_height?, latency_ms? }
 * /detect_pair response: { primary: <detect response>, secondary: <detect response> }
 */
export function normalizeServiceUrl(raw: string): string {
  let u = raw.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) {
    const isLocal = /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(u);
    u = `${isLocal ? "http" : "https"}://${u}`;
  }
  return u.replace(/\/+(health|detect|detect_pair|reset)?\/?$/i, "").replace(/\/+$/, "");
}

function isMixedContentUrl(url: string): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.location.protocol === "https:" &&
    /^http:\/\//i.test(url) &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(url)
  );
}

export class HttpInferenceClient implements InferenceClient {
  private pairSupported = true;
  private baseUrl: string;
  constructor(baseUrl: string) {
    this.baseUrl = normalizeServiceUrl(baseUrl);
  }

  private url(path: string) {
    return this.baseUrl + path;
  }

  private headers(): Record<string, string> {
    // Only send ngrok header when using ngrok domain to avoid CORS preflight issues on Cloudflare tunnels
    if (this.baseUrl.includes("ngrok")) {
      return { "ngrok-skip-browser-warning": "1" };
    }
    return {};
  }

  private parse(camera: CameraRole, timestamp: number, json: any, started: number): FrameResult {
    const w = json.image_width ?? 1;
    const h = json.image_height ?? 1;
    const detections: Detection[] = (json.detections ?? [])
      .map((d: any): Detection | null => {
        const species = CLASS_ALIASES[String(d.class ?? d.label ?? "").toLowerCase()];
        if (!species) return null;
        const [x1, y1, x2, y2] = d.bbox as [number, number, number, number];
        const px = Math.max(x2, y2) > 1.5;
        const mask = Array.isArray(d.mask)
          ? (d.mask as [number, number][]).map(([x, y]) => (px ? [x / w, y / h] : [x, y]) as [number, number])
          : undefined;
        return {
          bbox: px ? [x1 / w, y1 / h, x2 / w, y2 / h] : [x1, y1, x2, y2],
          species,
          confidence: Number(d.confidence ?? d.conf ?? 0),
          trackId: d.track_id ?? d.id ?? null,
          mask,
          depthRank: d.depth_rank ?? undefined,
          occluded: d.occluded ?? undefined,
          globalId: d.global_id ?? undefined,
          embedding: Array.isArray(d.embedding) ? (d.embedding as number[]) : undefined,
        };
      })
      .filter(Boolean);
    return { camera, timestamp, detections, latencyMs: json.latency_ms ?? performance.now() - started };
  }

  async checkHealth(): Promise<{ ok: boolean; message?: string }> {
    if (!this.baseUrl) {
      return { ok: false, message: "Серверийн хаяг оруулаагүй байна." };
    }
    if (isMixedContentUrl(this.baseUrl)) {
      return { ok: false, message: "HTTPS вэбээс HTTP хаяг руу холбогдох боломжгүй. https:// хаяг ашиглана уу." };
    }
    try {
      const res = await fetch(this.url("/health"), {
        mode: "cors",
        headers: this.headers(),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        return { ok: true, message: "Холбогдсон" };
      }
      return { ok: false, message: `Сервер алдаа буцаалаа (HTTP ${res.status})` };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Холбогдож чадсангүй";
      if (/failed to fetch|load failed|networkerror/i.test(msg)) {
        return {
          ok: false,
          message: "Серверт хүрч чадсангүй (Colab дээр uvicorn асаагүй/загвар ачаалж дуусаагүй эсвэл tunnel-ийн хугацаа дууссан байж болзошгүй).",
        };
      }
      return { ok: false, message: msg };
    }
  }

  /** Reset ByteTrack and multi-camera fusion state on the Colab service when starting a new count. */
  async resetSession(): Promise<void> {
    if (!this.baseUrl || isMixedContentUrl(this.baseUrl)) return;
    try {
      await fetch(this.url("/reset"), {
        method: "POST",
        mode: "cors",
        headers: this.headers(),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Ignore if running against an older service without /reset
    }
  }

  async detect(
    camera: CameraRole,
    frame: Blob | null,
    timestamp: number,
    options?: { mode?: "stream" | "photo"; timeoutMs?: number },
  ): Promise<FrameResult> {
    if (!frame) throw new Error("no-frame");
    if (isMixedContentUrl(this.baseUrl)) {
      throw new Error("HTTPS вэбээс HTTP сервер рүү холбогдох боломжгүй. https:// tunnel хаяг ашиглана уу.");
    }
    const body = new FormData();
    body.append("image", frame, "frame.jpg");
    body.append("camera", camera);
    body.append("timestamp", String(timestamp));
    if (options?.mode) {
      body.append("mode", options.mode);
    }
    const started = performance.now();
    const timeout =
      options?.timeoutMs ??
      (options?.mode === "photo" ? VISION.PHOTO_TIMEOUT_MS : VISION.REQUEST_TIMEOUT_MS);

    const res = await fetch(this.url("/detect"), {
      method: "POST",
      mode: "cors",
      body,
      headers: this.headers(),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error(`Service ${res.status}: ${await res.text()}`);
    return this.parse(camera, timestamp, await res.json(), started);
  }

  /** Both frames in one call so the service can fuse them; falls back to two /detect calls on older services. */
  async detectPair(a: Blob | null, b: Blob | null, timestamp: number, cal: Calibration | null): Promise<FrameResult[]> {
    if (!a || !b) throw new Error("no-frame");
    if (this.pairSupported) {
      const body = new FormData();
      body.append("image_a", a, "a.jpg");
      body.append("image_b", b, "b.jpg");
      body.append("timestamp", String(timestamp));
      if (cal) body.append("calibration", JSON.stringify(cal));
      const started = performance.now();
      const res = await fetch(this.url("/detect_pair"), {
        method: "POST",
        mode: "cors",
        body,
        headers: this.headers(),
        signal: AbortSignal.timeout(VISION.REQUEST_TIMEOUT_MS),
      });
      if (res.status === 404) this.pairSupported = false;
      else {
        if (!res.ok) throw new Error(`Service ${res.status}: ${await res.text()}`);
        const json = await res.json();
        return [this.parse("primary", timestamp, json.primary, started), this.parse("secondary", timestamp, json.secondary, started)];
      }
    }
    return Promise.all([this.detect("primary", a, timestamp), this.detect("secondary", b, timestamp)]);
  }
}

/** Demo client: simulates a tracked herd crossing the frame (single camera). */
export class SimulatedInferenceClient implements InferenceClient {
  private world = new SimulatedWorld();
  async detect(camera: CameraRole, _frame: Blob | null, timestamp: number): Promise<FrameResult> {
    this.world.step();
    return this.world.view(camera, timestamp, false);
  }
}

/** Calibration that matches the simulated cameras: B watches the same ground from the opposite side. */
export const SIM_CALIBRATION: Calibration = {
  primary: [[0, 0], [1, 0], [1, 1], [0, 1]],
  secondary: [[1, 1.15], [0, 1.15], [0, 0.15], [1, 0.15]],
};

/** Species colors for the animated demo scene (canvas paint, not UI chrome). */
const DEMO_COLORS: Record<Species, string> = {
  horse: "#8b5a2b",
  cattle: "#5c4033",
  sheep: "#f0ead8",
  goat: "#c9c2b4",
  camel: "#c8956c",
};

/**
 * One simulated herd seen by two cameras from opposite sides. Animals standing right behind
 * a nearer animal are hidden in that view, so the two cameras disagree like real ones do.
 * Demonstration data only — never presented as a real count.
 */
export class SimulatedWorld {
  private animals: { id: number; x: number; y: number; vx: number; species: Species; size: number }[] = [];
  private nextId = 1;
  private trackBase: Record<CameraRole, number> = { primary: 0, secondary: 500 };

  constructor() {
    this.reset();
  }

  reset() {
    this.animals = [];
    this.nextId = 1;
    for (let i = 0; i < 10; i++) this.spawn(Math.random());
  }

  private spawn(x = -0.15) {
    this.animals.push({
      id: this.nextId++, x,
      y: 0.35 + Math.random() * 0.45,
      vx: 0.02 + Math.random() * 0.03, // ground units per second
      species: SPECIES_LIST[Math.floor(Math.random() * SPECIES_LIST.length)] ?? "sheep",
      size: 0.08 + Math.random() * 0.06,
    });
  }

  /** Advance the herd. `dt` is seconds since the previous step (default: one inference frame). */
  step(dt = 0.25) {
    for (const a of this.animals) a.x += a.vx * dt;
    this.animals = this.animals.filter((a) => a.x < 1.15);
    if (this.animals.length < 8 && Math.random() < 0.5 * dt) this.spawn();
  }

  /** Paint a stylized pasture scene for the demo stage. Geometry matches `view()` boxes. */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, camera: CameraRole = "primary") {
    const flip = camera === "secondary";
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.35);
    sky.addColorStop(0, "#a8c8e0");
    sky.addColorStop(1, "#e4ecd8");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.35);
    const ground = ctx.createLinearGradient(0, h * 0.3, 0, h);
    ground.addColorStop(0, "#7a9a5a");
    ground.addColorStop(1, "#476838");
    ctx.fillStyle = ground;
    ctx.fillRect(0, h * 0.3, w, h * 0.7);

    const sorted = [...this.animals].sort((a, b) => (flip ? b.y - a.y : a.y - b.y));
    for (const a of sorted) {
      if (a.x < -0.05 || a.x > 1.05) continue;
      const fx = flip ? 1 - a.x : a.x;
      const fy = flip ? 1.15 - a.y : a.y;
      const bw = a.size * w;
      const bh = a.size * h;
      const cx = fx * w;
      const top = fy * h - bh;
      ctx.fillStyle = DEMO_COLORS[a.species];
      ctx.strokeStyle = DEMO_COLORS[a.species];
      // legs
      ctx.lineWidth = Math.max(2, bh * 0.07);
      for (const lx of [-0.25, 0.25]) {
        ctx.beginPath();
        ctx.moveTo(cx + lx * bw, top + bh * 0.7);
        ctx.lineTo(cx + lx * bw, fy * h);
        ctx.stroke();
      }
      // body
      ctx.beginPath();
      ctx.ellipse(cx, top + bh * 0.5, bw / 2, bh * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
      // head
      ctx.beginPath();
      ctx.arc(cx + (flip ? -1 : 1) * bw * 0.55, top + bh * 0.28, bh * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  view(camera: CameraRole, timestamp: number, occlusion = true): FrameResult {
    const flip = camera === "secondary";
    const nearer = (o: { y: number }, a: { y: number }) => (flip ? o.y < a.y : o.y > a.y);
    const detections: Detection[] = this.animals
      .filter((a) => a.x > -0.05 && a.x < 1.05 && Math.random() > 0.05)
      .filter((a) => !occlusion || !this.animals.some((o) => o !== a && nearer(o, a) && Math.abs(o.x - a.x) < 0.05 && Math.abs(o.y - a.y) < 0.12))
      .map((a) => {
        const fx = flip ? 1 - a.x : a.x;
        const fy = flip ? 1.15 - a.y : a.y; // foot point in this camera's image
        const partly = occlusion && this.animals.some((o) => o !== a && nearer(o, a) && Math.abs(o.x - a.x) < 0.1 && Math.abs(o.y - a.y) < 0.15);
        return {
          bbox: [fx - a.size / 2, fy - a.size, fx + a.size / 2, fy] as Detection["bbox"],
          species: a.species,
          confidence: 0.6 + Math.random() * 0.35,
          trackId: this.trackBase[camera] + a.id,
          occluded: partly,
        };
      });
    return { camera, timestamp, detections, latencyMs: 30 + Math.random() * 25 };
  }
}
