import crypto from "node:crypto";
import { SignJWT, decodeJwt } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  revokeAllUserSessions,
  revokeOwnedSession,
  revokeSession,
  signSessionToken,
  verifyDatabaseSessionToken,
  verifySessionToken,
  verifySignatureIgnoringExpiry,
  type AuthDbClient,
  type SessionPayload,
} from "@/lib/auth";
import { shouldTriggerLogoutOnPingStatus } from "@/components/IdleLogoutGuard";

describe("Auth session helpers unit tests (src/lib/auth.ts)", () => {
  it("signs and verifies JWT with matching UUID jti and 5m expiry", async () => {
    const sessionId = crypto.randomUUID();
    const token = await signSessionToken({
      userId: "user-1",
      sessionId,
      role: "USER",
      email: "user1@example.com",
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    });

    const raw = decodeJwt(token);
    expect(raw.jti).toBe(sessionId);
    expect(raw.sub).toBe("user-1");
    expect(typeof raw.iat).toBe("number");
    expect(typeof raw.exp).toBe("number");
    expect((raw.exp as number) - (raw.iat as number)).toBe(300);

    const verified = await verifySessionToken(token);
    expect(verified).toEqual({
      userId: "user-1",
      sessionId,
      role: "USER",
      email: "user1@example.com",
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    });
  });

  it("refuses to sign tokens without a valid UUID sessionId", async () => {
    await expect(
      signSessionToken({
        userId: "user-1",
        role: "USER",
        email: "user1@example.com",
        hasAcceptedLatestTerms: true,
        profileCompleted: true,
      } as unknown as SessionPayload)
    ).rejects.toThrow(/UUID sessionId/i);

    await expect(
      signSessionToken({
        userId: "user-1",
        sessionId: "not-a-uuid",
        role: "USER",
        email: "user1@example.com",
        hasAcceptedLatestTerms: true,
        profileCompleted: true,
      })
    ).rejects.toThrow(/UUID sessionId/i);
  });

  it("strictly rejects missing/legacy jti, malformed jti, forged, expired, and empty tokens", async () => {
    const secret = new TextEncoder().encode(process.env.JWT_SECRET);

    const legacyToken = await new SignJWT({
      role: "USER",
      email: "legacy@example.com",
      hasAcceptedLatestTerms: false,
      profileCompleted: false,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-legacy")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(secret);

    expect(await verifySessionToken(legacyToken)).toBeNull();
    expect(await verifySignatureIgnoringExpiry(legacyToken)).toBeNull();

    const mockClient = {
      userSession: { findUnique: vi.fn() },
    } as unknown as AuthDbClient;

    expect(
      await verifyDatabaseSessionToken(legacyToken, mockClient)
    ).toBeNull();

    const malformedJtiToken = await new SignJWT({
      role: "USER",
      email: "badjti@example.com",
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setJti("not-a-uuid")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(secret);

    expect(await verifySessionToken(malformedJtiToken)).toBeNull();
    expect(await verifySignatureIgnoringExpiry(malformedJtiToken)).toBeNull();
    expect(await verifySessionToken("")).toBeNull();
    expect(await verifySessionToken("not-even-a-jwt")).toBeNull();

    const wrongSecret = new TextEncoder().encode(
      "completely-different-secret-key-at-least-32-chars"
    );
    const badSigToken = await new SignJWT({
      role: "ADMIN",
      email: "attacker@example.com",
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(wrongSecret);

    expect(await verifySessionToken(badSigToken)).toBeNull();
    expect(await verifySignatureIgnoringExpiry(badSigToken)).toBeNull();

    const expiredSessionId = crypto.randomUUID();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiredToken = await new SignJWT({
      role: "USER",
      email: "expired@example.com",
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setJti(expiredSessionId)
      .setIssuedAt(nowSeconds - 600)
      .setExpirationTime(nowSeconds - 10)
      .sign(secret);

    expect(await verifySessionToken(expiredToken)).toBeNull();
    expect(await verifySignatureIgnoringExpiry(expiredToken)).toEqual({
      sessionId: expiredSessionId,
      userId: "user-1",
    });
  });

  it("binds revokeOwnedSession strictly to both sessionId and userId", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const mockClient = {
      userSession: { updateMany },
    } as unknown as AuthDbClient;

    const sessionId = crypto.randomUUID();
    const res = await revokeOwnedSession(
      { sessionId, userId: "owner-1", reason: "USER_LOGOUT" },
      mockClient
    );

    expect(res).toEqual({ revoked: true });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: sessionId,
        userId: "owner-1",
        revokedAt: null,
      },
      data: {
        revokedAt: expect.any(Date),
        revokeReason: "USER_LOGOUT",
      },
    });
  });

  it("IdleLogoutGuard triggers logout only on 401 and ignores 409/200", () => {
    expect(shouldTriggerLogoutOnPingStatus(401)).toBe(true);
    expect(shouldTriggerLogoutOnPingStatus(409)).toBe(false);
    expect(shouldTriggerLogoutOnPingStatus(200)).toBe(false);
    expect(shouldTriggerLogoutOnPingStatus(503)).toBe(false);
  });

  it("propagates database errors from revocation and validation helpers", async () => {
    const failingClient = {
      userSession: {
        findUnique: vi.fn().mockRejectedValue(new Error("DB offline")),
        updateMany: vi.fn().mockRejectedValue(new Error("DB write error")),
      },
    } as unknown as AuthDbClient;

    const token = await signSessionToken({
      userId: "user-1",
      sessionId: crypto.randomUUID(),
      role: "USER",
      email: "user1@example.com",
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    });

    await expect(
      verifyDatabaseSessionToken(token, failingClient)
    ).rejects.toThrow("DB offline");
    await expect(
      revokeSession(crypto.randomUUID(), "TEST", failingClient)
    ).rejects.toThrow("DB write error");
    await expect(
      revokeAllUserSessions("user-1", "TEST", failingClient)
    ).rejects.toThrow("DB write error");
  });
});
