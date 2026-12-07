import { describe, expect, it } from "vitest";
import { normalizeResult, validatePhoto } from "./schema";
describe("pasture photo estimates", () => {
  it("keeps visible species estimates and totals without frame counting", () => {
    const r = normalizeResult({ animals: [{ species: "Хонь", count: 4, confidence: "high" }, { species: "Адуу", count: 2, confidence: "medium" }], notes: "" });
    expect(r.animals.reduce((n, a) => n + a.count, 0)).toBe(6);
  });
  it("rejects negative or fractional estimates", () => {
    for (const count of [-1, 1.5]) expect(() => normalizeResult({ animals: [{ species: "Хонь", count, confidence: "low" }], notes: "" })).toThrow();
  });
  it("rejects duplicate species", () => {
    expect(() => normalizeResult({ animals: Array(2).fill({ species: "Хонь", count: 1, confidence: "high" }), notes: "" })).toThrow();
  });
  it("accepts photos but rejects empty or non-image files", () => {
    expect(validatePhoto({ size: 1024, type: "image/jpeg" })).toBeNull();
    expect(validatePhoto({ size: 0, type: "image/png" })).not.toBeNull();
    expect(validatePhoto({ size: 100, type: "text/plain" })).not.toBeNull();
  });
});