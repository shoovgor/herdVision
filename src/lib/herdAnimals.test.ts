import { describe, expect, it } from "vitest";
import {
  classifyMongolianCoat,
  computeCountDropAlert,
  l2Normalize,
  matchDetectionsToRoster,
  type CroppedAnimalCandidate,
  type RegisteredAnimal,
} from "./herdAnimals";
import type { PastureRecord } from "./records";

function makeVec(dim: number, peakIdx: number): number[] {
  const arr = new Array<number>(dim).fill(0.02);
  arr[peakIdx] = 1;
  arr[(peakIdx + 1) % dim] = 0.6;
  return l2Normalize(arr);
}

describe("HerdReId & Missing-Animal Alerts", () => {
  it("matches registered animals by EmbeddingGemma 2 vector and flags unseen animals as missing", () => {
    const embHorse1 = makeVec(64, 3);
    const embHorse2 = makeVec(64, 25);
    const embCow1 = makeVec(64, 48);

    const roster: RegisteredAnimal[] = [
      {
        id: "h1",
        name: "Хүрэн Адуу #1",
        species: "horse",
        coatLabel: "Хүрэн / Хээр",
        cropUrl: "",
        embedding: embHorse1,
        coatSignature: makeVec(48, 2),
        seenCount: 3,
        notes: "",
        lastSeenAt: 1000,
        createdAt: 500,
      },
      {
        id: "h2",
        name: "Хар Адуу #2",
        species: "horse",
        coatLabel: "Хар / Бараан",
        cropUrl: "",
        embedding: embHorse2,
        coatSignature: makeVec(48, 19),
        seenCount: 2,
        notes: "",
        lastSeenAt: 1000,
        createdAt: 500,
      },
      {
        id: "c1",
        name: "Алаг Үхэр #1",
        species: "cattle",
        coatLabel: "Алаг",
        cropUrl: "",
        embedding: embCow1,
        coatSignature: makeVec(48, 35),
        seenCount: 4,
        notes: "",
        lastSeenAt: 1000,
        createdAt: 500,
      },
    ];

    // Today's photo contains Horse #1, Cow #1, and a brand-new Sheep — Horse #2 is missing!
    const candidates: CroppedAnimalCandidate[] = [
      {
        detectionIndex: 0,
        detection: {
          bbox: [0.1, 0.2, 0.25, 0.45],
          species: "horse",
          confidence: 0.91,
          trackId: 1,
          embedding: embHorse1,
        },
        cropDataUrl: "",
        coatSignature: makeVec(48, 2),
        coatLabel: "Хүрэн / Хээр",
      },
      {
        detectionIndex: 1,
        detection: {
          bbox: [0.4, 0.3, 0.6, 0.55],
          species: "cattle",
          confidence: 0.88,
          trackId: 2,
          embedding: embCow1,
        },
        cropDataUrl: "",
        coatSignature: makeVec(48, 35),
        coatLabel: "Алаг",
      },
      {
        detectionIndex: 2,
        detection: {
          bbox: [0.7, 0.4, 0.82, 0.6],
          species: "sheep",
          confidence: 0.84,
          trackId: 3,
          embedding: makeVec(64, 11),
        },
        cropDataUrl: "",
        coatSignature: makeVec(48, 10),
        coatLabel: "Цагаан / Цайвар",
      },
    ];

    const report = matchDetectionsToRoster(roster, candidates);
    expect(report.matched.map((m) => m.animal.id).sort()).toEqual(["c1", "h1"]);
    expect(report.missing.map((m) => m.name)).toEqual(["Хар Адуу #2"]);
    expect(report.unregisteredIndices).toEqual([2]);
  });

  it("detects species count drops for identical white sheep compared to previous saved record", () => {
    const prev: PastureRecord = {
      id: "rec-1",
      createdAt: 10000,
      photoUrl: "",
      total: 136,
      notes: "",
      animals: [
        { species: "Бог мал (Хонь, ямаа)", count: 135, confidence: "high" },
        { species: "Адуу", count: 1, confidence: "high" },
      ],
    };

    const alert = computeCountDropAlert(
      [
        { species: "Хонь", count: 133 },
        { species: "Адуу", count: 1 },
      ],
      prev,
    );

    expect(alert).not.toBeNull();
    expect(alert?.totalMissing).toBe(2);
    expect(alert?.drops).toEqual([
      {
        label: "Бог мал (Хонь, ямаа)",
        previous: 135,
        current: 133,
        missing: 2,
      },
    ]);
  });

  it("classifies Mongolian coat descriptions accurately", () => {
    expect(classifyMongolianCoat(0.85, 0.84, 0.82, 0.05, 0.01, 0.9)).toBe("Цагаан / Цайвар");
    expect(classifyMongolianCoat(0.12, 0.11, 0.11, 0.04, 0.9, 0.0)).toBe("Хар / Бараан");
    expect(classifyMongolianCoat(0.48, 0.28, 0.18, 0.08, 0.2, 0.1)).toBe("Хүрэн / Хээр");
    expect(classifyMongolianCoat(0.45, 0.44, 0.43, 0.28, 0.35, 0.35)).toBe("Алаг");
  });
});
