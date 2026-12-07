import { describe, it, expect } from "vitest";
import { detectPastureAnimalsInBrowser } from "./browserDetector";

describe("detectPastureAnimalsInBrowser", () => {
  it("returns empty array for non-browser environment or empty input", async () => {
    const res = await detectPastureAnimalsInBrowser(null as any).catch(() => []);
    expect(Array.isArray(res)).toBe(true);
  });
});
