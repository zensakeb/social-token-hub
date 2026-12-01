import { NextRequest } from "next/server";
import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  assertIsolatedTestDatabaseUrl,
  assertIsolatedTestRedisUrl,
} from "../setup";
import {
  LocalRedisRestBridgeHandle,
  flushTestRedisViaBridge,
  getTestRedisNowMsViaBridge,
  inspectTestRateLimitKeyViaBridge,
  pingTestRedisViaBridge,
  seedTestZsetScoresViaBridge,
  startLocalRedisRestBridge,
} from "../helpers/redis-rest-bridge";
import { SESSION_COOKIE_NAME, createUserSession, hashPassword } from "@/lib/auth";
import * as authModule from "@/lib/auth";
import {
  deriveRateLimitKey,
  enforceRateLimit,
  resetInMemoryRateLimitsForTests,
} from "@/lib/rate-limit";
import * as mailerModule from "@/lib/mailer";
import * as auditModule from "@/lib/audit";
import * as previewModule from "@/lib/preview";

const cookieJar = new Map<string, string>();
const cookieOps: string[] = [];

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
      cookieOps.push(`set:${name}`);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
      cookieOps.push(`delete:${name}`);
    },
  }),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    connection: vi.fn(async () => undefined),
  };
});

import { POST as loginPost } from "@/app/api/auth/login/route";
import { GET as googleGet } from "@/app/api/auth/google/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { POST as pingPost } from "@/app/api/auth/ping/route";
import { POST as acceptTermsPost } from "@/app/api/auth/accept-terms/route";
import { POST as onboardingPost } from "@/app/api/profile/onboarding/route";
import { PATCH as profilePatch } from "@/app/api/profile/route";
import { POST as otpSendPost } from "@/app/api/otp/send/route";
import { POST as previewPost } from "@/app/api/campaigns/preview/route";
import { CURRENT_TERMS_VERSION } from "@/lib/compliance/risk-disclosure";

const testDatabaseUrl = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

const createdUserIds: string[] = [];
let seqCounter = 40000000;
function nextPhone(): string {
  seqCounter += 1;
  return `018${String(seqCounter).slice(0, 8)}`;
}

async function createRouteUser(opts?: {
  password?: string;
  profileCompleted?: boolean;
  hasAcceptedLatestTerms?: boolean;
}) {
  const uid = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const passwordHash = opts?.password
    ? await hashPassword(opts.password)
    : await hashPassword("ValidPass!2026");

  const user = await testPrisma.user.create({
    data: {
      email: `rl-redis-${uid}@example.com`,
      name: "Redis RL User",
      displayName: opts?.profileCompleted ? "Redis RL User" : null,
      phone: nextPhone(),
      bkashNumber: nextPhone(),
      passwordHash,
      profileCompleted: opts?.profileCompleted ?? true,
      hasAcceptedLatestTerms: opts?.hasAcceptedLatestTerms ?? true,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

function resetCookieJar(token?: string) {
  cookieJar.clear();
  cookieOps.length = 0;
  if (token !== undefined) {
    cookieJar.set(SESSION_COOKIE_NAME, token);
  }
}

let bridge: LocalRedisRestBridgeHandle;

beforeAll(async () => {
  await testPrisma.$queryRaw`SELECT 1`;
  bridge = await startLocalRedisRestBridge({
    redisHost: "127.0.0.1",
    redisPort: 6380,
  });
  assertIsolatedTestRedisUrl(bridge.url);
  expect(await pingTestRedisViaBridge(bridge.url, bridge.token)).toBe("PONG");
});

beforeEach(async () => {
  resetCookieJar();
  resetInMemoryRateLimitsForTests();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", bridge.url);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", bridge.token);
  vi.stubEnv(
    "RATE_LIMIT_KEY_PEPPER",
    "integration-test-pepper-minimum-32-characters"
  );
  await flushTestRedisViaBridge(bridge.url, bridge.token);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await testPrisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }
  await testPrisma.$disconnect();
  if (bridge) {
    await flushTestRedisViaBridge(bridge.url, bridge.token).catch(() => {});
    await bridge.close();
  }
});

describe("Substep 2.9 Phase 4A real local Redis & REST bridge integration", () => {
  it("enforces test bridge security contract (allowlist, auth, method, and size cap)", async () => {
    const unauthorized = await fetch(bridge.url, {
      method: "POST",
      headers: {
        Authorization: "Bearer wrong-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["PING"]),
    });
    expect(unauthorized.status).toBe(401);

    const wrongMethod = await fetch(bridge.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${bridge.token}` },
    });
    expect(wrongMethod.status).toBe(405);

    const disallowedCmd = await fetch(bridge.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["GET", "some-key"]),
    });
    expect(disallowedCmd.status).toBe(403);

    const oversized = await fetch(bridge.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["PING", "A".repeat(40 * 1024)]),
    });
    expect(oversized.status).toBe(413);

    const rejectedContentTypes = [
      "application/jsonp",
      "application/json-patch+json",
      "application/jsonx",
      "application/json; badparam",
      "application/json;",
      "text/plain",
    ];
    for (const mime of rejectedContentTypes) {
      const badMime = await fetch(bridge.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          "Content-Type": mime,
        },
        body: JSON.stringify(["PING"]),
      });
      expect(badMime.status).toBe(415);
    }

    const missingMime = await fetch(bridge.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bridge.token}`,
      },
      body: JSON.stringify(["PING"]),
    });
    expect(missingMime.status).toBe(415);

    const validParameterized = await fetch(bridge.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(["PING"]),
    });
    expect(validParameterized.status).toBe(200);
    expect(await validParameterized.json()).toEqual({ result: "PONG" });
  });

  it("executes Phase 1 strictly read-only and never mutates sibling keys or TTLs on rejection", async () => {
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const userKey = deriveRateLimitKey("otp_send:user", "u-readonly-1", pepper);
    const ipKey = deriveRateLimitKey("otp_send:ip", "v4:198.51.100.5", pepper);
    const nowMs = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);

    // Seed user key with 1 expired entry (age 16m) + 1 active entry so Phase 2 WOULD prune it if reached
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      userKey,
      [nowMs - 16 * 60 * 1000, nowMs - 10_000],
      600_000
    );
    // Exhaust IP key (limit 2 for this direct engine check)
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      ipKey,
      [nowMs - 5_000, nowMs - 2_000],
      300_000
    );

    const beforeUser = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      userKey
    );
    const beforeIp = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      ipKey
    );

    const res = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "otp_send:user",
          identifier: "u-readonly-1",
          limit: 5,
          windowMs: 15 * 60 * 1000,
        },
        {
          mode: "sliding",
          scope: "otp_send:ip",
          identifier: "v4:198.51.100.5",
          limit: 2,
          windowMs: 15 * 60 * 1000,
        },
      ],
    });

    expect(res.status).toBe("limited");
    if (res.status === "limited") {
      expect(res.blockedScope).toBe("otp_send:ip");
    }

    const afterUser = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      userKey
    );
    const afterIp = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      ipKey
    );

    // Neither key's member list (including expired member on userKey) nor TTL changed
    expect(afterUser.entries).toEqual(beforeUser.entries);
    expect(afterIp.entries).toEqual(beforeIp.entries);
    expect(afterUser.pttl).toBeLessThanOrEqual(beforeUser.pttl);
    expect(afterIp.pttl).toBeLessThanOrEqual(beforeIp.pttl);
  });

  it("handles same-millisecond concurrent burst cleanly with unique ZSET members", async () => {
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const burstKey = deriveRateLimitKey("burst:test", "v4:198.51.100.8", pepper);

    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        enforceRateLimit({
          rules: [
            {
              mode: "sliding",
              scope: "burst:test",
              identifier: "v4:198.51.100.8",
              limit: 10,
              windowMs: 60_000,
            },
          ],
        })
      )
    );

    const allowedCount = results.filter((r) => r.status === "allowed").length;
    const limitedCount = results.filter((r) => r.status === "limited").length;
    expect(allowedCount).toBe(10);
    expect(limitedCount).toBe(5);

    const inspected = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      burstKey
    );
    expect(inspected.count).toBe(10);
  });

  it("enforces exact progressive boundaries (5, 6, 7, 25, 26) and oldest-expiry countdown", async () => {
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const phone = "01711112222";
    const failKey = deriveRateLimitKey("login:phone_fail", phone, pepper);
    const ruleBase = {
      mode: "progressive" as const,
      scope: "login:phone_fail",
      identifier: phone,
      windowMs: 3_600_000,
      hardCeilingCount: 26,
      softThreshold: 5,
      baseCooldownMs: 2_000,
      maxCooldownMs: 60_000,
      write: true,
    };

    const nowMs = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);

    // Boundary 5: 5 existing failures -> still allowed (0s delay), records #6
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      [nowMs - 500, nowMs - 400, nowMs - 300, nowMs - 200, nowMs - 100],
      3_600_000
    );
    expect((await enforceRateLimit({ rules: [ruleBase] })).status).toBe(
      "allowed"
    );
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(6);

    // Boundary 6: inside 2s cooldown -> blocked (Retry-After <= 2s), no mutation
    const at6 = await enforceRateLimit({ rules: [ruleBase] });
    expect(at6.status).toBe("limited");
    if (at6.status === "limited") {
      expect(at6.retryAfterSeconds).toBeLessThanOrEqual(2);
    }
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(6);

    // Boundary 6 -> 7 after 2s elapse, then 7 enforces 4s cooldown
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      [
        nowMs - 10_000,
        nowMs - 9_000,
        nowMs - 8_000,
        nowMs - 7_000,
        nowMs - 6_000,
        nowMs - 2_500,
      ],
      3_600_000
    );
    expect((await enforceRateLimit({ rules: [ruleBase] })).status).toBe(
      "allowed"
    );
    const at7 = await enforceRateLimit({ rules: [ruleBase] });
    expect(at7.status).toBe("limited");
    if (at7.status === "limited") {
      expect(at7.retryAfterSeconds).toBeGreaterThanOrEqual(3);
      expect(at7.retryAfterSeconds).toBeLessThanOrEqual(4);
    }

    // Boundary 25: still uses 60s max cooldown, NOT hard ceiling
    const scores25 = Array.from({ length: 24 }, (_, idx) => nowMs - (300_000 - idx * 5_000));
    scores25.push(nowMs - 100);
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      scores25,
      3_600_000
    );
    const at25Active = await enforceRateLimit({ rules: [ruleBase] });
    expect(at25Active.status).toBe("limited");
    if (at25Active.status === "limited") {
      expect(at25Active.retryAfterSeconds).toBeLessThanOrEqual(60);
    }

    // Once 61s elapse at count 25, #26 succeeds into window; then count=26 triggers ceiling based on oldest expiry
    const now2 = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);
    const scores25Aged = Array.from(
      { length: 25 },
      (_, idx) => now2 - (3_590_000 - idx * 100_000)
    );
    // Replace newest so newest is 65s ago (>60s) and oldest has ~10s left in 1h window
    scores25Aged[0] = now2 - 3_590_000;
    scores25Aged[24] = now2 - 65_000;
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      scores25Aged,
      3_600_000
    );
    expect((await enforceRateLimit({ rules: [ruleBase] })).status).toBe(
      "allowed"
    );

    const at26 = await enforceRateLimit({ rules: [ruleBase] });
    expect(at26.status).toBe("limited");
    if (at26.status === "limited") {
      expect(at26.retryAfterSeconds).toBeGreaterThanOrEqual(8);
      expect(at26.retryAfterSeconds).toBeLessThanOrEqual(11);
    }
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(26);

    // Once oldest entry ages out of 1h window, count returns to 25 and passes
    const now3 = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);
    const scoresOldestExpired = [
      now3 - 3_602_000,
      ...Array.from({ length: 25 }, (_, idx) => now3 - (1_000_000 - idx * 10_000)),
    ];
    scoresOldestExpired[25] = now3 - 65_000;
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      scoresOldestExpired,
      3_600_000
    );
    expect((await enforceRateLimit({ rules: [ruleBase] })).status).toBe(
      "allowed"
    );
  });

  it("serializes concurrent invalid login attempts atomically at boundaries 5 and 25", async () => {
    const user = await createRouteUser({ password: "CorrectPassword!2026" });
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const failKey = deriveRateLimitKey("login:phone_fail", user.phone!, pepper);
    const nowMs = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);

    // Seed 5 failures -> concurrent burst of 5 invalid logins across distinct IPs
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      [nowMs - 500, nowMs - 400, nowMs - 300, nowMs - 200, nowMs - 100],
      3_600_000
    );

    const burstAt5 = await Promise.all(
      [1, 2, 3, 4, 5].map((octet) =>
        loginPost(
          new NextRequest("http://localhost:3000/api/auth/login", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-forwarded-for": `198.51.101.${octet}`,
            },
            body: JSON.stringify({
              phone: user.phone,
              password: "WrongPassword!999",
            }),
          })
        )
      )
    );
    const statuses5 = burstAt5.map((r) => r.status).sort();
    expect(statuses5).toEqual([401, 429, 429, 429, 429]);
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(6);

    // Seed 25 failures (newest > 60s old) -> concurrent burst of 5 invalid logins hits ceiling at 26 cleanly
    const now2 = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);
    const aged25 = Array.from(
      { length: 25 },
      (_, idx) => now2 - (2_000_000 - idx * 50_000)
    );
    aged25[24] = now2 - 65_000;
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      aged25,
      3_600_000
    );

    const burstAt25 = await Promise.all(
      [11, 12, 13, 14, 15].map((octet) =>
        loginPost(
          new NextRequest("http://localhost:3000/api/auth/login", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-forwarded-for": `198.51.101.${octet}`,
            },
            body: JSON.stringify({
              phone: user.phone,
              password: "WrongPassword!999",
            }),
          })
        )
      )
    );
    const statuses25 = burstAt25.map((r) => r.status).sort();
    expect(statuses25).toEqual([401, 429, 429, 429, 429]);
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(26);
  });

  it("never lets phone-failure throttling block a correct password while login:ip still enforces per-IP limits", async () => {
    const user = await createRouteUser({ password: "RightPassword!2026" });
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const failKey = deriveRateLimitKey("login:phone_fail", user.phone!, pepper);

    // 1. Same-IP attacker generates 5 bad attempts -> legitimate correct password succeeds immediately (200)
    for (let i = 0; i < 5; i++) {
      const bad = await loginPost(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "198.51.100.50",
          },
          body: JSON.stringify({
            phone: user.phone,
            password: "WrongPassword!1",
          }),
        })
      );
      expect(bad.status).toBe(401);
    }

    const sameIpGood = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.50",
        },
        body: JSON.stringify({
          phone: user.phone,
          password: "RightPassword!2026",
        }),
      })
    );
    expect(sameIpGood.status).toBe(200);
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(0);

    // 2. Distributed attackers push phone_fail to ceiling (26 failures across IPs)
    const nowMs = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      failKey,
      Array.from({ length: 26 }, (_, idx) => nowMs - (1_000_000 - idx * 1000)),
      3_600_000
    );

    // A 27th wrong password from another IP hits 429 ceiling without incrementing beyond 26
    const blockedWrong = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.102.27",
        },
        body: JSON.stringify({
          phone: user.phone,
          password: "WrongPassword!27",
        }),
      })
    );
    expect(blockedWrong.status).toBe(429);
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(26);

    // Google OAuth remains independent
    const googleRes = await googleGet(
      new NextRequest("http://localhost:3000/api/auth/google", {
        headers: { "x-forwarded-for": "198.51.102.99" },
      })
    );
    expect(googleRes.status).toBe(307);

    // Legitimate correct password on clean IP SUCCEEDS immediately despite 26 failures and clears phone_fail!
    const cleanIpGood = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.102.99",
        },
        body: JSON.stringify({
          phone: user.phone,
          password: "RightPassword!2026",
        }),
      })
    );
    expect(cleanIpGood.status).toBe(200);
    expect(
      (await inspectTestRateLimitKeyViaBridge(bridge.url, bridge.token, failKey))
        .count
    ).toBe(0);

    // 3. Exhausting independent login:ip quota (10 requests) STILL blocks even a correct password from that IP
    for (let i = 0; i < 10; i++) {
      await loginPost(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "198.51.100.77",
          },
          body: JSON.stringify({
            phone: user.phone,
            password: "WrongPassword!Flood",
          }),
        })
      );
    }

    const exhaustedIpCorrectPass = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.77",
        },
        body: JSON.stringify({
          phone: user.phone,
          password: "RightPassword!2026",
        }),
      })
    );
    expect(exhaustedIpCorrectPass.status).toBe(429);
  }, 15_000);

  it("maintains identical 401/429 failure parity between existing and unknown accounts", async () => {
    const existing = await createRouteUser({ password: "ExistingUser!2026" });
    const unknownPhone = nextPhone();

    const probeSequence = async (phone: string, baseOctet: number) => {
      const statuses: number[] = [];
      for (let i = 1; i <= 7; i++) {
        const res = await loginPost(
          new NextRequest("http://localhost:3000/api/auth/login", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-forwarded-for": `198.51.${baseOctet}.${i}`,
            },
            body: JSON.stringify({
              phone,
              password: "WrongPassword!Parity",
            }),
          })
        );
        statuses.push(res.status);
      }
      return statuses;
    };

    const existingStatuses = await probeSequence(existing.phone!, 110);
    const unknownStatuses = await probeSequence(unknownPhone, 111);

    expect(existingStatuses).toEqual([401, 401, 401, 401, 401, 401, 429]);
    expect(unknownStatuses).toEqual(existingStatuses);
  }, 15_000);

  it("tolerates CGNAT shared IPs on otp/send while enforcing user cap", async () => {
    vi.spyOn(mailerModule, "assertOtpMailerReady").mockImplementation(() => ({
      mode: "dev-console",
    }));
    vi.spyOn(mailerModule, "sendOtpEmail").mockResolvedValue(undefined);

    const sharedIp = "100.64.0.10";
    const users = await Promise.all(
      Array.from({ length: 6 }, () => createRouteUser())
    );

    // 6 different users behind one carrier NAT IP all succeed
    for (const u of users) {
      const sess = await createUserSession({ userId: u.id });
      resetCookieJar(sess.token);
      const res = await otpSendPost(
        new NextRequest("http://localhost:3000/api/otp/send", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": sharedIp,
          },
          body: JSON.stringify({ purpose: "DEPOSIT" }),
        })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    // Immediate DB cooldown returns 429 with Retry-After and Cache-Control: no-store
    const sessCooldown = await createUserSession({ userId: users[1].id });
    resetCookieJar(sessCooldown.token);
    const cooldownRes = await otpSendPost(
      new NextRequest("http://localhost:3000/api/otp/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": sharedIp,
        },
        body: JSON.stringify({ purpose: "DEPOSIT" }),
      })
    );
    expect(cooldownRes.status).toBe(429);
    expect(cooldownRes.headers.get("retry-after")).toBeTruthy();
    expect(cooldownRes.headers.get("cache-control")).toBe("no-store");

    // Backdate user[0]'s DB challenge > 60s so Redis user limit (5 / 15m) is exercised directly
    const sess0 = await createUserSession({ userId: users[0].id });
    resetCookieJar(sess0.token);
    for (let i = 0; i < 4; i++) {
      await testPrisma.emailOtpChallenge.updateMany({
        where: { userId: users[0].id },
        data: { createdAt: new Date(Date.now() - 120_000) },
      });
      const r = await otpSendPost(
        new NextRequest("http://localhost:3000/api/otp/send", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": sharedIp,
          },
          body: JSON.stringify({ purpose: "DEPOSIT" }),
        })
      );
      expect(r.status).toBe(200);
    }

    await testPrisma.emailOtpChallenge.updateMany({
      where: { userId: users[0].id },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
    const blocked6th = await otpSendPost(
      new NextRequest("http://localhost:3000/api/otp/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": sharedIp,
        },
        body: JSON.stringify({ purpose: "DEPOSIT" }),
      })
    );
    expect(blocked6th.status).toBe(429);
  });

  it("fails closed (503) in production on Redis outage or conflicting headers while logout & ping keep working", async () => {
    const user = await createRouteUser({ password: "ProdCheck!2026" });
    const session = await createUserSession({ userId: user.id });

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("RATE_LIMIT_TRUSTED_PROXY", "vercel");

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1. Conflicting Vercel headers -> 503 on IP-protected endpoints
    const conflictingHeaders = {
      "Content-Type": "application/json",
      "x-real-ip": "198.51.100.1",
      "x-vercel-forwarded-for": "198.51.100.2",
    };
    const conflictLogin = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: conflictingHeaders,
        body: JSON.stringify({
          phone: user.phone,
          password: "ProdCheck!2026",
        }),
      })
    );
    expect(conflictLogin.status).toBe(503);

    const conflictGoogle = await googleGet(
      new NextRequest("http://localhost:3000/api/auth/google", {
        headers: {
          "x-real-ip": "198.51.100.1",
          "x-vercel-forwarded-for": "198.51.100.2",
        },
      })
    );
    expect(conflictGoogle.status).toBe(503);

    // 2. Redis unreachable in production -> 503 fail-closed across all protected routes
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://127.0.0.1:1");
    const matchingHeaders = {
      "Content-Type": "application/json",
      "x-real-ip": "198.51.100.90",
      "x-vercel-forwarded-for": "198.51.100.90",
      "x-forwarded-for": "198.51.100.90",
    };

    expect(
      (
        await loginPost(
          new NextRequest("http://localhost:3000/api/auth/login", {
            method: "POST",
            headers: matchingHeaders,
            body: JSON.stringify({
              phone: user.phone,
              password: "ProdCheck!2026",
            }),
          })
        )
      ).status
    ).toBe(503);

    resetCookieJar(session.token);
    expect(
      (
        await profilePatch(
          new NextRequest("http://localhost:3000/api/profile", {
            method: "PATCH",
            headers: matchingHeaders,
            body: JSON.stringify({
              displayName: "Outage Test",
              bkashNumber: user.bkashNumber,
              socialHandles: { instagram: "@outage" },
            }),
          })
        )
      ).status
    ).toBe(503);

    expect(
      (
        await otpSendPost(
          new NextRequest("http://localhost:3000/api/otp/send", {
            method: "POST",
            headers: matchingHeaders,
            body: JSON.stringify({ purpose: "DEPOSIT" }),
          })
        )
      ).status
    ).toBe(503);

    const outagePreviewRes = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: matchingHeaders,
        body: JSON.stringify({ url: "https://example.com/post/1" }),
      })
    );
    expect(outagePreviewRes.status).toBe(503);
    expect(outagePreviewRes.headers.get("cache-control")).toBe("no-store");

    expect(
      (
        await acceptTermsPost(
          new NextRequest("http://localhost:3000/api/auth/accept-terms", {
            method: "POST",
            headers: matchingHeaders,
            body: JSON.stringify({
              termsVersion: CURRENT_TERMS_VERSION,
              acknowledgePlatformRisk: true,
              acknowledgeTokenRules: true,
              otpCode: "123456",
            }),
          })
        )
      ).status
    ).toBe(503);

    expect(
      (
        await onboardingPost(
          new NextRequest("http://localhost:3000/api/profile/onboarding", {
            method: "POST",
            headers: matchingHeaders,
            body: JSON.stringify({
              displayName: "Outage Test",
              phone: nextPhone(),
              bkashNumber: nextPhone(),
              socialHandles: { instagram: "@outage" },
              termsVersion: CURRENT_TERMS_VERSION,
              acknowledgePlatformRisk: true,
              acknowledgeTokenRules: true,
            }),
          })
        )
      ).status
    ).toBe(503);

    // 3. Control-plane ping & logout stay operational during outage!
    const pingRes = await pingPost();
    expect(pingRes.status).toBe(200);

    const logoutRes = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: matchingHeaders,
      })
    );
    expect(logoutRes.status).toBe(200);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("D1: does not clear login:phone_fail in Redis or issue session/cookie when login transaction fails", async () => {
    const user = await createRouteUser({ password: "ValidLogin!2026" });
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const phoneFailKey = deriveRateLimitKey(
      "login:phone_fail",
      user.phone!,
      pepper
    );
    const nowMs = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);

    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      phoneFailKey,
      [nowMs - 30_000, nowMs - 10_000],
      900_000
    );

    vi.spyOn(auditModule, "writeAuditLog").mockRejectedValueOnce(
      new Error("Simulated audit transaction failure")
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": "198.51.100.41",
        },
        body: JSON.stringify({
          phone: user.phone,
          password: "ValidLogin!2026",
        }),
      })
    );

    expect(res.status).toBe(500);
    expect(cookieJar.size).toBe(0);
    expect(cookieOps).toEqual([]);

    const sessions = await testPrisma.userSession.findMany({
      where: { userId: user.id },
    });
    expect(sessions).toHaveLength(0);

    const inspectedPhoneFail = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      phoneFailKey
    );
    expect(inspectedPhoneFail.count).toBe(2);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("D2: denies suspended user credentials with 403, no session/cookie, and AUTH_LOGIN_DENIED audit log", async () => {
    const user = await createRouteUser({ password: "ValidSuspended!2026" });
    await testPrisma.user.update({
      where: { id: user.id },
      data: { isSuspended: true },
    });

    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const phoneFailKey = deriveRateLimitKey(
      "login:phone_fail",
      user.phone!,
      pepper
    );

    const res = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": "198.51.100.42",
        },
        body: JSON.stringify({
          phone: user.phone,
          password: "ValidSuspended!2026",
        }),
      })
    );

    expect(res.status).toBe(403);
    expect(cookieJar.size).toBe(0);
    expect(cookieOps).toEqual([]);

    const sessions = await testPrisma.userSession.findMany({
      where: { userId: user.id },
    });
    expect(sessions).toHaveLength(0);

    const audit = await testPrisma.auditLog.findFirst({
      where: {
        actorUserId: user.id,
        action: "AUTH_LOGIN_DENIED",
      },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).not.toBeNull();
    expect(audit?.outcome).toBe("DENIED");
    expect(audit?.entityType).toBe("USER");
    expect(audit?.entityId).toBe(user.id);
    expect(audit?.metadata).toMatchObject({
      provider: "credentials",
      reason: "ACCOUNT_SUSPENDED",
      statusCode: 403,
    });

    const inspectedPhoneFail = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      phoneFailKey
    );
    expect(inspectedPhoneFail.count).toBe(0);
  });

  it("E & G: rejects invalid preview before consuming quota and emits Cache-Control: no-store across all preview branches", async () => {
    const user = await createRouteUser();
    const sess = await createUserSession({ userId: user.id });

    // 401 unauthenticated preview carries Cache-Control: no-store
    resetCookieJar();
    const unauthPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": "198.51.100.88",
        },
        body: JSON.stringify({ url: "https://example.com/post/1" }),
      })
    );
    expect(unauthPreview.status).toBe(401);
    expect(unauthPreview.headers.get("cache-control")).toBe("no-store");

    // 403 suspended preview carries Cache-Control: no-store
    vi.spyOn(authModule, "getCurrentUser").mockResolvedValueOnce({
      ...sess.user,
      isSuspended: true,
    });
    const suspendedPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": "198.51.100.88",
        },
        body: JSON.stringify({ url: "https://example.com/post/1" }),
      })
    );
    expect(suspendedPreview.status).toBe(403);
    expect(suspendedPreview.headers.get("cache-control")).toBe("no-store");

    resetCookieJar(sess.token);

    const clientIp = "198.51.100.88";

    // 415 unsupported Content-Type carries Cache-Control: no-store and does not consume quota
    const unsupportedMediaPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          "x-real-ip": clientIp,
        },
        body: JSON.stringify({ url: "https://example.com/post/1" }),
      })
    );
    expect(unsupportedMediaPreview.status).toBe(415);
    expect(unsupportedMediaPreview.headers.get("cache-control")).toBe(
      "no-store"
    );
    const pepper = process.env.RATE_LIMIT_KEY_PEPPER!;
    const userKey = deriveRateLimitKey("campaign_preview:user", user.id, pepper);
    const ipKey = deriveRateLimitKey(
      "campaign_preview:ip",
      `v4:${clientIp}`,
      pepper
    );

    const badPayloads = [
      JSON.stringify({ url: "not-a-valid-url" }),
      JSON.stringify({ url: "http://example.com/post/1" }),
      "{malformed-json",
    ];

    for (const payload of badPayloads) {
      const res = await previewPost(
        new NextRequest("http://localhost:3000/api/campaigns/preview", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-real-ip": clientIp,
          },
          body: payload,
        })
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    const inspectedUser = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      userKey
    );
    const inspectedIp = await inspectTestRateLimitKeyViaBridge(
      bridge.url,
      bridge.token,
      ipKey
    );
    expect(inspectedUser.count).toBe(0);
    expect(inspectedIp.count).toBe(0);

    // 503 trusted IP unavailable carries Cache-Control: no-store
    const noIpPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url: "https://example.com/post/1" }),
      })
    );
    expect(noIpPreview.status).toBe(503);
    expect(noIpPreview.headers.get("cache-control")).toBe("no-store");

    // 400 UnsafePreviewUrlError and 500 unexpected error both carry Cache-Control: no-store
    vi.spyOn(previewModule, "fetchLinkPreview").mockRejectedValueOnce(
      new previewModule.UnsafePreviewUrlError("Blocked private target")
    );
    const unsafePreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": clientIp,
        },
        body: JSON.stringify({ url: "https://example.com/post/unsafe" }),
      })
    );
    expect(unsafePreview.status).toBe(400);
    expect(unsafePreview.headers.get("cache-control")).toBe("no-store");

    // Valid preview (200) and upstream failure (500) both carry Cache-Control: no-store
    vi.spyOn(previewModule, "fetchLinkPreview").mockResolvedValueOnce({
      platform: "OTHER",
      previewImageUrl: null,
      previewTitle: "Example Preview",
    });
    const okPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": clientIp,
        },
        body: JSON.stringify({ url: "https://example.com/post/1" }),
      })
    );
    expect(okPreview.status).toBe(200);
    expect(okPreview.headers.get("cache-control")).toBe("no-store");

    vi.spyOn(previewModule, "fetchLinkPreview").mockRejectedValueOnce(
      new Error("Upstream preview fetch failed")
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const errPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": clientIp,
        },
        body: JSON.stringify({ url: "https://example.com/post/2" }),
      })
    );
    expect(errPreview.status).toBe(500);
    expect(errPreview.headers.get("cache-control")).toBe("no-store");
    expect(errorSpy).toHaveBeenCalled();

    // 429 rate limited preview carries Cache-Control: no-store
    const nowMs = await getTestRedisNowMsViaBridge(bridge.url, bridge.token);
    await seedTestZsetScoresViaBridge(
      bridge.url,
      bridge.token,
      userKey,
      Array.from({ length: 30 }, (_, i) => nowMs - 10_000 + i),
      60_000
    );
    const limitedPreview = await previewPost(
      new NextRequest("http://localhost:3000/api/campaigns/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": clientIp,
        },
        body: JSON.stringify({ url: "https://example.com/post/3" }),
      })
    );
    expect(limitedPreview.status).toBe(429);
    expect(limitedPreview.headers.get("cache-control")).toBe("no-store");
    expect(limitedPreview.headers.get("retry-after")).toBeTruthy();

    // Profile PATCH 200 carries Cache-Control: no-store
    const profileRes = await profilePatch(
      new NextRequest("http://localhost:3000/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": clientIp,
        },
        body: JSON.stringify({
          displayName: "NoStore Profile",
          bkashNumber: user.bkashNumber,
          socialHandles: { instagram: "@nostore" },
        }),
      })
    );
    expect(profileRes.status).toBe(200);
    expect(profileRes.headers.get("cache-control")).toBe("no-store");
  });
});
