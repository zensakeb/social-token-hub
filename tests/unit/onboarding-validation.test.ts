import { describe, expect, it } from "vitest";
import { CURRENT_TERMS_VERSION } from "@/lib/compliance/risk-disclosure";
import { profileOnboardingSchema } from "@/lib/validation";

const basePayload = {
  displayName: "Creator Tester",
  phone: "01712345678",
  bkashNumber: "01712345678",
  socialHandles: {
    instagram: "@creator_tester",
  },
  termsVersion: CURRENT_TERMS_VERSION,
  acknowledgePlatformRisk: true,
  acknowledgeTokenRules: true,
};

describe("profileOnboardingSchema OTP validation (src/lib/validation.ts)", () => {
  it("accepts valid 6-digit otpCode and trims surrounding whitespace", () => {
    const parsed = profileOnboardingSchema.safeParse({
      ...basePayload,
      otpCode: " 123456 ",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.otpCode).toBe("123456");
    }
  });

  it("normalizes omitted or empty otpCode to undefined for backend verification", () => {
    const omitted = profileOnboardingSchema.safeParse(basePayload);
    expect(omitted.success).toBe(true);
    if (omitted.success) {
      expect(omitted.data.otpCode).toBeUndefined();
    }

    const empty = profileOnboardingSchema.safeParse({
      ...basePayload,
      otpCode: "",
    });
    expect(empty.success).toBe(true);
    if (empty.success) {
      expect(empty.data.otpCode).toBeUndefined();
    }
  });

  it("rejects malformed otpCode values", () => {
    for (const invalid of ["123", "1234567", "abcdef", "12 345", "12345a"]) {
      const parsed = profileOnboardingSchema.safeParse({
        ...basePayload,
        otpCode: invalid,
      });
      expect(parsed.success).toBe(false);
    }
  });
});
