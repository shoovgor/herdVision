import { describe, expect, it } from "vitest";
import { computeCalloutPlacement, resolveTourScope, tourStorageKey } from "./OnboardingTour";

describe("OnboardingTour scope & responsive callout placement", () => {
  it("resolves a dedicated tour scope for every screen including profile and sign-in", () => {
    expect(resolveTourScope("/", "")).toBe("dashboard");
    expect(resolveTourScope("/", "?view=stream&mode=camera")).toBe("stream");
    expect(resolveTourScope("/photo", "")).toBe("photo");
    expect(resolveTourScope("/account", "")).toBe("account");
    expect(resolveTourScope("/auth", "")).toBe("auth");
    expect(tourStorageKey("account")).toBe("herdvision.tour.v2.account");
  });

  it("places callout below upper targets, above lower targets, and bottom-docks tall mobile targets within viewport bounds", () => {
    // Upper navbar button on desktop -> callout placed below with top pointer arrow
    const below = computeCalloutPlacement({ top: 12, left: 900, width: 90, height: 34 }, 1280, 800);
    expect(below.arrowSide).toBe("top");
    expect(below.top).toBe(60);
    expect(below.left + below.width).toBeLessThanOrEqual(1268);

    // Lower card near bottom of screen -> callout placed above with bottom pointer arrow
    const above = computeCalloutPlacement({ top: 560, left: 200, width: 320, height: 180 }, 1024, 768);
    expect(above.arrowSide).toBe("bottom");
    expect(above.bottom).toBeGreaterThan(200);

    // Tall video stage on a 360x640 mobile phone -> safely bottom-docked inside [12..348]
    const mobileTall = computeCalloutPlacement({ top: 70, left: 12, width: 336, height: 460 }, 360, 640);
    expect(mobileTall.arrowSide).toBe("none");
    expect(mobileTall.bottom).toBe(14);
    expect(mobileTall.left).toBe(12);
    expect(mobileTall.width).toBe(336);
  });
});
