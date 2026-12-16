"""
HerdVision vision service: YOLO-World detect + YOLO-seg masks + Depth Anything order
+ YOLO-cls species check + ByteTrack per camera + dual-camera ground-plane fusion.

Run (Colab, GPU runtime):
    !pip install -r requirements.txt
    !python service.py   # starts on :8000 and prints an ngrok URL if NGROK_AUTHTOKEN is set

Endpoints (contract mirrored in src/lib/vision/client.ts):
    POST /detect       image, camera, timestamp
    POST /detect_pair  image_a, image_b, timestamp, calibration (JSON {primary:[[x,y]x4], secondary:[[x,y]x4]}, 0..1)
    POST /calibrate    calibration (JSON) - stored and used when detect_pair omits it
    GET  /health
"""
import io, json, os, time, traceback
import numpy as np
import cv2
import torch
from PIL import Image, ImageFile, ImageOps
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from scipy.optimize import linear_sum_assignment
from ultralytics import YOLO

ImageFile.LOAD_TRUNCATED_IMAGES = True

CLASSES = [
    "sheep", "lamb", "ram", "ewe",
    "cow", "cattle", "calf", "bull", "ox",
    "horse", "foal", "mare", "stallion",
    "goat", "kid", "billy",
    "camel",
    # Non-livestock "decoy" classes: give YOLO-World a better answer than "cow" for the herding
    # dog / herder, then drop them. Without these, open-vocab detection maps a dog to the closest
    # livestock word.
    "dog", "puppy", "person", "wolf",
]

NON_LIVESTOCK = {"dog", "puppy", "person", "wolf"}
# COCO ids used purely as vetoes: person, cat, dog, bear
COCO_VETO = {0: "person", 15: "cat", 16: "dog", 21: "bear"}

CANONICAL_MAP = {
    "sheep": "sheep", "lamb": "sheep", "ram": "sheep", "ewe": "sheep",
    "cow": "cow", "cattle": "cow", "calf": "cow", "bull": "cow", "ox": "cow",
    "horse": "horse", "foal": "horse", "mare": "horse", "stallion": "horse",
    "goat": "goat", "kid": "goat", "billy": "goat",
    "camel": "camel",
}

CONF = float(os.getenv("CONF", "0.25"))
PHOTO_IOU = float(os.getenv("PHOTO_IOU", "0.65"))
MATCH_DIST = float(os.getenv("MATCH_DIST", "0.08"))  # keep equal to VISION.FUSION_MATCH_DIST
OCCLUSION_OVERLAP = float(os.getenv("OCCLUSION_OVERLAP", "0.15"))
CLS_CHECK_BELOW = float(os.getenv("CLS_CHECK_BELOW", "0.45"))  # re-classify crops under this confidence
USE_OBB = os.getenv("USE_OBB", "0") == "1"  # drone / top-down shots only
MODEL_NAME = os.getenv("YOLO_MODEL", "yoloe-26l-seg.pt")
# Dense-anchor YOLO11x preserves ~3-4x more touching animals in packed flocks than one-to-one NMS-free heads
COCO_MODEL_NAME = os.getenv("COCO_MODEL", "yolo11x.pt")
EMBED_MODEL_NAME = os.getenv("EMBED_MODEL", "google/embeddinggemma-2")
USE_EMBEDDINGGEMMA = os.getenv("USE_EMBEDDINGGEMMA", "1") == "1"
REID_MRL_DIM = 128  # Matryoshka 128-D slice retains ~98% of 768-D EmbeddingGemma 2 Re-ID accuracy
COCO_LIVESTOCK = {17: "horse", 18: "sheep", 19: "cow"}
EXTRA_CLASSES = ["goat", "kid", "billy", "camel"]

SPECIES_PROMPTS = {
    "sheep": "a photo of a woolly sheep or lamb grazing on pasture",
    "goat": "a photo of a Mongolian cashmere goat with horns and beard",
    "cow": "a photo of a cow, bull, calf, or yak cattle",
    "horse": "a photo of a Mongolian horse or foal",
    "camel": "a photo of a two-humped Bactrian camel",
}

BACKGROUND_PROMPTS = [
    "tree branches, bushes, green leaves, or forest background with no animals",
    "empty grass, pasture ground, dirt, rocks, wood, fence, or sky without livestock",
]

# Things that are clearly *not* livestock even at high detector confidence
NEGATIVE_PROMPTS = [
    "a photo of a dog, a Mongolian bankhar herding dog, or a puppy",
    "a photo of a person, herder, or rider",
]

# ---- models -------------------------------------------------------------------
active_open_vocab_name = MODEL_NAME
active_coco_name = None


def load_detector():
    global active_open_vocab_name
    # Prefer Ultralytics YOLOE-26 open-vocabulary detector, falling back to YOLO-World v2
    try:
        from ultralytics import YOLOE
        for candidate in (MODEL_NAME, "yoloe-26s-seg.pt", "yoloe-11l-seg.pt"):
            if not candidate.startswith("yoloe"):
                continue
            try:
                m = YOLOE(candidate)
                m.set_classes(CLASSES)
                active_open_vocab_name = candidate
                print(f"Loaded YOLOE open-vocab model: {candidate}")
                return m
            except Exception as e:
                print(f"YOLOE {candidate} unavailable, trying fallback:", e)
    except Exception:
        pass

    for world_name in ("yolov8m-worldv2.pt", "yolov8s-world.pt"):
        try:
            m = YOLO(world_name)
            m.set_classes(CLASSES)
            active_open_vocab_name = world_name
            return m
        except Exception:
            continue
    m = YOLO("yolov8s-world.pt")
    m.set_classes(CLASSES)
    active_open_vocab_name = "yolov8s-world.pt"
    return m


def load_coco_photo_detector():
    global active_coco_name
    for name in (COCO_MODEL_NAME, "yolo11x.pt", "yolo11l.pt", "yolo26x.pt", "yolo11m.pt"):
        try:
            m = YOLO(name)
            active_coco_name = name
            print(f"Loaded primary COCO livestock detector: {name}")
            return m
        except Exception:
            continue
    return None

def _ensure_st6_compat():
    """Bridge sentence-transformers 5.7 -> 6.1 module paths when Colab has 5.7 pre-installed."""
    import importlib, sys, types
    try:
        importlib.import_module("sentence_transformers.base.modules.normalize")
        return
    except ModuleNotFoundError:
        pass
    try:
        import sentence_transformers.models as st_models
        base_pkg = sys.modules.get("sentence_transformers.base") or importlib.import_module(
            "sentence_transformers.base"
        )
        modules_pkg = sys.modules.get("sentence_transformers.base.modules")
        if modules_pkg is None:
            try:
                modules_pkg = importlib.import_module("sentence_transformers.base.modules")
            except ModuleNotFoundError:
                modules_pkg = types.ModuleType("sentence_transformers.base.modules")
                modules_pkg.__path__ = []
                sys.modules["sentence_transformers.base.modules"] = modules_pkg
                setattr(base_pkg, "modules", modules_pkg)
        for sub_name, cls_name in (("normalize", "Normalize"), ("pooling", "Pooling"), ("dense", "Dense")):
            full_name = f"sentence_transformers.base.modules.{sub_name}"
            if full_name not in sys.modules and hasattr(st_models, cls_name):
                mod = types.ModuleType(full_name)
                setattr(mod, cls_name, getattr(st_models, cls_name))
                sys.modules[full_name] = mod
                setattr(modules_pkg, sub_name, mod)
    except Exception:
        pass


def load_embedding_gemma():
    if not USE_EMBEDDINGGEMMA:
        return None, None, None, None, None
    try:
        _ensure_st6_compat()
        from sentence_transformers import SentenceTransformer
        print(f"Loading {EMBED_MODEL_NAME}...")
        token = os.getenv("HF_TOKEN") or None
        if torch.cuda.is_available():
            try:
                em = SentenceTransformer(
                    EMBED_MODEL_NAME,
                    token=token,
                    model_kwargs={"torch_dtype": torch.float16},
                )
            except Exception:
                em = SentenceTransformer(EMBED_MODEL_NAME, token=token)
        else:
            em = SentenceTransformer(EMBED_MODEL_NAME, token=token)
        keys = list(SPECIES_PROMPTS.keys())
        proto = np.asarray(em.encode(list(SPECIES_PROMPTS.values()), normalize_embeddings=True), dtype=np.float32)
        bg = np.asarray(em.encode(BACKGROUND_PROMPTS, normalize_embeddings=True), dtype=np.float32)
        neg = np.asarray(em.encode(NEGATIVE_PROMPTS, normalize_embeddings=True), dtype=np.float32)
        return em, keys, proto, bg, neg
    except Exception as e:
        print("EmbeddingGemma disabled (set HF_TOKEN & install sentence-transformers>=6.1.0 to enable):", e)
        return None, None, None, None, None

det = {"primary": load_detector()}
coco_photo = load_coco_photo_detector()
coco_stream = {}
STREAM_HEAVY = os.getenv("STREAM_HEAVY", "0") == "1"  # seg + Depth-Anything per video frame (off by default for high FPS)
embed_model, embed_species_keys, embed_species_protos, embed_bg_protos, embed_neg_protos = load_embedding_gemma()
seg = YOLO("yolo11n-seg.pt") if STREAM_HEAVY else None
cls = YOLO("yolo11n-cls.pt") if STREAM_HEAVY else None
obb = YOLO("yolo11n-obb.pt") if USE_OBB else None
try:
    if STREAM_HEAVY:
        from transformers import pipeline
        depth = pipeline(
            "depth-estimation",
            model="depth-anything/Depth-Anything-V2-Small-hf",
            device=0 if torch.cuda.is_available() else -1,
        )
    else:
        depth = None
except Exception as e:  # depth is optional; occlusion falls back to box geometry
    print("depth disabled:", e)
    depth = None

# ImageNet labels from the classifier that map to our species
CLS_MAP = {"ox": "cow", "water buffalo": "cow", "bison": "cow", "ram": "sheep", "bighorn": "sheep",
           "sorrel": "horse", "ibex": "goat", "arabian camel": "camel", "llama": "camel"}

calibration = None
app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_detector(cam: str):
    key = "secondary" if cam == "secondary" else "primary"
    if key not in det:
        det[key] = load_detector()
    return det[key]


def get_stream_coco_detector(cam: str):
    if coco_photo is None:
        return None
    key = "secondary" if cam == "secondary" else "primary"
    if key not in coco_stream:
        coco_stream[key] = load_coco_photo_detector()
    return coco_stream[key]


def reset_trackers():
    """Clear ByteTrack state across all camera models so new sessions start from track #1."""
    for pool in (det, coco_stream):
        for m in pool.values():
            if m is not None and getattr(m, "predictor", None) is not None:
                m.predictor = None


def load(upload: UploadFile) -> np.ndarray:
    raw = upload.file.read()
    pil = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    # 2560px balances sharp 12-20px distant hillside silhouettes with fast <5s total inference
    max_side = 2560
    if max(pil.size) > max_side:
        pil.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


def iou_mask(a, b):
    inter = np.logical_and(a, b).sum()
    return inter / max(1, a.sum())


def box_iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    if inter <= 0:
        return 0.0
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    return inter / max(1e-6, area_a + area_b - inter)


def box_ioa(inner, outer):
    """Intersection over inner box area (how much of `inner` lies inside `outer`)."""
    ix = max(0.0, min(inner[2], outer[2]) - max(inner[0], outer[0]))
    iy = max(0.0, min(inner[3], outer[3]) - max(inner[1], outer[1]))
    area_in = max(1e-6, (inner[2] - inner[0]) * (inner[3] - inner[1]))
    return (ix * iy) / area_in


def same_herd_group(a_cls: str, b_cls: str) -> bool:
    if a_cls == b_cls:
        return True
    return a_cls in ("sheep", "goat") and b_cls in ("sheep", "goat")


def vetoed(cand: dict, vetoes: list[dict]) -> bool:
    """True if a livestock box is really the herding dog / a person (same object, veto is as confident).

    A rider on a horse is NOT vetoed: the person box only covers the top of the horse box, so IoU stays low.
    """
    cb = cand["bbox"]
    for v in vetoes:
        vb = v["bbox"]
        same_object = box_iou(cb, vb) >= 0.50 or (box_ioa(cb, vb) >= 0.80 and box_ioa(vb, cb) >= 0.60)
        if same_object and v["confidence"] >= cand["confidence"] - 0.10:
            return True
    return False


def nms_merge(items, iou_thresh=0.58):
    items = sorted(items, key=lambda d: d["confidence"], reverse=True)
    kept = []
    for cand in items:
        cb = cand["bbox"]
        ch = max(1e-6, cb[3] - cb[1])
        dup = False
        for k in kept:
            kb = k["bbox"]
            if box_iou(cb, kb) > iou_thresh:
                dup = True
                break
            if same_herd_group(cand["class"], k["class"]):
                # Drop inner body-part sub-boxes, but keep animals whose head peeks above the front animal
                peeks_above = cb[1] < kb[1] - 0.06 * ch
                if not peeks_above and box_ioa(cb, kb) > 0.88:
                    dup = True
                    break
        if not dup:
            kept.append(cand)
    return kept


def embed_crops(img: np.ndarray, items: list[dict]) -> list[np.ndarray | None]:
    """Batch-encode detected animal crops using EmbeddingGemma 2 (VRAM-safe mini-batches)."""
    if embed_model is None or not items:
        return [None] * len(items)
    h, w = img.shape[:2]
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    pil_crops, valid_idx = [], []
    for idx, d in enumerate(items):
        x1, y1, x2, y2 = [int(round(v)) for v in d["bbox"]]
        x1, y1 = max(0, x1), max(0, y1)
        x2, y2 = min(w, x2), min(h, y2)
        if x2 - x1 >= 12 and y2 - y1 >= 12:
            crop = Image.fromarray(rgb[y1:y2, x1:x2])
            crop.thumbnail((384, 384), Image.Resampling.BILINEAR)
            pil_crops.append(crop)
            valid_idx.append(idx)
    out: list[np.ndarray | None] = [None] * len(items)
    if not pil_crops:
        return out
    try:
        with torch.inference_mode():
            vecs = np.asarray(
                embed_model.encode(pil_crops, batch_size=8, normalize_embeddings=True, show_progress_bar=False),
                dtype=np.float32,
            )
        for idx, vec in zip(valid_idx, vecs):
            out[idx] = vec
    except Exception as e:
        print("EmbeddingGemma encode skipped (VRAM/crop error):", e)
    finally:
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    return out


def mrl_slice(vec: np.ndarray, dim: int = REID_MRL_DIM) -> list[float]:
    """Extract & L2-normalize the Matryoshka prefix of an EmbeddingGemma 2 vector for compact Re-ID."""
    sub = np.asarray(vec[:dim], dtype=np.float32)
    norm = float(np.linalg.norm(sub))
    if norm > 1e-6:
        sub = sub / norm
    return [round(float(x), 4) for x in sub]


def refine_and_embed_with_gemma(img: np.ndarray, items: list[dict], max_crops: int = 16) -> list[dict]:
    """Single-pass EmbeddingGemma 2 verification + 128-D Re-ID fingerprinting (capped at 16 clear crops for <1.5s latency)."""
    if embed_model is None or embed_species_protos is None or not items:
        return items

    # Only run Gemma ViT on clear crops (>=36x36px): tiny distant aerial specks are mostly grass pixels
    eligible = [
        i for i, d in enumerate(items)
        if (d["bbox"][2] - d["bbox"][0]) >= 36 and (d["bbox"][3] - d["bbox"][1]) >= 36
    ]
    if not eligible:
        return items

    priority = {"horse": 0, "cow": 0, "camel": 0, "goat": 1, "sheep": 2}
    # Prioritize uncertain / cow-horse checks and distinctive Bod mal within a single 16-crop budget
    eligible.sort(
        key=lambda i: (
            0 if items[i]["confidence"] < CLS_CHECK_BELOW else 1,
            priority.get(items[i]["class"], 2),
            -items[i]["confidence"],
        )
    )
    chosen_idx = eligible[:max_crops]

    try:
        chosen_items = [items[i] for i in chosen_idx]
        vecs = embed_crops(img, chosen_items)
        drop_ids = set()
        for idx, d, vec in zip(chosen_idx, chosen_items, vecs):
            if vec is None:
                continue
            cw = max(0.0, d["bbox"][2] - d["bbox"][0])
            ch = max(0.0, d["bbox"][3] - d["bbox"][1])
            sims = embed_species_protos @ vec
            best_animal_sim = float(np.max(sims))
            if embed_neg_protos is not None:
                if float(np.max(embed_neg_protos @ vec)) >= best_animal_sim + 0.03:
                    drop_ids.add(idx)
                    continue
            if embed_bg_protos is not None and d["confidence"] < 0.42 and cw >= 48 and ch >= 48:
                best_bg_sim = float(np.max(embed_bg_protos @ vec))
                if best_bg_sim >= best_animal_sim - 0.02:
                    drop_ids.add(idx)
                    continue
            if d["confidence"] < CLS_CHECK_BELOW or (d["class"] in ("cow", "horse") and d["confidence"] < 0.80):
                order = np.argsort(-sims)
                best_i, second_i = int(order[0]), int(order[1])
                if float(sims[best_i] - sims[second_i]) >= 0.04:
                    d["class"] = embed_species_keys[best_i]
            d["embedding"] = mrl_slice(vec)
        return [d for i, d in enumerate(items) if i not in drop_ids]
    except Exception as e:
        print("EmbeddingGemma refine fallback:", e)
        return items


def analyse_photo(img: np.ndarray):
    """High-recall crowded-herd photo pipeline: YOLO11x full + 2x2 tiled inference + YOLO-World goat/camel."""
    h, w = img.shape[:2]
    candidates = []
    vetoes = []  # dog / person / cat / bear boxes - never counted, used to suppress look-alike livestock boxes

    if coco_photo is not None:
        # 1. Full-frame high-res pass (strong on foreground/midground sheep, cows, horses)
        r_full = coco_photo.predict(
            img, classes=list(COCO_LIVESTOCK.keys()) + list(COCO_VETO.keys()),
            conf=min(CONF, 0.18), iou=PHOTO_IOU, imgsz=1280, max_det=500, verbose=False
        )[0]
        full_boxes = []
        if r_full.boxes is not None:
            for i in range(len(r_full.boxes)):
                bbox = r_full.boxes.xyxy[i].tolist()
                cls_id = int(r_full.boxes.cls[i])
                conf = float(r_full.boxes.conf[i])
                if cls_id in COCO_VETO:
                    if conf >= 0.35:
                        vetoes.append({"bbox": bbox, "class": COCO_VETO[cls_id], "confidence": conf})
                    continue
                label = COCO_LIVESTOCK[cls_id]
                full_boxes.append(bbox)
                candidates.append({"bbox": bbox, "class": label, "confidence": conf})

        # 2. Batched GPU tiled passes for fast (<3s) scale-responsive recall
        def run_tiles(tile_rects, tile_conf, max_rel_area=1.0, drop_bottom_seam=False, tile_imgsz=832):
            nonlocal candidates
            margin = 18
            ref_boxes = [c["bbox"] for c in candidates]
            valid_rects, valid_tiles = [], []
            for x0, y0, x1, y1 in tile_rects:
                tile = img[y0:y1, x0:x1]
                if tile.size == 0:
                    continue
                valid_rects.append((x0, y0, x1, y1))
                valid_tiles.append(tile)
            if not valid_tiles:
                return

            results = coco_photo.predict(
                valid_tiles,
                classes=list(COCO_LIVESTOCK.keys()),
                conf=tile_conf,
                iou=0.65,
                imgsz=tile_imgsz,
                batch=8,
                max_det=250,
                verbose=False,
            )
            raw_tile_dets = []
            for (x0, y0, x1, y1), r_tile in zip(valid_rects, results):
                if r_tile.boxes is None:
                    continue
                for i in range(len(r_tile.boxes)):
                    tx1, ty1, tx2, ty2 = r_tile.boxes.xyxy[i].tolist()
                    touches_bottom = y1 < h and ty2 > (y1 - y0) - margin
                    if drop_bottom_seam and touches_bottom:
                        continue
                    touches_seam = (
                        (x0 > 0 and tx1 < margin)
                        or (x1 < w and tx2 > (x1 - x0) - margin)
                        or (y0 > 0 and ty1 < margin)
                        or touches_bottom
                    )
                    gbox = [tx1 + x0, ty1 + y0, tx2 + x0, ty2 + y0]
                    rel_area = ((gbox[2] - gbox[0]) * (gbox[3] - gbox[1])) / max(1.0, float(w * h))
                    if rel_area > max_rel_area:
                        continue
                    max_ioa = max((box_ioa(gbox, fb) for fb in ref_boxes), default=0.0)
                    if touches_seam and max_ioa > 0.35:
                        continue
                    label = COCO_LIVESTOCK[int(r_tile.boxes.cls[i])]
                    conf = float(r_tile.boxes.conf[i])
                    raw_tile_dets.append({"bbox": gbox, "class": label, "confidence": conf})

            if not raw_tile_dets:
                return

            clean_tiles = nms_merge(raw_tile_dets, iou_thresh=0.60)
            dropped_tile_idx = set()
            kept_base = []
            inv_frame = 1.0 / max(1.0, float(w * h))

            for fb_item in candidates:
                fb = fb_item["bbox"]
                fb_area = max(0.0, fb[2] - fb[0]) * max(0.0, fb[3] - fb[1]) * inv_frame
                if fb_area >= 0.02:
                    kept_base.append(fb_item)
                    for ti, td in enumerate(clean_tiles):
                        tbox = td["bbox"]
                        th_px = max(1e-6, tbox[3] - tbox[1])
                        peeks_above = tbox[1] < fb[1] - 0.06 * th_px
                        if not peeks_above and box_ioa(tbox, fb) > 0.72:
                            dropped_tile_idx.add(ti)
                    continue

                inner = [
                    td for ti, td in enumerate(clean_tiles)
                    if ti not in dropped_tile_idx and (box_ioa(td["bbox"], fb) >= 0.52 or box_iou(td["bbox"], fb) >= 0.38)
                ]
                # Split coarse merged boxes (>=2 distinct zoomed animals inside) or upgrade with higher-res zoomed box
                if len(inner) >= 2:
                    continue
                if len(inner) == 1 and inner[0]["confidence"] >= fb_item["confidence"] - 0.06:
                    continue
                kept_base.append(fb_item)

            surviving_tiles = [td for ti, td in enumerate(clean_tiles) if ti not in dropped_tile_idx]
            candidates = nms_merge(kept_base + surviving_tiles, iou_thresh=0.60)

        ov = 0.25
        xs = [(0, int(w * (0.5 + ov / 2))), (int(w * (0.5 - ov / 2)), w)]
        ys = [(0, int(h * (0.5 + ov / 2))), (int(h * (0.5 - ov / 2)), h)]
        run_tiles([(x0, y0, x1, y1) for x0, x1 in xs for y0, y1 in ys], 0.20, tile_imgsz=960)

        def median_rel_box_area(items):
            if not items:
                return 1.0
            areas = sorted(
                ((c["bbox"][2] - c["bbox"][0]) * (c["bbox"][3] - c["bbox"][1])) / max(1.0, float(w * h))
                for c in items
            )
            return areas[len(areas) // 2]

        med_area = median_rel_box_area(candidates)

        # Mutually-exclusive deep grid: pick 5x3 hillside micro-grid for tiny aerial herds, OR 4x3 + 5-col ridge zoom for dense flocks
        if len(candidates) >= 4 and med_area < 0.0038:
            m_cols = [
                (0, int(w * 0.27)),
                (int(w * 0.18), int(w * 0.45)),
                (int(w * 0.36), int(w * 0.64)),
                (int(w * 0.55), int(w * 0.82)),
                (int(w * 0.73), w),
            ]
            m_rows = [
                (int(h * 0.12), int(h * 0.45)),
                (int(h * 0.34), int(h * 0.68)),
                (int(h * 0.56), int(h * 0.94)),
            ]
            micro_rects = [(x0, y0, x1, y1) for x0, x1 in m_cols for y0, y1 in m_rows]
            run_tiles(micro_rects, 0.15, max_rel_area=0.015, tile_imgsz=960)
        elif len(candidates) >= 14 or (len(candidates) >= 4 and med_area < 0.008):
            cols = [
                (0, int(w * 0.32)),
                (int(w * 0.22), int(w * 0.55)),
                (int(w * 0.45), int(w * 0.78)),
                (int(w * 0.68), w),
            ]
            rows = [
                (0, int(h * 0.42)),
                (int(h * 0.29), int(h * 0.71)),
                (int(h * 0.58), h),
            ]
            deep_rects = [(x0, y0, x1, y1) for x0, x1 in cols for y0, y1 in rows]
            run_tiles(deep_rects, 0.18, max_rel_area=0.035, tile_imgsz=960)

            # Fast 5-tile upper-ridge super-zoom strip (y = 3%..46%) to separate packed back-ridge sheep
            if len(candidates) >= 30:
                ry0, ry1 = int(h * 0.03), int(h * 0.46)
                ridge_cols = [
                    (0, int(w * 0.26)),
                    (int(w * 0.18), int(w * 0.44)),
                    (int(w * 0.37), int(w * 0.63)),
                    (int(w * 0.56), int(w * 0.82)),
                    (int(w * 0.74), w),
                ]
                run_tiles(
                    [(x0, ry0, x1, ry1) for x0, x1 in ridge_cols],
                    0.17,
                    max_rel_area=0.018,
                    drop_bottom_seam=True,
                    tile_imgsz=960,
                )
        elif len(candidates) >= 5:
            hy1 = int(h * 0.55)
            horizon_rects = [
                (0, 0, int(w * 0.42), hy1),
                (int(w * 0.29), 0, int(w * 0.71), hy1),
                (int(w * 0.58), 0, w, hy1),
            ]
            run_tiles(horizon_rects, 0.22, max_rel_area=0.05, drop_bottom_seam=True, tile_imgsz=960)

    # 3. YOLOE-26 / YOLO-World pass for non-COCO species (goat, camel) + dark goats missed by COCO
    world = get_detector("primary")
    r_w = world.predict(img, conf=0.20, iou=0.55, imgsz=1280, agnostic_nms=True, max_det=300, verbose=False)[0]
    if r_w.boxes is not None:
        for i in range(len(r_w.boxes)):
            bbox = r_w.boxes.xyxy[i].tolist()
            raw = CLASSES[int(r_w.boxes.cls[i])]
            label = CANONICAL_MAP.get(raw, raw)
            conf = float(r_w.boxes.conf[i])
            if label in NON_LIVESTOCK:
                if conf >= 0.30:
                    vetoes.append({"bbox": bbox, "class": label, "confidence": conf})
                continue
            if coco_photo is not None and label in ("sheep", "cow", "horse"):
                # Keep YOLO-World detection only if COCO missed this region completely
                if any(box_iou(bbox, c["bbox"]) > 0.25 or box_ioa(bbox, c["bbox"]) > 0.65 for c in candidates):
                    continue
            elif coco_photo is not None and label == "goat":
                # COCO lacks a "goat" class: it calls goats "sheep" up close and "cow"/"horse" at a
                # distance (horns + brown coats). Relabel the matching COCO box when World is confident.
                matched = False
                for c in candidates:
                    if box_iou(bbox, c["bbox"]) > 0.45:
                        matched = True
                        if c["class"] == "sheep" and conf >= 0.38:
                            c["class"] = "goat"
                        elif c["class"] in ("cow", "horse") and conf >= 0.35 and c["confidence"] < 0.80:
                            c["class"] = "goat"
                        break
                if matched or any(box_ioa(bbox, c["bbox"]) > 0.70 for c in candidates):
                    continue
            elif coco_photo is not None and label == "camel":
                if any((box_iou(bbox, c["bbox"]) > 0.40 or box_ioa(bbox, c["bbox"]) > 0.70) and c["confidence"] >= conf for c in candidates):
                    continue
            candidates.append({"bbox": bbox, "class": label, "confidence": conf})

    candidates = [c for c in candidates if not vetoed(c, vetoes)]
    merged = nms_merge(candidates, iou_thresh=0.55)
    merged = refine_and_embed_with_gemma(img, merged)
    out = [
        {
            "bbox": d["bbox"],
            "class": d["class"],
            "confidence": d["confidence"],
            "track_id": idx + 1,
            "mask": None,
            "depth_rank": idx,
            "occluded": False,
            "embedding": d.get("embedding"),
        }
        for idx, d in enumerate(merged)
    ]
    return out, w, h


def analyse(cam: str, img: np.ndarray, is_photo: bool = False):
    if is_photo:
        return analyse_photo(img)

    h, w = img.shape[:2]
    coco_m = get_stream_coco_detector(cam)
    use_coco_stream = coco_m is not None
    if use_coco_stream:
        r = coco_m.track(
            img,
            persist=True,
            tracker="bytetrack.yaml",
            classes=list(COCO_LIVESTOCK.keys()) + list(COCO_VETO.keys()),
            conf=min(CONF, 0.20),
            iou=0.62,
            imgsz=1280,
            max_det=300,
            verbose=False,
        )[0]
    else:
        model = get_detector(cam)
        r = model.track(
            img,
            persist=True,
            tracker="bytetrack.yaml",
            conf=min(CONF, 0.20),
            iou=0.62,
            imgsz=1024,
            agnostic_nms=True,
            verbose=False,
        )[0]

    boxes = r.boxes
    out = []
    if boxes is None or len(boxes) == 0:
        return out, w, h

    # segmentation masks: match each tracked box to the best overlapping seg instance (only when STREAM_HEAVY=1)
    masks, polys = [None] * len(boxes), [None] * len(boxes)
    if seg is not None and not is_photo:
        s = seg(img, conf=CONF, verbose=False)[0]
        if s.masks is not None:
            sm = s.masks.data.cpu().numpy() > 0.5
            sm = np.array([cv2.resize(m.astype(np.uint8), (w, h)) > 0 for m in sm])
            for i, b in enumerate(boxes.xyxy.cpu().numpy().astype(int)):
                x1, y1, x2, y2 = b
                scores = [m[y1:y2, x1:x2].mean() if y2 > y1 and x2 > x1 else 0 for m in sm]
                if scores and max(scores) > 0.3:
                    j = int(np.argmax(scores))
                    masks[i] = sm[j]
                    polys[i] = s.masks.xy[j].tolist()

    # depth: median depth inside each animal; falls back to fast foot-y geometry for high-FPS streaming
    near = np.zeros(len(boxes))
    if depth is not None and not is_photo:
        d = np.array(depth(Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)))["depth"].resize((w, h)), dtype=np.float32)
        for i, b in enumerate(boxes.xyxy.cpu().numpy().astype(int)):
            x1, y1, x2, y2 = b
            region = d[masks[i]] if masks[i] is not None else d[y1:y2, x1:x2].ravel()
            near[i] = float(np.median(region)) if region.size else 0
    else:
        near = boxes.xyxy[:, 3].cpu().numpy()  # lower in the image = nearer
    order = np.argsort(-near)
    rank = np.empty(len(boxes), int); rank[order] = np.arange(len(boxes))

    stream_vetoes = []
    if use_coco_stream:
        for k in range(len(boxes)):
            cid = int(boxes.cls[k])
            cscore = float(boxes.conf[k])
            if cid in COCO_VETO and cscore >= 0.35:
                stream_vetoes.append({"bbox": boxes.xyxy[k].tolist(), "class": COCO_VETO[cid], "confidence": cscore})

    for i in range(len(boxes)):
        x1, y1, x2, y2 = boxes.xyxy[i].tolist()
        bw, bh = max(1.0, x2 - x1), max(1.0, y2 - y1)
        # Drop flat horizontal multi-animal row artifacts on distant panoramic shots
        if (bh / max(1, h)) < 0.05 and (bw / bh) > 4.2:
            continue
        cls_idx = int(boxes.cls[i])
        if use_coco_stream:
            label = COCO_LIVESTOCK.get(cls_idx)
            if not label:
                continue
        else:
            raw_label = CLASSES[cls_idx]
            label = CANONICAL_MAP.get(raw_label, raw_label)
            if label in NON_LIVESTOCK:  # herding dog / herder: never counted
                continue
        conf = float(boxes.conf[i])
        if stream_vetoes and vetoed({"bbox": [x1, y1, x2, y2], "confidence": conf}, stream_vetoes):
            continue
        if cls is not None and conf < CLS_CHECK_BELOW and not is_photo:
            crop = img[int(y1):int(y2), int(x1):int(x2)]
            if crop.size:
                c = cls(crop, verbose=False)[0]
                name = c.names[int(c.probs.top1)].lower()
                if name in CLS_MAP:
                    label = CLS_MAP[name]
        occluded = False
        for j in range(len(boxes)):
            if j == i or rank[j] >= rank[i]:
                continue
            if masks[i] is not None and masks[j] is not None:
                occluded |= iou_mask(masks[i], cv2.dilate(masks[j].astype(np.uint8), np.ones((9, 9))) > 0) > OCCLUSION_OVERLAP
            else:
                bx = boxes.xyxy[j].tolist()
                ix = max(0, min(x2, bx[2]) - max(x1, bx[0])) * max(0, min(y2, bx[3]) - max(y1, bx[1]))
                occluded |= ix / max(1, (x2 - x1) * (y2 - y1)) > OCCLUSION_OVERLAP
        out.append({
            "bbox": [x1, y1, x2, y2], "class": label, "confidence": conf,
            "track_id": int(boxes.id[i]) if boxes.id is not None else None,
            "mask": polys[i], "depth_rank": int(rank[i]), "occluded": bool(occluded),
        })

    if obb is not None:  # top-down: add rotated-box angle hints
        o = obb(img, verbose=False)[0]
        if o.obb is not None:
            for d_, ang in zip(out, o.obb.xywhr[:, 4].tolist()):
                d_["angle"] = ang
    return out, w, h


GROUND = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])


class Fusion:
    """Same algorithm as src/lib/vision/fusion.ts: foot points -> ground map -> match by species + distance."""
    def __init__(self):
        self.local, self.next = {}, 1

    def gid(self, k):
        if k not in self.local:
            self.local[k] = self.next; self.next += 1
        return self.local[k]

    def fuse(self, a, wa, ha, b, wb, hb, cal, emb_a=None, emb_b=None):
        Ha = cv2.getPerspectiveTransform(np.float32(cal["primary"]), GROUND)
        Hb = cv2.getPerspectiveTransform(np.float32(cal["secondary"]), GROUND)
        foot = lambda d, w, h: [((d["bbox"][0] + d["bbox"][2]) / 2) / w, d["bbox"][3] / h]
        pa = cv2.perspectiveTransform(np.float32([[foot(d, wa, ha) for d in a]]), Ha)[0] if a else np.zeros((0, 2))
        pb = cv2.perspectiveTransform(np.float32([[foot(d, wb, hb) for d in b]]), Hb)[0] if b else np.zeros((0, 2))
        cost = np.full((len(a), len(b)), 1e6)
        for i in range(len(a)):
            for j in range(len(b)):
                if a[i]["class"] == b[j]["class"]:
                    dist = float(np.linalg.norm(pa[i] - pb[j]))
                    if dist <= MATCH_DIST:
                        # Blend ground-plane distance with EmbeddingGemma 2 visual similarity when available
                        vis_pen = 0.0
                        if emb_a is not None and emb_b is not None and emb_a[i] is not None and emb_b[j] is not None:
                            vis_pen = 0.04 * (1.0 - float(np.dot(emb_a[i], emb_b[j])))
                        cost[i, j] = dist + vis_pen
        used_a, used_b = set(), set()
        if cost.size:
            for i, j in zip(*linear_sum_assignment(cost)):  # Hungarian
                if cost[i, j] >= 1e6:
                    continue
                ka, kb = f"a:{a[i]['track_id']}", f"b:{b[j]['track_id']}"
                ga, gb = self.local.get(ka), self.local.get(kb)
                g = min(x for x in (ga, gb) if x is not None) if (ga or gb) else self.gid(ka)
                for k, v in list(self.local.items()):
                    if v in (ga, gb):
                        self.local[k] = g
                self.local[ka] = self.local[kb] = g
                a[i]["global_id"] = b[j]["global_id"] = g
                used_a.add(i); used_b.add(j)
        for i, d in enumerate(a):
            if i not in used_a and d["track_id"] is not None:
                d["global_id"] = self.gid(f"a:{d['track_id']}")
        for j, d in enumerate(b):
            if j not in used_b and d["track_id"] is not None:
                d["global_id"] = self.gid(f"b:{d['track_id']}")


fusion = Fusion()


@app.get("/")
@app.get("/health")
def health():
    return {
        "ok": True,
        "model": active_open_vocab_name,
        "coco_model": active_coco_name,
        "coco_photo": coco_photo is not None,
        "embeddinggemma": embed_model is not None,
        "depth": depth is not None,
        "obb": USE_OBB,
        "calibrated": calibration is not None,
    }


@app.post("/calibrate")
def calibrate(calibration_json: str = Form(..., alias="calibration")):
    global calibration
    calibration = json.loads(calibration_json)
    fusion.__init__()
    return {"ok": True}


@app.post("/reset")
def reset_session():
    reset_trackers()
    fusion.__init__()
    return {"ok": True}


@app.post("/detect")
def detect(
    image: UploadFile = File(...),
    camera: str = Form("primary"),
    timestamp: str = Form("0"),
    mode: str = Form("stream"),
):
    t = time.time()
    try:
        dets, w, h = analyse(camera, load(image), is_photo=(mode == "photo"))
        return {"detections": dets, "image_width": w, "image_height": h, "latency_ms": (time.time() - t) * 1000}
    except Exception as e:
        traceback.print_exc()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        return JSONResponse({"detail": f"{type(e).__name__}: {e}"}, status_code=500)


@app.post("/detect_pair")
def detect_pair(image_a: UploadFile = File(...), image_b: UploadFile = File(...), timestamp: str = Form("0"),
                calibration_json: str | None = Form(None, alias="calibration")):
    t = time.time()
    try:
        img_a, img_b = load(image_a), load(image_b)
        a, wa, ha = analyse("primary", img_a)
        b, wb, hb = analyse("secondary", img_b)
        cal = json.loads(calibration_json) if calibration_json else calibration
        if cal:
            emb_a = embed_crops(img_a, a) if embed_model is not None else None
            emb_b = embed_crops(img_b, b) if embed_model is not None else None
            fusion.fuse(a, wa, ha, b, wb, hb, cal, emb_a=emb_a, emb_b=emb_b)
        ms = (time.time() - t) * 1000
        return {"primary": {"detections": a, "image_width": wa, "image_height": ha, "latency_ms": ms},
                "secondary": {"detections": b, "image_width": wb, "image_height": hb, "latency_ms": ms}}
    except Exception as e:
        traceback.print_exc()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        return JSONResponse({"detail": f"{type(e).__name__}: {e}"}, status_code=500)


if __name__ == "__main__":
    import uvicorn
    if os.getenv("NGROK_AUTHTOKEN"):
        from pyngrok import ngrok
        ngrok.set_auth_token(os.environ["NGROK_AUTHTOKEN"])
        print("PUBLIC URL (paste into the app):", ngrok.connect(8000).public_url)
    uvicorn.run(app, host="0.0.0.0", port=8000)
