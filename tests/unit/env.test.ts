import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";

const baseEnv: Record<string, string | undefined> = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://postgres:pass@127.0.0.1:5433/app_test",
  JWT_SECRET: "jwt-secret-key-minimum-32-chars-012345",
  GOOGLE_CLIENT_ID: "google-client-id",
  GOOGLE_CLIENT_SECRET: "google-client-secret",
  NEXT_PUBLIC_APP_URL: "https://app.example.com",
};

const validProdEnv: Record<string, string | undefined> = {
  ...baseEnv,
  NODE_ENV: "production",
  VERCEL: "1",
  UPSTASH_REDIS_REST_URL: "https://test-instance.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "upstash-rest-token",
  RATE_LIMIT_KEY_PEPPER: "pepper-secret-minimum-32-characters-999",
  RATE_LIMIT_TRUSTED_PROXY: "auto",
};

describe("env validation for distributed rate limiting and trusted proxy", () => {
  it("allows dev/test environments without Upstash or VERCEL=1", () => {
    const parsed = parseEnv(baseEnv);
    expect(parsed.NODE_ENV).toBe("test");
    expect(parsed.RATE_LIMIT_TRUSTED_PROXY).toBe("auto");
  });

  it("allows loopback http:// Upstash bridge URL in test/dev only", () => {
    const parsed = parseEnv({
      ...baseEnv,
      UPSTASH_REDIS_REST_URL: "http://127.0.0.1:8079",
      UPSTASH_REDIS_REST_TOKEN: "bridge-token",
    });
    expect(parsed.UPSTASH_REDIS_REST_URL).toBe("http://127.0.0.1:8079");
  });

  it("rejects non-loopback http:// Redis URL outside production", () => {
    expect(() =>
      parseEnv({
        ...baseEnv,
        UPSTASH_REDIS_REST_URL: "http://redis.internal:8080",
        UPSTASH_REDIS_REST_TOKEN: "token",
      })
    ).toThrow(/https:\/\/ \(or http:\/\/ on localhost\/127\.0\.0\.1/);
  });

  it("accepts verified Vercel production configuration with auto or vercel", () => {
    expect(parseEnv(validProdEnv).VERCEL).toBe("1");
    expect(
      parseEnv({ ...validProdEnv, RATE_LIMIT_TRUSTED_PROXY: "vercel" })
        .RATE_LIMIT_TRUSTED_PROXY
    ).toBe("vercel");
  });

  it("rejects production outside Vercel even when RATE_LIMIT_TRUSTED_PROXY=vercel", () => {
    expect(() =>
      parseEnv({
        ...validProdEnv,
        VERCEL: undefined,
        RATE_LIMIT_TRUSTED_PROXY: "auto",
      })
    ).toThrow(/VERCEL="1"/);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        VERCEL: undefined,
        RATE_LIMIT_TRUSTED_PROXY: "vercel",
      })
    ).toThrow(/VERCEL="1"/);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        VERCEL: "0",
        RATE_LIMIT_TRUSTED_PROXY: "vercel",
      })
    ).toThrow(/VERCEL="1"/);
  });

  it("rejects RATE_LIMIT_TRUSTED_PROXY=dev-headers in production even on Vercel", () => {
    expect(() =>
      parseEnv({
        ...validProdEnv,
        RATE_LIMIT_TRUSTED_PROXY: "dev-headers",
      })
    ).toThrow(/dev-headers.*forbidden/i);
  });

  it("rejects RATE_LIMIT_TRUSTED_PROXY=vercel outside production without VERCEL=1", () => {
    expect(() =>
      parseEnv({
        ...baseEnv,
        RATE_LIMIT_TRUSTED_PROXY: "vercel",
        VERCEL: undefined,
      })
    ).toThrow(/requires VERCEL="1"/);
  });

  it("requires Upstash https URL, token, and distinct 32+ char pepper in production", () => {
    expect(() =>
      parseEnv({ ...validProdEnv, UPSTASH_REDIS_REST_URL: undefined })
    ).toThrow(/UPSTASH_REDIS_REST_URL/);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        UPSTASH_REDIS_REST_URL: "http://127.0.0.1:8079",
      })
    ).toThrow(/https:\/\//);

    expect(() =>
      parseEnv({ ...validProdEnv, UPSTASH_REDIS_REST_TOKEN: undefined })
    ).toThrow(/UPSTASH_REDIS_REST_TOKEN/);

    expect(() =>
      parseEnv({ ...validProdEnv, RATE_LIMIT_KEY_PEPPER: "short" })
    ).toThrow(/RATE_LIMIT_KEY_PEPPER/);

    expect(() =>
      parseEnv({
        ...validProdEnv,
        RATE_LIMIT_KEY_PEPPER: validProdEnv.JWT_SECRET,
      })
    ).toThrow(/distinct from JWT_SECRET/);
  });
});
