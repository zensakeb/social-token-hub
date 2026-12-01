import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { decodeJwt } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createUserSession,
  refreshDatabaseSession,
  revokeAllUserSessions,
  revokeOwnedSession,
  revokeSession,
  signSessionToken,
  validateDatabaseSession,
  verifyDatabaseSessionToken,
  wasRecentlyRotated,
} from "@/lib/auth";
import { assertIsolatedTestDatabaseUrl } from "../setup";

const testDatabaseUrl = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

const createdUserIds: string[] = [];

async function createTestUser(overrides?: {
  role?: "USER" | "BUYER" | "ADMIN";
  isSuspended?: boolean;
  profileCompleted?: boolean;
  hasAcceptedLatestTerms?: boolean;
}) {
  const id = crypto.randomUUID();
  const user = await testPrisma.user.create({
    data: {
      id,
      email: `session-test-${id}@example.test`,
      role: overrides?.role ?? "USER",
      isSuspended: overrides?.isSuspended ?? false,
      profileCompleted: overrides?.profileCompleted ?? true,
      hasAcceptedLatestTerms: overrides?.hasAcceptedLatestTerms ?? true,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

beforeAll(async () => {
  await testPrisma.$queryRaw`SELECT 1`;
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await testPrisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }
  await testPrisma.$disconnect();
});

describe("Database-backed UserSession lifecycle integration (127.0.0.1:5433)", () => {
  it("creates a UserSession with matching JWT jti and validates live lookup", async () => {
    const user = await createTestUser();
    const created = await createUserSession(
      {
        userId: user.id,
        ipAddress: "203.0.113.5",
        userAgent: "VitestAgent/1.0",
      },
      testPrisma
    );

    const decoded = decodeJwt(created.token);
    expect(decoded.jti).toBe(created.session.id);
    expect(decoded.sub).toBe(user.id);
    expect(created.session.ipAddress).toBe("203.0.113.5");

    const validated = await verifyDatabaseSessionToken(
      created.token,
      testPrisma
    );
    expect(validated).not.toBeNull();
    expect(validated?.session.id).toBe(created.session.id);
    expect(validated?.user.id).toBe(user.id);
  });

  it("rejects missing DB session and user ID mismatch", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();

    const ghostToken = await signSessionToken({
      userId: userA.id,
      sessionId: crypto.randomUUID(),
      role: "USER",
      email: userA.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    });
    expect(await verifyDatabaseSessionToken(ghostToken, testPrisma)).toBeNull();

    const createdA = await createUserSession({ userId: userA.id }, testPrisma);
    const mismatchToken = await signSessionToken({
      userId: userB.id,
      sessionId: createdA.session.id,
      role: "USER",
      email: userB.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    });
    expect(
      await verifyDatabaseSessionToken(mismatchToken, testPrisma)
    ).toBeNull();
    expect(
      await validateDatabaseSession(
        { sessionId: createdA.session.id, userId: userB.id },
        testPrisma
      )
    ).toBeNull();
  });

  it("reads live role and profile flags rather than trusting stale JWT claims", async () => {
    const user = await createTestUser({
      role: "USER",
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });

    const created = await createUserSession({ userId: user.id }, testPrisma);
    expect(created.payload.role).toBe("USER");
    expect(created.payload.profileCompleted).toBe(false);

    await testPrisma.user.update({
      where: { id: user.id },
      data: {
        role: "ADMIN",
        profileCompleted: true,
        hasAcceptedLatestTerms: true,
      },
    });

    const validated = await verifyDatabaseSessionToken(
      created.token,
      testPrisma
    );
    expect(validated?.payload.role).toBe("ADMIN");
    expect(validated?.payload.profileCompleted).toBe(true);
    expect(validated?.payload.hasAcceptedLatestTerms).toBe(true);
  });

  it("rejects revoked sessions, expired DB sessions, and suspended users", async () => {
    const user = await createTestUser();
    const s1 = await createUserSession({ userId: user.id }, testPrisma);

    const revoke1 = await revokeSession(
      s1.session.id,
      "USER_LOGOUT",
      testPrisma
    );
    expect(revoke1).toEqual({ revoked: true });

    const revokeAgain = await revokeSession(
      s1.session.id,
      "OVERWRITE_ATTEMPT",
      testPrisma
    );
    expect(revokeAgain).toEqual({ revoked: false });

    const persistedRevoked = await testPrisma.userSession.findUnique({
      where: { id: s1.session.id },
    });
    expect(persistedRevoked?.revokeReason).toBe("USER_LOGOUT");
    expect(await verifyDatabaseSessionToken(s1.token, testPrisma)).toBeNull();

    // Expired DB session with valid JWT exp
    const s2 = await createUserSession({ userId: user.id }, testPrisma);
    await testPrisma.userSession.update({
      where: { id: s2.session.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });
    expect(await verifyDatabaseSessionToken(s2.token, testPrisma)).toBeNull();

    // Suspended user rejection (and refusal to create new sessions)
    const s3 = await createUserSession({ userId: user.id }, testPrisma);
    await testPrisma.user.update({
      where: { id: user.id },
      data: { isSuspended: true },
    });
    expect(await verifyDatabaseSessionToken(s3.token, testPrisma)).toBeNull();
    await expect(
      createUserSession({ userId: user.id }, testPrisma)
    ).rejects.toThrow(/suspended/i);
  });

  it("performs concurrency-safe sliding refresh keeping jti and never resurrecting revoked or expired sessions", async () => {
    const user = await createTestUser();
    const s = await createUserSession({ userId: user.id }, testPrisma);
    const backdatedLastActive = new Date(Date.now() - 60_000);
    await testPrisma.userSession.update({
      where: { id: s.session.id },
      data: { lastActiveAt: backdatedLastActive },
    });

    const concurrentRefreshes = await Promise.all([
      refreshDatabaseSession(s.token, testPrisma),
      refreshDatabaseSession(s.token, testPrisma),
      refreshDatabaseSession(s.token, testPrisma),
      refreshDatabaseSession(s.token, testPrisma),
      refreshDatabaseSession(s.token, testPrisma),
    ]);

    for (const refreshed of concurrentRefreshes) {
      expect(refreshed).not.toBeNull();
      expect(refreshed?.session.id).toBe(s.session.id);
      expect(decodeJwt(refreshed!.token).jti).toBe(s.session.id);
      expect(refreshed!.session.lastActiveAt.getTime()).toBeGreaterThan(
        backdatedLastActive.getTime()
      );
    }

    // Revoked session must never be resurrected or have timestamps altered
    const rev = await createUserSession({ userId: user.id }, testPrisma);
    await revokeSession(rev.session.id, "LOGOUT", testPrisma);
    const beforeRevRefresh = await testPrisma.userSession.findUnique({
      where: { id: rev.session.id },
    });
    expect(await refreshDatabaseSession(rev.token, testPrisma)).toBeNull();
    const afterRevRefresh = await testPrisma.userSession.findUnique({
      where: { id: rev.session.id },
    });
    expect(afterRevRefresh?.lastActiveAt).toEqual(
      beforeRevRefresh?.lastActiveAt
    );
    expect(afterRevRefresh?.expiresAt).toEqual(beforeRevRefresh?.expiresAt);

    // Expired DB session must never be resurrected or have timestamps altered
    const expSess = await createUserSession({ userId: user.id }, testPrisma);
    const expiredAt = new Date(Date.now() - 5_000);
    await testPrisma.userSession.update({
      where: { id: expSess.session.id },
      data: { expiresAt: expiredAt, lastActiveAt: backdatedLastActive },
    });
    expect(await refreshDatabaseSession(expSess.token, testPrisma)).toBeNull();
    const afterExpRefresh = await testPrisma.userSession.findUnique({
      where: { id: expSess.session.id },
    });
    expect(afterExpRefresh?.lastActiveAt).toEqual(backdatedLastActive);
    expect(afterExpRefresh?.expiresAt).toEqual(expiredAt);
  });

  it("supports multi-device sessions and user-scoped mass revocation", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();

    const devA1 = await createUserSession({ userId: userA.id }, testPrisma);
    const devA2 = await createUserSession({ userId: userA.id }, testPrisma);
    const devB1 = await createUserSession({ userId: userB.id }, testPrisma);

    expect(devA1.session.id).not.toBe(devA2.session.id);

    // Revoking device A1 leaves device A2 and userB unaffected
    await revokeSession(devA1.session.id, "DEVICE_LOGOUT", testPrisma);
    expect(
      await verifyDatabaseSessionToken(devA1.token, testPrisma)
    ).toBeNull();
    expect(
      await verifyDatabaseSessionToken(devA2.token, testPrisma)
    ).not.toBeNull();
    expect(
      await verifyDatabaseSessionToken(devB1.token, testPrisma)
    ).not.toBeNull();

    // User-scoped mass revocation kills remaining userA sessions without touching userB
    const mass = await revokeAllUserSessions(
      userA.id,
      "ACCOUNT_SUSPENDED",
      testPrisma
    );
    expect(mass).toEqual({ revokedCount: 1 });
    expect(
      await verifyDatabaseSessionToken(devA2.token, testPrisma)
    ).toBeNull();
    expect(
      await verifyDatabaseSessionToken(devB1.token, testPrisma)
    ).not.toBeNull();
  });

  it("enforces ownership on revokeOwnedSession and handles concurrent rotation race safely", async () => {
    const owner = await createTestUser();
    const attacker = await createTestUser();

    const initial = await createUserSession({ userId: owner.id }, testPrisma);

    // Ownership mismatch must not revoke the session
    const wrongOwner = await revokeOwnedSession(
      {
        sessionId: initial.session.id,
        userId: attacker.id,
        reason: "USER_LOGOUT",
      },
      testPrisma
    );
    expect(wrongOwner).toEqual({ revoked: false });
    expect(
      await verifyDatabaseSessionToken(initial.token, testPrisma)
    ).not.toBeNull();

    // Concurrent refresh + rotation: once rotated, old token never refreshes/resurrects
    // while wasRecentlyRotated returns true strictly when replacement exists.
    const [refreshOutcome, rotatedOutcome] = await Promise.all([
      refreshDatabaseSession(initial.token, testPrisma),
      testPrisma.$transaction(async (tx) => {
        const rev = await revokeOwnedSession(
          {
            sessionId: initial.session.id,
            userId: owner.id,
            reason: "SESSION_ROTATED_TERMS",
          },
          tx
        );
        expect(rev).toEqual({ revoked: true });
        return createUserSession({ userId: owner.id }, tx);
      }),
    ]);

    // Subsequent refresh of old token MUST return null
    expect(await refreshDatabaseSession(initial.token, testPrisma)).toBeNull();
    expect(
      await verifyDatabaseSessionToken(rotatedOutcome.token, testPrisma)
    ).not.toBeNull();
    expect(
      await wasRecentlyRotated(
        { sessionId: initial.session.id, userId: owner.id },
        testPrisma
      )
    ).toBe(true);
    expect(
      await wasRecentlyRotated(
        { sessionId: initial.session.id, userId: attacker.id },
        testPrisma
      )
    ).toBe(false);

    // Keep TS happy if refresh ran before tx committed
    expect(refreshOutcome === null || refreshOutcome.session.id === initial.session.id).toBe(true);
  });
});
