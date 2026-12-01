import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { SignJWT } from "jose";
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
import { assertIsolatedTestDatabaseUrl } from "../setup";

const cookieJar = new Map<string, string>();
const cookieOps: Array<{ op: "set" | "delete"; name: string; value?: string }> =
  [];

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get(name: string) {
      const value = cookieJar.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set(name: string, value: string) {
      cookieJar.set(name, value);
      cookieOps.push({ op: "set", name, value });
    },
    delete(name: string) {
      cookieJar.delete(name);
      cookieOps.push({ op: "delete", name });
    },
  })),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    connection: vi.fn(async () => undefined),
  };
});

import { prisma } from "@/lib/db";
import { SESSION_COOKIE_NAME, createUserSession } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { GET as campaignsGet } from "@/app/api/campaigns/route";

const testDatabaseUrl = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

const createdUserIds: string[] = [];
const createdCampaignIds: string[] = [];
let phoneCounter = 20000000;

function nextPhone(): string {
  phoneCounter += 1;
  return `018${String(phoneCounter).padStart(8, "0")}`;
}

async function createTestUser(overrides?: {
  email?: string;
  phone?: string | null;
  role?: "USER" | "BUYER" | "ADMIN";
  isSuspended?: boolean;
  profileCompleted?: boolean;
  hasAcceptedLatestTerms?: boolean;
}) {
  const id = crypto.randomUUID();
  const user = await testPrisma.user.create({
    data: {
      id,
      email: overrides?.email ?? `camp-auth-${id}@example.test`,
      phone: overrides?.phone === undefined ? nextPhone() : overrides.phone,
      role: overrides?.role ?? "USER",
      isSuspended: overrides?.isSuspended ?? false,
      profileCompleted: overrides?.profileCompleted ?? true,
      hasAcceptedLatestTerms: overrides?.hasAcceptedLatestTerms ?? true,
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

beforeAll(async () => {
  await testPrisma.$queryRaw`SELECT 1`;
});

beforeEach(() => {
  resetCookieJar();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (createdCampaignIds.length > 0) {
    await testPrisma.campaign.deleteMany({
      where: { id: { in: createdCampaignIds } },
    });
  }
  if (createdUserIds.length > 0) {
    await testPrisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }
  await testPrisma.$disconnect();
  await prisma.$disconnect();
});

describe("Substep 2.7 GET /api/campaigns authorization, read-only session, & redaction (127.0.0.1:5433)", () => {
  it("rejects anonymous, revoked, expired, legacy jti-less, suspended, and incomplete-onboarding sessions", async () => {
    // 1. Anonymous (no cookie)
    resetCookieJar();
    const anonRes = await campaignsGet();
    expect(anonRes.status).toBe(401);
    expect(anonRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    // 2. Revoked UserSession
    const activeUser = await createTestUser();
    const revokedCreated = await createUserSession({
      userId: activeUser.id,
    });
    await testPrisma.userSession.update({
      where: { id: revokedCreated.session.id },
      data: { revokedAt: new Date(), revokeReason: "MANUAL_TEST_REVOKE" },
    });
    resetCookieJar(revokedCreated.token);
    const revokedRes = await campaignsGet();
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    // 3. Expired UserSession in DB (even with unexpired JWT exp)
    const expiredCreated = await createUserSession({
      userId: activeUser.id,
    });
    await testPrisma.userSession.update({
      where: { id: expiredCreated.session.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });
    resetCookieJar(expiredCreated.token);
    const expiredRes = await campaignsGet();
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    // 4. Legacy JWT missing jti
    const secret = new TextEncoder().encode(getEnv().JWT_SECRET);
    const legacyJwt = await new SignJWT({
      role: activeUser.role,
      email: activeUser.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(activeUser.id)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(secret);
    resetCookieJar(legacyJwt);
    const legacyRes = await campaignsGet();
    expect(legacyRes.status).toBe(401);
    expect(legacyRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    // 5. Active session belongs to a user who is later suspended -> 401
    const suspendedUser = await createTestUser({ isSuspended: false });
    const suspendedSession = await createUserSession({
      userId: suspendedUser.id,
    });
    await testPrisma.user.update({
      where: { id: suspendedUser.id },
      data: { isSuspended: true },
    });
    resetCookieJar(suspendedSession.token);
    const suspendedRes = await campaignsGet();
    expect(suspendedRes.status).toBe(401);
    expect(suspendedRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    // 6. Incomplete onboarding states -> 403
    const incompleteStates = [
      { profileCompleted: false, hasAcceptedLatestTerms: false },
      { profileCompleted: true, hasAcceptedLatestTerms: false },
      { profileCompleted: false, hasAcceptedLatestTerms: true },
    ];
    for (const flags of incompleteStates) {
      const incompleteUser = await createTestUser(flags);
      const incompleteSession = await createUserSession({
        userId: incompleteUser.id,
      });
      resetCookieJar(incompleteSession.token);
      const res = await campaignsGet();
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(cookieOps).toHaveLength(0);
    }
  });

  it("stays strictly read-only on UserSession and redacts buyer financial fields from ordinary workers while preserving owner & admin visibility", async () => {
    const buyer = await createTestUser({
      email: "buyer-secret-camp@example.test",
      phone: "01712345678",
    });
    const worker = await createTestUser({
      email: "worker-viewer@example.test",
    });
    const admin = await createTestUser({
      email: "admin-viewer@example.test",
      role: "ADMIN",
    });

    const campaignId = crypto.randomUUID();
    createdCampaignIds.push(campaignId);
    await testPrisma.campaign.create({
      data: {
        id: campaignId,
        buyerId: buyer.id,
        creatorHandle: "@secrethandle",
        platform: "YOUTUBE",
        actionType: "FOLLOW",
        targetUrl: "https://youtube.com/@secrethandle",
        description: "Test visibility campaign",
        rewardTokens: 10,
        feeTokens: 10,
        platformFeeTokens: 10,
        totalTasks: 10,
        completedTasks: 2,
        escrowTokens: 80,
        lockedTokens: 110,
        status: "ACTIVE",
      },
    });

    // 1. Ordinary worker view + read-only session check
    const workerSession = await createUserSession({
      userId: worker.id,
    });
    const beforeExpiresAt = new Date(Date.now() + 90_000);
    const beforeLastActiveAt = new Date(Date.now() - 45_000);
    await testPrisma.userSession.update({
      where: { id: workerSession.session.id },
      data: {
        expiresAt: beforeExpiresAt,
        lastActiveAt: beforeLastActiveAt,
      },
    });

    resetCookieJar(workerSession.token);
    const workerRes = await campaignsGet();
    expect(workerRes.status).toBe(200);
    expect(workerRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    const workerSessionAfter = await testPrisma.userSession.findUniqueOrThrow({
      where: { id: workerSession.session.id },
      select: { expiresAt: true, lastActiveAt: true },
    });
    expect(workerSessionAfter.expiresAt.getTime()).toBe(
      beforeExpiresAt.getTime()
    );
    expect(workerSessionAfter.lastActiveAt.getTime()).toBe(
      beforeLastActiveAt.getTime()
    );

    // Inspect serialized JSON properties directly from response body text
    const workerRawJson = await workerRes.text();
    const workerParsed = JSON.parse(workerRawJson) as {
      campaigns: Array<Record<string, unknown>>;
    };
    const workerCampaign = workerParsed.campaigns.find(
      (item) => item.id === campaignId
    );
    expect(workerCampaign).toBeDefined();
    expect(workerCampaign?.isOwner).toBe(false);
    expect(workerCampaign?.creatorHandle).toBe("@se****le");
    expect(workerCampaign?.rewardTokens).toBe(10);
    expect(workerCampaign?.totalTasks).toBe(10);
    expect(workerCampaign?.completedTasks).toBe(2);

    const redactedKeys = [
      "feeTokens",
      "platformFeeTokens",
      "escrowTokens",
      "lockedTokens",
      "buyerPhoneMasked",
    ] as const;
    for (const key of redactedKeys) {
      expect(Object.prototype.hasOwnProperty.call(workerCampaign, key)).toBe(
        false
      );
      expect(workerRawJson).not.toContain(`"${key}"`);
    }
    expect(workerRawJson).not.toContain('"creatorHandle":"@secrethandle"');
    expect(workerRawJson).not.toContain("017****5678");

    // 2. Owner view sees unmasked handle and all buyer financial fields
    const buyerSession = await createUserSession({
      userId: buyer.id,
    });
    resetCookieJar(buyerSession.token);
    const buyerRes = await campaignsGet();
    expect(buyerRes.status).toBe(200);
    expect(buyerRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    const buyerParsed = JSON.parse(await buyerRes.text()) as {
      campaigns: Array<Record<string, unknown>>;
    };
    const buyerCampaign = buyerParsed.campaigns.find(
      (item) => item.id === campaignId
    );
    expect(buyerCampaign).toBeDefined();
    expect(buyerCampaign?.isOwner).toBe(true);
    expect(buyerCampaign?.creatorHandle).toBe("@secrethandle");
    expect(buyerCampaign?.feeTokens).toBe(10);
    expect(buyerCampaign?.platformFeeTokens).toBe(10);
    expect(buyerCampaign?.escrowTokens).toBe(80);
    expect(buyerCampaign?.lockedTokens).toBe(110);
    expect(buyerCampaign?.buyerPhoneMasked).toBe("017****5678");

    // 3. Admin non-owner view sees full buyer financial & audit fields
    const adminSession = await createUserSession({
      userId: admin.id,
    });
    resetCookieJar(adminSession.token);
    const adminRes = await campaignsGet();
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("cache-control")).toBe("no-store");
    expect(cookieOps).toHaveLength(0);

    const adminParsed = JSON.parse(await adminRes.text()) as {
      campaigns: Array<Record<string, unknown>>;
    };
    const adminCampaign = adminParsed.campaigns.find(
      (item) => item.id === campaignId
    );
    expect(adminCampaign).toBeDefined();
    expect(adminCampaign?.isOwner).toBe(false);
    expect(adminCampaign?.creatorHandle).toBe("@secrethandle");
    expect(adminCampaign?.feeTokens).toBe(10);
    expect(adminCampaign?.platformFeeTokens).toBe(10);
    expect(adminCampaign?.escrowTokens).toBe(80);
    expect(adminCampaign?.lockedTokens).toBe(110);
    expect(adminCampaign?.buyerPhoneMasked).toBe("017****5678");
  });
});
