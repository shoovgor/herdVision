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

/** Species coat & accent palettes for the Mongolian steppe simulation scene. */
const DEMO_PALETTE: Record<Species, { coat: string; shade: string; accent: string }> = {
  horse: { coat: "#8c4a27", shade: "#5e2f16", accent: "#24160e" },
  cattle: { coat: "#4a3224", shade: "#2f1f16", accent: "#d8cfc2" },
  sheep: { coat: "#f3efe2", shade: "#d8d0bc", accent: "#4a453d" },
  goat: { coat: "#cfc7b8", shade: "#9c9383", accent: "#3d372e" },
  camel: { coat: "#c58b52", shade: "#8f6032", accent: "#5c3b1b" },
};

interface SimAnimal {
  id: number;
  x: number;
  y: number;
  vx: number;
  species: Species;
  size: number;
  phase: number;
}

/**
 * Rich Mongolian steppe valley & corral gate demonstration herd seen by up to two cameras.
 * Renders layered Khangai hills, distant gers, pasture track, and species-specific walking gaits.
 */
export class SimulatedWorld {
  private animals: SimAnimal[] = [];
  private nextId = 1;
  private elapsedSec = 0;
  private trackBase: Record<CameraRole, number> = { primary: 0, secondary: 500 };

  constructor() {
    this.reset();
  }

  reset() {
    this.animals = [];
    this.nextId = 1;
    this.elapsedSec = 0;
    const starterPositions = [0.06, 0.14, 0.21, 0.28, 0.36, 0.44, 0.56, 0.65, 0.74, 0.83, 0.91];
    for (const pos of starterPositions) {
      this.spawn(pos);
    }
  }

  private spawn(x = -0.14) {
    // Realistic Mongolian herd mix: mostly sheep/goats + horses, cattle, and occasional camel
    const roll = Math.random();
    const species: Species =
      roll < 0.44
        ? "sheep"
        : roll < 0.66
          ? "goat"
          : roll < 0.84
            ? "horse"
            : roll < 0.95
              ? "cattle"
              : (SPECIES_LIST[4] ?? "camel");

    const baseSize =
      species === "camel"
        ? 0.145
        : species === "horse" || species === "cattle"
          ? 0.125
          : 0.088;

    const y = 0.44 + Math.random() * 0.44;
    const depthScale = 0.76 + (y - 0.44) * 0.7;

    this.animals.push({
      id: this.nextId++,
      x,
      y,
      vx: (0.042 + Math.random() * 0.032) * (species === "horse" ? 1.15 : 1),
      species,
      size: baseSize * depthScale,
      phase: Math.random() * Math.PI * 2,
    });
  }

  /** Advance the herd. `dt` is seconds since the previous step. */
  step(dt = 0.25) {
    this.elapsedSec += dt;
    for (const a of this.animals) {
      a.x += a.vx * dt;
      a.phase += a.vx * dt * 42;
    }
    this.animals = this.animals.filter((a) => a.x < 1.16);
    if (this.animals.length < 13 && Math.random() < 1.1 * dt) {
      this.spawn(-0.12 - Math.random() * 0.06);
    }
  }

  private drawGer(ctx: CanvasRenderingContext2D, gx: number, gy: number, gw: number) {
    const gh = gw * 0.56;
    ctx.fillStyle = "rgba(0,0,0,0.16)";
    ctx.beginPath();
    ctx.ellipse(gx, gy + 2, gw * 0.56, gh * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();

    // Wall
    ctx.fillStyle = "#f5f1e6";
    ctx.fillRect(gx - gw * 0.46, gy - gh * 0.48, gw * 0.92, gh * 0.48);

    // Dome roof
    ctx.beginPath();
    ctx.moveTo(gx - gw * 0.48, gy - gh * 0.48);
    ctx.quadraticCurveTo(gx, gy - gh * 1.05, gx + gw * 0.48, gy - gh * 0.48);
    ctx.closePath();
    ctx.fillStyle = "#faf7ef";
    ctx.fill();

    // Crown ring (тооно) & door
    ctx.fillStyle = "#b45309";
    ctx.fillRect(gx - gw * 0.11, gy - gh * 0.92, gw * 0.22, gh * 0.08);
    ctx.fillRect(gx - gw * 0.09, gy - gh * 0.36, gw * 0.18, gh * 0.36);

    // Securing bands
    ctx.strokeStyle = "#78350f";
    ctx.lineWidth = Math.max(1, gw * 0.025);
    ctx.beginPath();
    ctx.moveTo(gx - gw * 0.46, gy - gh * 0.26);
    ctx.lineTo(gx + gw * 0.46, gy - gh * 0.26);
    ctx.stroke();
  }

  /** Paint a detailed Mongolian steppe valley & pasture scene matching `view()` geometry. */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, camera: CameraRole = "primary") {
    const flip = camera === "secondary";

    // 1. Golden-hour steppe sky
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.36);
    sky.addColorStop(0, "#7ea7c8");
    sky.addColorStop(0.62, "#bfd4dc");
    sky.addColorStop(1, "#efe6cf");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.36);

    // Soft sun glow
    const sunX = flip ? w * 0.22 : w * 0.78;
    const sunGrad = ctx.createRadialGradient(sunX, h * 0.14, 2, sunX, h * 0.14, w * 0.18);
    sunGrad.addColorStop(0, "rgba(255, 244, 210, 0.85)");
    sunGrad.addColorStop(1, "rgba(255, 244, 210, 0)");
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, w, h * 0.36);

    // 2. Distant Khangai mountain range
    ctx.fillStyle = "#5c7a72";
    ctx.beginPath();
    ctx.moveTo(0, h * 0.34);
    ctx.quadraticCurveTo(w * 0.18, h * 0.19, w * 0.38, h * 0.29);
    ctx.quadraticCurveTo(w * 0.62, h * 0.16, w * 0.84, h * 0.27);
    ctx.quadraticCurveTo(w * 0.94, h * 0.22, w, h * 0.28);
    ctx.lineTo(w, h * 0.36);
    ctx.lineTo(0, h * 0.36);
    ctx.closePath();
    ctx.fill();

    // Midground rolling green hills
    ctx.fillStyle = "#567d46";
    ctx.beginPath();
    ctx.moveTo(0, h * 0.35);
    ctx.quadraticCurveTo(w * 0.28, h * 0.26, w * 0.56, h * 0.33);
    ctx.quadraticCurveTo(w * 0.82, h * 0.27, w, h * 0.34);
    ctx.lineTo(w, h * 0.42);
    ctx.lineTo(0, h * 0.42);
    ctx.closePath();
    ctx.fill();

    // 3. Steppe meadow gradient
    const ground = ctx.createLinearGradient(0, h * 0.33, 0, h);
    ground.addColorStop(0, "#6d934d");
    ground.addColorStop(0.45, "#557a3b");
    ground.addColorStop(1, "#355327");
    ctx.fillStyle = ground;
    ctx.fillRect(0, h * 0.33, w, h * 0.67);

    // Subtle earthen herding path across the middle pasture
    const trackGrad = ctx.createLinearGradient(0, h * 0.55, 0, h * 0.78);
    trackGrad.addColorStop(0, "rgba(138, 118, 84, 0)");
    trackGrad.addColorStop(0.5, "rgba(138, 118, 84, 0.26)");
    trackGrad.addColorStop(1, "rgba(138, 118, 84, 0)");
    ctx.fillStyle = trackGrad;
    ctx.fillRect(0, h * 0.52, w, h * 0.3);

    // Distant Mongolian ger camp
    const gerBaseX = flip ? w * 0.76 : w * 0.22;
    this.drawGer(ctx, gerBaseX, h * 0.345, w * 0.055);
    this.drawGer(ctx, gerBaseX + w * 0.068, h * 0.352, w * 0.044);

    // Subtle grass tufts for depth
    ctx.strokeStyle = "rgba(195, 220, 155, 0.24)";
    ctx.lineWidth = Math.max(1, w * 0.0018);
    for (let i = 0; i < 22; i++) {
      const tx = ((i * 137) % 100) * 0.01 * w;
      const ty = (0.42 + ((i * 73) % 52) * 0.01) * h;
      const sway = Math.sin(this.elapsedSec * 1.6 + i) * 2.5;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - 3 + sway, ty - 6);
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx + 3 + sway, ty - 7);
      ctx.stroke();
    }

    // 4. Animals sorted back-to-front by ground depth
    const sorted = [...this.animals].sort((a, b) => (flip ? b.y - a.y : a.y - b.y));
    for (const a of sorted) {
      if (a.x < -0.08 || a.x > 1.08) continue;
      const fx = flip ? 1 - a.x : a.x;
      const fy = flip ? 1.15 - a.y : a.y;
      const dir = flip ? -1 : 1;
      const bw = a.size * w;
      const bh = a.size * h;
      const cx = fx * w;
      const footY = fy * h;
      const top = footY - bh;
      const pal = DEMO_PALETTE[a.species];

      // Ground contact shadow
      ctx.fillStyle = "rgba(15, 28, 12, 0.30)";
      ctx.beginPath();
      ctx.ellipse(cx, footY - bh * 0.02, bw * 0.44, bh * 0.09, 0, 0, Math.PI * 2);
      ctx.fill();

      // Animated 4-leg walking stride
      const swingA = Math.sin(a.phase) * bw * 0.12;
      const swingB = Math.sin(a.phase + Math.PI) * bw * 0.12;
      const hipY = top + bh * 0.62;
      const legPairs: [number, number, string][] = [
        [-0.24, swingB, pal.shade],
        [0.22, swingA, pal.shade],
        [-0.2, swingA, a.species === "sheep" ? pal.accent : pal.coat],
        [0.25, swingB, a.species === "sheep" ? pal.accent : pal.coat],
      ];
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(2, bw * (a.species === "cattle" ? 0.085 : 0.065));
      for (const [lx, sw, col] of legPairs) {
        ctx.strokeStyle = col;
        ctx.beginPath();
        ctx.moveTo(cx + dir * lx * bw, hipY);
        ctx.lineTo(cx + dir * lx * bw + sw, footY - bh * 0.02);
        ctx.stroke();
      }

      // Tail
      ctx.strokeStyle = a.species === "horse" ? pal.accent : pal.shade;
      ctx.lineWidth = Math.max(1.8, bw * (a.species === "horse" ? 0.07 : 0.045));
      ctx.beginPath();
      ctx.moveTo(cx - dir * bw * 0.38, top + bh * 0.44);
      if (a.species === "goat") {
        ctx.lineTo(cx - dir * bw * 0.46, top + bh * 0.3);
      } else {
        ctx.quadraticCurveTo(
          cx - dir * bw * 0.52,
          top + bh * 0.56,
          cx - dir * bw * 0.47,
          top + bh * (a.species === "horse" ? 0.78 : 0.68),
        );
      }
      ctx.stroke();

      // Torso & species silhouette
      ctx.fillStyle = pal.coat;
      if (a.species === "sheep") {
        // Fluffy multi-lobed wool coat
        ctx.beginPath();
        ctx.ellipse(cx, top + bh * 0.5, bw * 0.42, bh * 0.28, 0, 0, Math.PI * 2);
        ctx.fill();
        for (const [ox, oy, r] of [
          [-0.2, 0.42, 0.18],
          [0, 0.36, 0.2],
          [0.18, 0.43, 0.17],
          [-0.12, 0.56, 0.17],
          [0.12, 0.56, 0.17],
        ] as const) {
          ctx.beginPath();
          ctx.arc(cx + dir * ox * bw, top + oy * bh, bh * r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (a.species === "camel") {
        // Torso + two Bactrian humps
        ctx.beginPath();
        ctx.ellipse(cx - dir * bw * 0.04, top + bh * 0.5, bw * 0.38, bh * 0.21, 0, 0, Math.PI * 2);
        ctx.fill();
        for (const hx of [-0.18, 0.08]) {
          ctx.beginPath();
          ctx.ellipse(cx + dir * hx * bw, top + bh * 0.29, bw * 0.11, bh * 0.15, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        ctx.ellipse(
          cx - dir * bw * 0.03,
          top + bh * 0.49,
          bw * (a.species === "cattle" ? 0.43 : 0.39),
          bh * (a.species === "cattle" ? 0.26 : 0.22),
          0,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }

      // Neck & Head
      const headX = cx + dir * bw * (a.species === "camel" ? 0.44 : a.species === "horse" ? 0.41 : 0.37);
      const headY = top + bh * (a.species === "camel" ? 0.24 : a.species === "horse" ? 0.25 : 0.36);

      ctx.strokeStyle = pal.coat;
      ctx.lineWidth = Math.max(3, bw * (a.species === "cattle" ? 0.18 : 0.14));
      ctx.beginPath();
      ctx.moveTo(cx + dir * bw * 0.22, top + bh * 0.45);
      ctx.lineTo(headX - dir * bw * 0.05, headY + bh * 0.04);
      ctx.stroke();

      // Horse mane
      if (a.species === "horse") {
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = Math.max(2, bw * 0.06);
        ctx.beginPath();
        ctx.moveTo(cx + dir * bw * 0.16, top + bh * 0.36);
        ctx.lineTo(headX - dir * bw * 0.08, headY - bh * 0.04);
        ctx.stroke();
      }

      // Head muzzle
      ctx.fillStyle = a.species === "sheep" ? pal.accent : pal.coat;
      ctx.beginPath();
      ctx.ellipse(headX, headY, bw * 0.13, bh * 0.1, dir * 0.28, 0, Math.PI * 2);
      ctx.fill();

      // Horns / Ears
      if (a.species === "goat") {
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = Math.max(1.5, bw * 0.04);
        ctx.beginPath();
        ctx.moveTo(headX - dir * bw * 0.03, headY - bh * 0.07);
        ctx.quadraticCurveTo(
          headX - dir * bw * 0.16,
          headY - bh * 0.22,
          headX - dir * bw * 0.22,
          headY - bh * 0.14,
        );
        ctx.stroke();
      } else if (a.species === "cattle") {
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = Math.max(1.6, bw * 0.04);
        ctx.beginPath();
        ctx.moveTo(headX - dir * bw * 0.02, headY - bh * 0.07);
        ctx.quadraticCurveTo(headX + dir * bw * 0.05, headY - bh * 0.2, headX + dir * bw * 0.11, headY - bh * 0.15);
        ctx.stroke();
      } else {
        ctx.fillStyle = a.species === "sheep" ? pal.accent : pal.shade;
        ctx.beginPath();
        ctx.ellipse(headX - dir * bw * 0.05, headY - bh * 0.09, bw * 0.04, bh * 0.05, -dir * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  view(camera: CameraRole, timestamp: number, occlusion = true): FrameResult {
    const flip = camera === "secondary";
    const nearer = (o: { y: number }, a: { y: number }) => (flip ? o.y < a.y : o.y > a.y);
    const detections: Detection[] = this.animals
      .filter((a) => a.x > -0.04 && a.x < 1.04 && Math.random() > 0.03)
      .filter(
        (a) =>
          !occlusion ||
          !this.animals.some(
            (o) => o !== a && nearer(o, a) && Math.abs(o.x - a.x) < 0.05 && Math.abs(o.y - a.y) < 0.12,
          ),
      )
      .map((a) => {
        const fx = flip ? 1 - a.x : a.x;
        const fy = flip ? 1.15 - a.y : a.y;
        const partly =
          occlusion &&
          this.animals.some(
            (o) => o !== a && nearer(o, a) && Math.abs(o.x - a.x) < 0.1 && Math.abs(o.y - a.y) < 0.15,
          );
        return {
          bbox: [fx - a.size / 2, fy - a.size, fx + a.size / 2, fy] as Detection["bbox"],
          species: a.species,
          confidence: 0.72 + Math.random() * 0.24,
          trackId: this.trackBase[camera] + a.id,
          occluded: partly,
        };
      });
    return { camera, timestamp, detections, latencyMs: 24 + Math.random() * 14 };
  }
}
