import { z } from "zod";

export const PHOTO = { MAX_BYTES: 10 * 1024 * 1024, ACCEPT: "image/jpeg,image/png,image/webp" } as const;
export const pastureSchema = z.object({
  animals: z.array(z.object({ species: z.string(), count: z.number(), confidence: z.enum(["high", "medium", "low"]) })),
  notes: z.string(),
});
export type PastureResult = z.infer<typeof pastureSchema>;
export function validatePhoto(file: { size: number; type: string }) {
  if (!PHOTO.ACCEPT.split(",").includes(file.type)) return "JPG, PNG эсвэл WebP зураг сонгоно уу.";
  if (!file.size || file.size > PHOTO.MAX_BYTES) return "Зураг 10 МБ-аас бага, хоосон биш байх ёстой.";
  return null;
}
export function normalizeResult(input: unknown): PastureResult {
  const parsed = pastureSchema.parse(input);
  const seen = new Set<string>();
  for (const animal of parsed.animals) {
    if (!Number.isSafeInteger(animal.count) || animal.count < 0 || seen.has(animal.species)) throw new Error("Invalid animal estimate");
    seen.add(animal.species);
  }
  return { ...parsed, animals: parsed.animals.filter(a => a.count > 0) };
}
