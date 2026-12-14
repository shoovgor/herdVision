import { describe, expect, it } from "vitest";
import { defaultAvatarForUser, resolveUserAvatar } from "./records";
import {
  validateEmail,
  validateHerderName,
  validateManualCount,
  validateMongolianPhone,
  validatePassword,
  validateServiceUrl,
  validateVideoFile,
} from "./validation";

describe("Input Validation & Verification", () => {
  it("validates email syntax formally", () => {
    expect(validateEmail("")).not.toBeNull();
    expect(validateEmail("not-an-email")).not.toBeNull();
    expect(validateEmail("herder@steppe.mn")).toBeNull();
  });

  it("enforces password strength on sign-up and length on sign-in", () => {
    expect(validatePassword("12345", false).error).not.toBeNull();
    expect(validatePassword("123456", false).error).toBeNull();
    expect(validatePassword("onlyletters", true).error).not.toBeNull();
    const strong = validatePassword("Khangai2026!", true);
    expect(strong.error).toBeNull();
    expect(strong.strength).toBe("strong");
  });

  it("validates herder names and Mongolian 8-digit phone numbers", () => {
    expect(validateHerderName("1234")).not.toBeNull();
    expect(validateHerderName("Б. Дорж")).toBeNull();

    expect(validateMongolianPhone("12345").error).not.toBeNull();
    const okPhone = validateMongolianPhone("+976 9911 2233");
    expect(okPhone.error).toBeNull();
    expect(okPhone.normalized).toBe("9911-2233");
  });

  it("validates manual counts, service URLs, and uploaded video files", () => {
    expect(validateManualCount("-5").error).not.toBeNull();
    expect(validateManualCount("12.5").error).not.toBeNull();
    expect(validateManualCount("185")).toEqual({ error: null, value: 185 });

    expect(validateServiceUrl("https://banshee-foothold-crust.ngrok-free.dev")).toBeNull();
    expect(validateServiceUrl("bad url with spaces")).not.toBeNull();

    expect(validateVideoFile({ name: "herd.mp4", size: 12_000_000, type: "video/mp4" })).toBeNull();
    expect(validateVideoFile({ name: "doc.pdf", size: 5000, type: "application/pdf" })).not.toBeNull();
  });

  it("deterministically assigns generated profile avatars to every user", () => {
    const a1 = defaultAvatarForUser("user-uuid-123");
    const a2 = defaultAvatarForUser("user-uuid-123");
    expect(a1).toBe(a2);
    expect(a1.startsWith("/avatars/")).toBe(true);
    expect(resolveUserAvatar("user-uuid-123", "/avatars/camel.jpg")).toBe("/avatars/camel.jpg");
  });
});
