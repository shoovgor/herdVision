import type { Species } from "./types";

export const VISION = {
  /** Frames a track must be seen before it counts as a unique animal (filters flicker). */
  MIN_TRACK_HITS: 3,
  /** Detections below this confidence are drawn but never counted. */
  MIN_CONFIDENCE: 0.28,
  /** Average confidence under this marks the session as uncertain. */
  UNCERTAIN_CONFIDENCE: 0.45,
  FRAME_INTERVAL_MS: 80,
  JPEG_QUALITY: 0.82,
  CAPTURE_WIDTH: 1280,
  REQUEST_TIMEOUT_MS: 15000,
  PHOTO_TIMEOUT_MS: 120000,
  MAX_CONSECUTIVE_ERRORS: 5,
  /** Max ground-map distance (unit square between the 4 marks) for two views to be one animal. */
  FUSION_MATCH_DIST: 0.08,
  /** Mask overlap with a nearer animal above this marks it occluded (service side). */
  OCCLUSION_OVERLAP: 0.15,
} as const;

export const STORAGE_KEYS = { inferenceUrl: "herdvision.inferenceUrl", calibration: "herdvision.calibration" } as const;

export const SPECIES_LABEL: Record<Species, string> = {
  horse: "Адуу",
  cattle: "Үхэр",
  sheep: "Хонь",
  goat: "Ямаа",
  camel: "Тэмээ",
};

export const SPECIES_LIST = Object.keys(SPECIES_LABEL) as Species[];

/** COCO / custom / sub-type class names that map to our Mongolian 5-species. */
export const CLASS_ALIASES: Record<string, Species> = {
  horse: "horse",
  foal: "horse",
  mare: "horse",
  stallion: "horse",
  pony: "horse",
  cow: "cattle",
  cattle: "cattle",
  calf: "cattle",
  bull: "cattle",
  ox: "cattle",
  sheep: "sheep",
  lamb: "sheep",
  ram: "sheep",
  ewe: "sheep",
  goat: "goat",
  kid: "goat",
  billy: "goat",
  camel: "camel",
  dromedary: "camel",
};
