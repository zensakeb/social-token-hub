import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEST_DATABASE_URL,
  assertIsolatedTestDatabaseUrl,
} from "../setup";
import { calculateCampaignFee, calculateWithdrawalBreakdown } from "@/lib/economics";

describe("Step 1 smoke & test database isolation guard", () => {
  it("loads isolated test environment on port 5433", () => {
    expect(process.env.DATABASE_URL).toBe(DEFAULT_TEST_DATABASE_URL);
    expect(() =>
      assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL)
    ).not.toThrow();
  });

  it("refuses Neon, remote, non-5433, and non-test database URLs", () => {
    expect(() =>
      assertIsolatedTestDatabaseUrl(
        "postgresql://user:pass@ep-cool-rain-12345.us-east-1.aws.neon.tech/neondb?sslmode=require"
      )
    ).toThrow(/non-local host/i);

    expect(() =>
      assertIsolatedTestDatabaseUrl(
        "postgresql://social_token:pass@127.0.0.1:5432/social_token_hub"
      )
    ).toThrow(/port 5433/i);

    expect(() =>
      assertIsolatedTestDatabaseUrl(
        "postgresql://social_token:pass@localhost:5433/social_token_hub"
      )
    ).toThrow(/contain "test"/i);
  });

  it("resolves @/* path aliases to application modules", () => {
    const campaignFee = calculateCampaignFee(12000);
    expect(campaignFee.platformFee).toBe(1000);
    expect(campaignFee.isCapped).toBe(true);

    const wd = calculateWithdrawalBreakdown(2000, 0.1);
    expect(wd.netTokens).toBe(1950);
    expect(wd.bdtAmount).toBe("195.00");
  });
});
