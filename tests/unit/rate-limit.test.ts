import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MULTI_POLICY_LUA,
  type RateLimitRule,
  deriveRateLimitKey,
  enforceRateLimit,
  resetInMemoryRateLimitsForTests,
} from "@/lib/rate-limit";
import {
  Resp2CommandError,
  decodeResp2Frame,
  encodeResp2Command,
} from "../helpers/redis-rest-bridge";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetInMemoryRateLimitsForTests();
});

describe("rate-limit HMAC privacy & fail-closed production handling", () => {
  it("derives domain-separated HMAC-SHA256 keys without exposing raw identifiers", () => {
    const rawIp = "v4:198.51.100.77";
    const rawPhone = "01712345678";
    const pepper = "unit-test-pepper-at-least-32-chars-long-001";

    const ipKey = deriveRateLimitKey("login:ip", rawIp, pepper);
    const otpIpKey = deriveRateLimitKey("otp_send:ip", rawIp, pepper);
    const phoneKey = deriveRateLimitKey("login:phone_fail", rawPhone, pepper);

    expect(ipKey).toMatch(/^rl:v1:login:ip:[a-f0-9]{64}$/);
    expect(ipKey).not.toBe(otpIpKey);
    expect(ipKey).not.toContain("198.51.100.77");
    expect(phoneKey).not.toContain(rawPhone);
  });

  it("sends single-RTT EVAL JSON payload with hashed keys and Redis TIME script", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://mock.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-secret-token");
    vi.stubEnv(
      "RATE_LIMIT_KEY_PEPPER",
      "unit-test-pepper-at-least-32-chars-long-002"
    );

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: [1, 0, 0, 9] }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "otp_send:user",
          identifier: "user-secret-id-123",
          limit: 5,
          windowMs: 60_000,
        },
        {
          mode: "sliding",
          scope: "otp_send:ip",
          identifier: "v4:203.0.113.99",
          limit: 60,
          windowMs: 60_000,
        },
      ],
    });

    expect(res).toEqual({ status: "allowed", remaining: 9 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://mock.upstash.io");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer upstash-secret-token");
    const parsedBody = JSON.parse(init.body as string);
    expect(parsedBody[0]).toBe("EVAL");
    expect(parsedBody[1]).toBe(MULTI_POLICY_LUA);
    expect(parsedBody[2]).toBe(2);
    expect(parsedBody[3]).toMatch(/^rl:v1:otp_send:user:[a-f0-9]{64}$/);
    expect(parsedBody[4]).toMatch(/^rl:v1:otp_send:ip:[a-f0-9]{64}$/);
    expect(init.body).not.toContain("user-secret-id-123");
    expect(init.body).not.toContain("203.0.113.99");
  });

  it("fails closed in production without falling back to memory when Redis is unconfigured or unreachable", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv(
      "RATE_LIMIT_KEY_PEPPER",
      "unit-test-pepper-at-least-32-chars-long-003"
    );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const unconfigured = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "login:ip",
          identifier: "v4:198.51.100.1",
          limit: 10,
          windowMs: 60_000,
        },
      ],
      onBackendError: "fail-closed",
    });
    expect(unconfigured).toEqual({
      status: "unavailable",
      reason: "RATE_LIMIT_UNAVAILABLE",
    });

    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://mock.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-secret-token");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"))
    );
    const networkFail = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "login:ip",
          identifier: "v4:198.51.100.1",
          limit: 10,
          windowMs: 60_000,
        },
      ],
      onBackendError: "fail-closed",
    });
    expect(networkFail.status).toBe("unavailable");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Upstream error", { status: 500 }))
    );
    const http500 = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "login:ip",
          identifier: "v4:198.51.100.1",
          limit: 10,
          windowMs: 60_000,
        },
      ],
      onBackendError: "fail-closed",
    });
    expect(http500.status).toBe("unavailable");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "ERR script failure" }), {
          status: 400,
        })
      )
    );
    const failOpen = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "oauth_init:ip",
          identifier: "v4:198.51.100.1",
          limit: 60,
          windowMs: 60_000,
        },
      ],
      onBackendError: "fail-open",
    });
    expect(failOpen).toEqual({ status: "allowed", remaining: 0 });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("rejects missing, short, and JWT_SECRET-matching production peppers without dev fallback", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://mock.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-secret-token");
    vi.stubEnv("JWT_SECRET", "shared-jwt-secret-that-must-not-be-reused-32chars");

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const slidingRule: RateLimitRule = {
      mode: "sliding",
      scope: "login:ip",
      identifier: "v4:198.51.100.1",
      limit: 10,
      windowMs: 60_000,
    };

    // Missing pepper
    vi.stubEnv("RATE_LIMIT_KEY_PEPPER", "");
    expect(
      await enforceRateLimit({
        rules: [slidingRule],
        onBackendError: "fail-closed",
      })
    ).toEqual({ status: "unavailable", reason: "RATE_LIMIT_UNAVAILABLE" });

    // Short pepper (< 32 chars)
    vi.stubEnv("RATE_LIMIT_KEY_PEPPER", "short-pepper-31-chars-012345678");
    expect(
      await enforceRateLimit({
        rules: [slidingRule],
        onBackendError: "fail-closed",
      })
    ).toEqual({ status: "unavailable", reason: "RATE_LIMIT_UNAVAILABLE" });

    // Matches JWT_SECRET (>= 32 chars)
    vi.stubEnv(
      "RATE_LIMIT_KEY_PEPPER",
      "shared-jwt-secret-that-must-not-be-reused-32chars"
    );
    expect(
      await enforceRateLimit({
        rules: [slidingRule],
        onBackendError: "fail-closed",
      })
    ).toEqual({ status: "unavailable", reason: "RATE_LIMIT_UNAVAILABLE" });

    // Fail-open rule still honors explicit fail-open on invalid production pepper
    expect(
      await enforceRateLimit({
        rules: [
          {
            mode: "sliding",
            scope: "oauth_init:ip",
            identifier: "v4:198.51.100.1",
            limit: 60,
            windowMs: 60_000,
          },
        ],
        onBackendError: "fail-open",
      })
    ).toEqual({ status: "allowed", remaining: 0 });

    // Must never hit Redis REST endpoint with invalid pepper
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
  });

  it("validates rate-limit rules deterministically before Redis EVAL or memory mutation", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://mock.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-secret-token");
    vi.stubEnv(
      "RATE_LIMIT_KEY_PEPPER",
      "unit-test-pepper-at-least-32-chars-long-004"
    );

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const invalidRules: unknown[] = [
      {
        mode: "sliding",
        scope: "   ",
        identifier: "v4:198.51.100.1",
        limit: 5,
        windowMs: 60_000,
      },
      {
        mode: "sliding",
        scope: "login:ip",
        identifier: "",
        limit: 5,
        windowMs: 60_000,
      },
      {
        mode: "sliding",
        scope: "login:ip",
        identifier: "v4:198.51.100.1",
        limit: 0,
        windowMs: 60_000,
      },
      {
        mode: "sliding",
        scope: "login:ip",
        identifier: "v4:198.51.100.1",
        limit: 1.5,
        windowMs: 60_000,
      },
      {
        mode: "sliding",
        scope: "login:ip",
        identifier: "v4:198.51.100.1",
        limit: 5,
        windowMs: Number.NaN,
      },
      {
        mode: "sliding",
        scope: "login:ip",
        identifier: "v4:198.51.100.1",
        limit: 5,
        windowMs: 60_000,
        write: "true",
      },
      {
        mode: "progressive",
        scope: "login:phone_fail",
        identifier: "01712345678",
        windowMs: 900_000,
        hardCeilingCount: 0,
        softThreshold: 0,
        baseCooldownMs: 2_000,
        maxCooldownMs: 30_000,
      },
      {
        mode: "progressive",
        scope: "login:phone_fail",
        identifier: "01712345678",
        windowMs: 900_000,
        hardCeilingCount: 5,
        softThreshold: 6,
        baseCooldownMs: 2_000,
        maxCooldownMs: 30_000,
      },
      {
        mode: "progressive",
        scope: "login:phone_fail",
        identifier: "01712345678",
        windowMs: 900_000,
        hardCeilingCount: 10,
        softThreshold: 3,
        baseCooldownMs: 30_000,
        maxCooldownMs: 10_000,
      },
      {
        mode: "fixed-window",
        scope: "login:ip",
        identifier: "v4:198.51.100.1",
        limit: 5,
        windowMs: 60_000,
      },
      {
        mode: "sliding",
        scope: "s".repeat(65),
        identifier: "v4:198.51.100.1",
        limit: 5,
        windowMs: 60_000,
      },
      {
        mode: "sliding",
        scope: "login:ip",
        identifier: "u".repeat(257),
        limit: 5,
        windowMs: 60_000,
      },
    ];

    for (const badRule of invalidRules) {
      await expect(
        enforceRateLimit({
          rules: [badRule as RateLimitRule],
          onBackendError: "fail-open",
        })
      ).rejects.toThrow();
    }

    // Rejects more than 10 rules before Redis EVAL
    const elevenRules: RateLimitRule[] = Array.from({ length: 11 }, (_, i) => ({
      mode: "sliding",
      scope: `rule_${i}`,
      identifier: "v4:198.51.100.1",
      limit: 5,
      windowMs: 60_000,
    }));
    await expect(
      enforceRateLimit({
        rules: elevenRules,
        onBackendError: "fail-open",
      })
    ).rejects.toThrow(/10/);

    // Preserves empty-array allowed behavior and accepts max boundary values (64/256/10)
    expect(await enforceRateLimit({ rules: [] })).toEqual({
      status: "allowed",
      remaining: 0,
    });

    // Even in dev in-memory mode, a valid rule paired with an oversized scope/identifier or >10 rules must not mutate memory
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");

    await expect(
      enforceRateLimit({
        rules: [
          {
            mode: "sliding",
            scope: "atomic:check",
            identifier: "v4:198.51.100.2",
            limit: 1,
            windowMs: 60_000,
          },
          {
            mode: "sliding",
            scope: "atomic:invalid",
            identifier: "v4:198.51.100.2",
            limit: -1,
            windowMs: 60_000,
          },
        ],
      })
    ).rejects.toThrow();

    await expect(
      enforceRateLimit({
        rules: [
          {
            mode: "sliding",
            scope: "atomic:check",
            identifier: "v4:198.51.100.2",
            limit: 1,
            windowMs: 60_000,
          },
          {
            mode: "sliding",
            scope: "s".repeat(65),
            identifier: "v4:198.51.100.2",
            limit: 5,
            windowMs: 60_000,
          },
        ],
      })
    ).rejects.toThrow();

    await expect(
      enforceRateLimit({
        rules: [
          {
            mode: "sliding",
            scope: "atomic:check",
            identifier: "v4:198.51.100.2",
            limit: 1,
            windowMs: 60_000,
          },
          ...Array.from({ length: 10 }, (_, i) => ({
            mode: "sliding" as const,
            scope: `extra_${i}`,
            identifier: "v4:198.51.100.2",
            limit: 5,
            windowMs: 60_000,
          })),
        ],
      })
    ).rejects.toThrow(/10/);

    // Max boundary (64-char scope, 256-char identifier, 10 rules) is accepted in memory
    const tenBoundaryRules: RateLimitRule[] = Array.from(
      { length: 10 },
      (_, i) => ({
        mode: "sliding",
        scope: i === 0 ? "s".repeat(64) : `boundary_${i}`,
        identifier: i === 0 ? "i".repeat(256) : "v4:198.51.100.99",
        limit: 2,
        windowMs: 60_000,
      })
    );
    expect(await enforceRateLimit({ rules: tenBoundaryRules })).toEqual({
      status: "allowed",
      remaining: 1,
    });

    // The valid first rule's limit=1 slot must still be unused
    const afterRejected = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "atomic:check",
          identifier: "v4:198.51.100.2",
          limit: 1,
          windowMs: 60_000,
        },
      ],
    });
    expect(afterRejected).toEqual({ status: "allowed", remaining: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("test RESP2 wire decoder & encoder", () => {
  it("decodes Simple Strings, Integers, Bulk Strings/Nulls, Nested Arrays, and Errors", () => {
    expect(decodeResp2Frame(Buffer.from("+PONG\r\n"))?.value).toBe("PONG");
    expect(decodeResp2Frame(Buffer.from(":-2\r\n"))?.value).toBe(-2);
    expect(decodeResp2Frame(Buffer.from("$-1\r\n"))?.value).toBeNull();
    expect(decodeResp2Frame(Buffer.from("*-1\r\n"))?.value).toBeNull();

    // Multi-byte UTF-8 byte length check
    const utf8Str = "বাংলা";
    const utf8Len = Buffer.byteLength(utf8Str, "utf8");
    const bulkFrame = Buffer.from(`$${utf8Len}\r\n${utf8Str}\r\n`, "utf8");
    expect(decodeResp2Frame(bulkFrame)?.value).toBe(utf8Str);

    // Incomplete chunk returns null until remainder arrives
    expect(decodeResp2Frame(bulkFrame.subarray(0, 6))).toBeNull();

    // Nested Lua tuple like {card, pttl, {member, score}}
    const nested = Buffer.from(
      "*3\r\n:2\r\n:59990\r\n*2\r\n$3\r\nm1a\r\n$4\r\n1000\r\n"
    );
    expect(decodeResp2Frame(nested)?.value).toEqual([2, 59990, ["m1a", "1000"]]);

    // Redis error reply maps to Resp2CommandError
    expect(() =>
      decodeResp2Frame(Buffer.from("-ERR unknown command 'GET'\r\n"))
    ).toThrow(Resp2CommandError);

    // Command encoder computes byte lengths cleanly
    const encoded = encodeResp2Command(["PING", utf8Str]);
    expect(encoded.toString("utf8")).toBe(
      `*2\r\n$4\r\nPING\r\n$${utf8Len}\r\n${utf8Str}\r\n`
    );
  });

  it("rejects malformed RESP2 integer, bulk-length, and array-count prefixes strictly", () => {
    const malformedFrames = [
      ":12abc\r\n",
      ":1.5\r\n",
      ":+5\r\n",
      ": 5\r\n",
      ":\r\n",
      "$3junk\r\nfoo\r\n",
      "$+2\r\nhi\r\n",
      "$-2\r\n",
      "*2extra\r\n:1\r\n:2\r\n",
      "*1.5\r\n:1\r\n",
      "*-2\r\n",
    ];

    for (const raw of malformedFrames) {
      expect(() => decodeResp2Frame(Buffer.from(raw, "utf8"))).toThrow(
        /Invalid RESP2/
      );
    }
  });
});
