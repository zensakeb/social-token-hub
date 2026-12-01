import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { SignJWT, decodeJwt } from "jose";
import { NextRequest } from "next/server";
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
import * as auditModule from "@/lib/audit";
import * as mailerModule from "@/lib/mailer";
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  createUserSession,
  getCurrentUser,
  getSession,
  hashPassword,
  requireAdminUser,
  revokeAllUserSessions,
} from "@/lib/auth";
import { CURRENT_TERMS_VERSION } from "@/lib/compliance/risk-disclosure";
import { getEnv } from "@/lib/env";
import { hashOtpCode } from "@/lib/otp";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { GET as googleCallbackGet } from "@/app/api/auth/google/callback/route";
import { POST as acceptTermsPost } from "@/app/api/auth/accept-terms/route";
import { POST as onboardingPost } from "@/app/api/profile/onboarding/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { POST as pingPost } from "@/app/api/auth/ping/route";
import { GET as meGet } from "@/app/api/auth/me/route";
import { POST as otpSendPost } from "@/app/api/otp/send/route";

const testDatabaseUrl = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

const createdUserIds: string[] = [];
let phoneCounter = 10000000;

function nextPhone(): string {
  phoneCounter += 1;
  return `017${String(phoneCounter).padStart(8, "0")}`;
}

async function createRouteTestUser(overrides?: {
  email?: string;
  phone?: string;
  password?: string;
  role?: "USER" | "BUYER" | "ADMIN";
  isSuspended?: boolean;
  profileCompleted?: boolean;
  hasAcceptedLatestTerms?: boolean;
  googleSub?: string | null;
}) {
  const id = crypto.randomUUID();
  const passwordHash = overrides?.password
    ? await hashPassword(overrides.password)
    : null;
  const user = await testPrisma.user.create({
    data: {
      id,
      email: overrides?.email ?? `auth-route-${id}@example.test`,
      phone: overrides?.phone ?? nextPhone(),
      passwordHash,
      googleSub: overrides?.googleSub ?? null,
      role: overrides?.role ?? "USER",
      isSuspended: overrides?.isSuspended ?? false,
      profileCompleted: overrides?.profileCompleted ?? false,
      hasAcceptedLatestTerms: overrides?.hasAcceptedLatestTerms ?? false,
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
  vi.unstubAllGlobals();
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await testPrisma.auditLog.deleteMany({
      where: {
        OR: [
          { actorUserId: { in: createdUserIds } },
          { affectedUserId: { in: createdUserIds } },
        ],
      },
    });
    await testPrisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }
  await testPrisma.$disconnect();
  await prisma.$disconnect();
});

describe("Substep 2.4 Auth routes & strict DB session integration (127.0.0.1:5433)", () => {
  it("rejects missing, malformed, legacy, forged, and expired tokens across guards and /api/auth/ping", async () => {
    const user = await createRouteTestUser({
      role: "ADMIN",
      profileCompleted: true,
      hasAcceptedLatestTerms: true,
    });
    const secret = new TextEncoder().encode(process.env.JWT_SECRET);

    // 1. Missing cookie
    resetCookieJar();
    expect(await getSession()).toBeNull();
    expect(await getCurrentUser()).toBeNull();
    expect(await requireAdminUser()).toEqual({
      ok: false,
      status: 401,
      error: "Authentication required",
    });

    // 2. Legacy JWT without jti
    const legacyJwt = await new SignJWT({
      role: "ADMIN",
      email: user.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(secret);

    resetCookieJar(legacyJwt);
    expect(await getSession()).toBeNull();
    expect(await getSession({ refresh: true })).toBeNull();
    expect(await getCurrentUser()).toBeNull();
    const pingLegacy = await pingPost();
    expect(pingLegacy.status).toBe(401);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);

    // 3. Malformed / forged / expired JWTs
    for (const badToken of ["not-a-jwt", `${legacyJwt}tampered`]) {
      resetCookieJar(badToken);
      const pingBad = await pingPost();
      expect(pingBad.status).toBe(401);
      expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const expiredDbSess = await createUserSession(
      { userId: user.id },
      testPrisma
    );
    const expiredJwt = await new SignJWT({
      role: "ADMIN",
      email: user.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user.id)
      .setJti(expiredDbSess.session.id)
      .setIssuedAt(nowSec - 600)
      .setExpirationTime(nowSec - 30)
      .sign(secret);

    resetCookieJar(expiredJwt);
    expect(await getSession()).toBeNull();
    const pingExpired = await pingPost();
    expect(pingExpired.status).toBe(401);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
  });

  it("creates DB session and audit log on login, denies wrong password, and skips cookie on rollback", async () => {
    const phone = nextPhone();
    const user = await createRouteTestUser({
      phone,
      password: "StrongPassword!2026",
      profileCompleted: true,
      hasAcceptedLatestTerms: true,
    });

    // Failed login
    const badReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "198.51.100.10",
        "x-request-id": "req-login-bad-01",
      },
      body: JSON.stringify({ phone, password: "WrongPassword!999" }),
    });
    const badRes = await loginPost(badReq);
    expect(badRes.status).toBe(401);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);

    const deniedAudit = await testPrisma.auditLog.findFirst({
      where: { requestId: "req-login-bad-01" },
    });
    expect(deniedAudit?.action).toBe("AUTH_LOGIN_DENIED");
    expect(deniedAudit?.outcome).toBe("DENIED");
    expect(JSON.stringify(deniedAudit?.metadata ?? {})).not.toContain(
      "WrongPassword"
    );

    // Forced audit failure inside login transaction must roll back UserSession and skip cookie
    const auditSpy = vi
      .spyOn(auditModule, "writeAuditLog")
      .mockRejectedValueOnce(new Error("Audit storage offline"));

    const rollbackReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "198.51.100.11",
        "x-request-id": "req-login-rollback-01",
      },
      body: JSON.stringify({ phone, password: "StrongPassword!2026" }),
    });
    const rollbackRes = await loginPost(rollbackReq);
    expect(rollbackRes.status).toBe(500);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(
      await testPrisma.userSession.count({ where: { userId: user.id } })
    ).toBe(0);
    auditSpy.mockRestore();

    // Valid login
    const okReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "198.51.100.12",
        "x-request-id": "req-login-ok-01",
      },
      body: JSON.stringify({ phone, password: "StrongPassword!2026" }),
    });
    const okRes = await loginPost(okReq);
    expect(okRes.status).toBe(200);

    const cookieToken = cookieJar.get(SESSION_COOKIE_NAME);
    expect(cookieToken).toBeTruthy();
    const decoded = decodeJwt(cookieToken!);
    expect(typeof decoded.jti).toBe("string");

    const dbSession = await testPrisma.userSession.findUnique({
      where: { id: decoded.jti as string },
    });
    expect(dbSession).not.toBeNull();
    expect(dbSession?.userId).toBe(user.id);
    expect(dbSession?.ipAddress).toBe("198.51.100.12");

    const okAudit = await testPrisma.auditLog.findFirst({
      where: { requestId: "req-login-ok-01" },
    });
    expect(okAudit?.action).toBe("AUTH_LOGIN_SUCCESS");
    expect(okAudit?.outcome).toBe("SUCCESS");

    // GET /api/auth/me stays read-only regarding cookie refresh
    cookieOps.length = 0;
    const meRes = await meGet();
    expect(meRes.status).toBe(200);
    const meJson = await meRes.json();
    expect(meJson.user?.id).toBe(user.id);
    expect(cookieOps.filter((op) => op.op === "set")).toHaveLength(0);
  });

  it("creates DB session on Google OAuth callback, rejects suspended users, and rolls back cleanly on audit failure", async () => {
    const oauthState = "oauth-state-test-token-123456";
    const googleSub = `google-sub-${crypto.randomUUID()}`;
    const googleEmail = `oauth-${crypto.randomUUID()}@example.test`;

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({ access_token: "mock-google-access-token" }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          sub: googleSub,
          email: googleEmail,
          email_verified: true,
          name: "OAuth Test User",
          picture: "https://example.com/avatar.png",
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Rollback if writeAuditLog fails -> user must NOT be committed and cookie must NOT be set
    cookieJar.set(OAUTH_STATE_COOKIE_NAME, oauthState);
    const auditSpy = vi
      .spyOn(auditModule, "writeAuditLog")
      .mockRejectedValueOnce(new Error("Audit insert failed"));

    const rollbackCbReq = new NextRequest(
      `http://localhost:3000/api/auth/google/callback?code=authcode&state=${oauthState}`,
      { headers: { "x-request-id": "req-google-rb-01" } }
    );
    const rollbackCbRes = await googleCallbackGet(rollbackCbReq);
    expect(rollbackCbRes.status).toBe(307);
    expect(rollbackCbRes.headers.get("location")).toContain(
      "authError=google_callback_error"
    );
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(
      await testPrisma.user.findUnique({ where: { email: googleEmail } })
    ).toBeNull();
    auditSpy.mockRestore();

    // 2. Valid Google OAuth creates User + UserSession + AuditLog
    cookieJar.set(OAUTH_STATE_COOKIE_NAME, oauthState);
    const okCbReq = new NextRequest(
      `http://localhost:3000/api/auth/google/callback?code=authcode&state=${oauthState}`,
      { headers: { "x-request-id": "req-google-ok-01" } }
    );
    const okCbRes = await googleCallbackGet(okCbReq);
    expect(okCbRes.status).toBe(307);
    expect(okCbRes.headers.get("location")).toBe(`${process.env.NEXT_PUBLIC_APP_URL}/`);

    const createdUser = await testPrisma.user.findUnique({
      where: { email: googleEmail },
    });
    expect(createdUser).not.toBeNull();
    createdUserIds.push(createdUser!.id);

    const oauthToken = cookieJar.get(SESSION_COOKIE_NAME);
    expect(oauthToken).toBeTruthy();
    const oauthSessionId = decodeJwt(oauthToken!).jti as string;
    const oauthDbSess = await testPrisma.userSession.findUnique({
      where: { id: oauthSessionId },
    });
    expect(oauthDbSess?.userId).toBe(createdUser!.id);

    const oauthAudit = await testPrisma.auditLog.findFirst({
      where: { requestId: "req-google-ok-01" },
    });
    expect(oauthAudit?.action).toBe("AUTH_GOOGLE_LOGIN_SUCCESS");
    expect(oauthAudit?.outcome).toBe("SUCCESS");

    // 3. Suspended Google user denied and no new session created
    await testPrisma.user.update({
      where: { id: createdUser!.id },
      data: { isSuspended: true },
    });
    resetCookieJar();
    cookieJar.set(OAUTH_STATE_COOKIE_NAME, oauthState);
    const suspCbReq = new NextRequest(
      `http://localhost:3000/api/auth/google/callback?code=authcode&state=${oauthState}`,
      { headers: { "x-request-id": "req-google-susp-01" } }
    );
    const suspCbRes = await googleCallbackGet(suspCbReq);
    expect(suspCbRes.headers.get("location")).toContain(
      "authError=account_suspended"
    );
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
  });

  it("rotates sessions atomically on accept-terms and onboarding while keeping signup bonus idempotent", async () => {
    const user = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const s1 = await createUserSession({ userId: user.id }, testPrisma);

    const otpPlain = "482913";
    await testPrisma.emailOtpChallenge.create({
      data: {
        userId: user.id,
        email: user.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode(otpPlain),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    // Rollback check on accept-terms: force audit failure -> old session stays active, no bonus, no cookie
    resetCookieJar(s1.token);
    const auditSpy = vi
      .spyOn(auditModule, "writeAuditLog")
      .mockRejectedValueOnce(new Error("Audit DB down"));

    const rbTermsReq = new NextRequest(
      "http://localhost:3000/api/auth/accept-terms",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-request-id": "req-terms-rb-01",
        },
        body: JSON.stringify({
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: otpPlain,
        }),
      }
    );
    const rbTermsRes = await acceptTermsPost(rbTermsReq);
    expect(rbTermsRes.status).toBe(500);
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBe(s1.token);
    expect(
      await testPrisma.ledgerEntry.count({
        where: { userId: user.id, type: "SIGNUP_BONUS" },
      })
    ).toBe(0);
    auditSpy.mockRestore();

    // Valid accept-terms rotates s1 -> s2 and credits SIGNUP_BONUS once
    const okTermsReq = new NextRequest(
      "http://localhost:3000/api/auth/accept-terms",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-request-id": "req-terms-ok-01",
        },
        body: JSON.stringify({
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: otpPlain,
        }),
      }
    );
    const expectedSignupBonus = getEnv().SIGNUP_BONUS_TOKENS;
    const okTermsRes = await acceptTermsPost(okTermsReq);
    expect(okTermsRes.status).toBe(200);
    const okTermsBody = await okTermsRes.json();
    expect(okTermsBody.user.availableTokens).toBe(expectedSignupBonus);

    const s2Token = cookieJar.get(SESSION_COOKIE_NAME)!;
    const s2Id = decodeJwt(s2Token).jti as string;
    expect(s2Id).not.toBe(s1.session.id);

    const s1Row = await testPrisma.userSession.findUnique({
      where: { id: s1.session.id },
    });
    expect(s1Row?.revokedAt).not.toBeNull();
    expect(s1Row?.revokeReason).toBe("SESSION_ROTATED_TERMS");

    const termsAudit = await testPrisma.auditLog.findFirst({
      where: { requestId: "req-terms-ok-01" },
    });
    expect(termsAudit?.action).toBe("AUTH_TERMS_ACCEPTED");
    expect(termsAudit?.entityId).toBe(s2Id);

    // Onboarding rotates s2 -> s3 and deduplicates SIGNUP_BONUS (no duplicate ledger credit)
    const onboardReq = new NextRequest(
      "http://localhost:3000/api/profile/onboarding",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-request-id": "req-onboard-ok-01",
        },
        body: JSON.stringify({
          displayName: "Creator Alpha",
          phone: nextPhone(),
          bkashNumber: nextPhone(),
          socialHandles: { instagram: "@creator_alpha" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
        }),
      }
    );
    const onboardRes = await onboardingPost(onboardReq);
    expect(onboardRes.status).toBe(200);
    const onboardBody = await onboardRes.json();
    expect(onboardBody.user.profileCompleted).toBe(true);
    expect(onboardBody.user.availableTokens).toBe(expectedSignupBonus);

    expect(
      await testPrisma.ledgerEntry.count({
        where: { userId: user.id, type: "SIGNUP_BONUS" },
      })
    ).toBe(expectedSignupBonus > 0 ? 1 : 0);

    const s3Token = cookieJar.get(SESSION_COOKIE_NAME)!;
    const s3Id = decodeJwt(s3Token).jti as string;
    expect(s3Id).not.toBe(s2Id);

    const s2Row = await testPrisma.userSession.findUnique({
      where: { id: s2Id },
    });
    expect(s2Row?.revokedAt).not.toBeNull();
    expect(s2Row?.revokeReason).toBe("SESSION_ROTATED_ONBOARDING");

    const onboardAudit = await testPrisma.auditLog.findFirst({
      where: { requestId: "req-onboard-ok-01" },
    });
    expect(onboardAudit?.action).toBe("PROFILE_ONBOARDED");
    expect(onboardAudit?.entityId).toBe(s3Id);
  });

  it("handles logout revocation, audit-failure visibility, 503 DB failure, and idempotent repeats", async () => {
    const user = await createRouteTestUser({
      profileCompleted: true,
      hasAcceptedLatestTerms: true,
    });

    // 1. Live logout -> revokes session, clears cookie, writes AUTH_LOGOUT
    const s1 = await createUserSession({ userId: user.id }, testPrisma);
    resetCookieJar(s1.token);

    const logoutRes1 = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { "x-request-id": "req-logout-ok-01" },
      })
    );
    expect(logoutRes1.status).toBe(200);
    expect(await logoutRes1.json()).toEqual({
      ok: true,
      revoked: true,
      auditRecorded: true,
      auditStatus: "RECORDED",
    });
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);

    const revokedRow = await testPrisma.userSession.findUnique({
      where: { id: s1.session.id },
    });
    expect(revokedRow?.revokedAt).not.toBeNull();
    expect(revokedRow?.revokeReason).toBe("USER_LOGOUT");

    // 2. Repeated logout with same revoked token -> idempotent, auditStatus: NOT_ATTEMPTED, auditRecorded: null
    resetCookieJar(s1.token);
    const logoutRepeat = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { "x-request-id": "req-logout-repeat-01" },
      })
    );
    expect(logoutRepeat.status).toBe(200);
    expect(await logoutRepeat.json()).toEqual({
      ok: true,
      revoked: false,
      auditRecorded: null,
      auditStatus: "NOT_ATTEMPTED",
    });
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);

    // 3. Missing session cookie -> auditRecorded: null, auditStatus: NOT_ATTEMPTED
    resetCookieJar();
    const logoutEmpty = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
      })
    );
    expect(logoutEmpty.status).toBe(200);
    expect(await logoutEmpty.json()).toEqual({
      ok: true,
      revoked: false,
      auditRecorded: null,
      auditStatus: "NOT_ATTEMPTED",
    });

    // 4. Audit write failure after revocation -> session stays REVOKED, cookie cleared, observable failure
    const s2 = await createUserSession({ userId: user.id }, testPrisma);
    resetCookieJar(s2.token);
    const consoleSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const auditFailSpy = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("Audit store down"));

    const logoutAuditFail = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { "x-request-id": "req-logout-auditfail-01" },
      })
    );
    expect(logoutAuditFail.status).toBe(200);
    expect(logoutAuditFail.headers.get("X-Audit-Status")).toBe("FAILED");
    expect(logoutAuditFail.headers.get("X-Audit-Recorded")).toBe("false");
    expect(await logoutAuditFail.json()).toEqual({
      ok: true,
      revoked: true,
      auditRecorded: false,
      auditStatus: "FAILED",
    });
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(
      (await testPrisma.userSession.findUnique({ where: { id: s2.session.id } }))
        ?.revokedAt
    ).not.toBeNull();
    expect(consoleSpy).toHaveBeenCalled();
    auditFailSpy.mockRestore();
    consoleSpy.mockRestore();

    // 5. DB revocation failure -> returns 503 and MUST NOT clear cookie
    const s3 = await createUserSession({ userId: user.id }, testPrisma);
    resetCookieJar(s3.token);
    const revFailSpy = vi
      .spyOn(prisma.userSession, "updateMany")
      .mockRejectedValueOnce(new Error("DB offline"));
    const consoleErrSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const logout503 = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { "x-request-id": "req-logout-503-01" },
      })
    );
    expect(logout503.status).toBe(503);
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBe(s3.token);
    revFailSpy.mockRestore();
    consoleErrSpy.mockRestore();
  });

  it("ping returns 409 without clearing cookie after recent rotation, and 401 for logout/suspended/expired", async () => {
    const user = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const oldSession = await createUserSession({ userId: user.id }, testPrisma);

    // Perform real onboarding rotation oldSession -> newSession (with valid REGISTER OTP)
    const pingOtpPlain = "913579";
    await testPrisma.emailOtpChallenge.create({
      data: {
        userId: user.id,
        email: user.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode(pingOtpPlain),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });
    resetCookieJar(oldSession.token);
    const onboardRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({
          displayName: "Race Tester",
          phone: nextPhone(),
          bkashNumber: nextPhone(),
          socialHandles: { x: "@race_tester" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: pingOtpPlain,
        }),
      })
    );
    expect(onboardRes.status).toBe(200);

    // Simulate delayed concurrent ping presenting the just-rotated oldSession token
    resetCookieJar(oldSession.token);
    const rotatedPingRes = await pingPost();
    expect(rotatedPingRes.status).toBe(409);
    // Crucial: 409 must NOT delete the browser cookie
    expect(cookieOps.filter((op) => op.op === "delete")).toHaveLength(0);
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBe(oldSession.token);

    // Genuinely logged-out session must still receive 401 and clear cookie
    const logoutSession = await createUserSession({ userId: user.id }, testPrisma);
    await testPrisma.userSession.update({
      where: { id: logoutSession.session.id },
      data: { revokedAt: new Date(), revokeReason: "USER_LOGOUT" },
    });
    resetCookieJar(logoutSession.token);
    const loggedOutPing = await pingPost();
    expect(loggedOutPing.status).toBe(401);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);

    // Suspended admin rejected by getCurrentUser, requireAdminUser, and ping (401)
    const admin = await createRouteTestUser({
      role: "ADMIN",
      isSuspended: false,
      profileCompleted: true,
      hasAcceptedLatestTerms: true,
    });
    const adminSess = await createUserSession({ userId: admin.id }, testPrisma);

    await testPrisma.user.update({
      where: { id: admin.id },
      data: { isSuspended: true },
    });
    resetCookieJar(adminSess.token);
    expect(await getCurrentUser()).toBeNull();
    expect(await requireAdminUser()).toEqual({
      ok: false,
      status: 401,
      error: "Authentication required",
    });
    const suspPing = await pingPost();
    expect(suspPing.status).toBe(401);
    expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(false);

    // Cleanup any active sessions from test
    await revokeAllUserSessions(user.id, "TEST_CLEANUP", testPrisma);
  });

  it("enforces REGISTER OTP on onboarding, commits failed attempts even when audit fails, preserves validation ordering, and supports accept-terms compatibility", async () => {
    const user = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const otherUser = await createRouteTestUser({
      phone: nextPhone(),
      profileCompleted: true,
      hasAcceptedLatestTerms: true,
    });
    const sess = await createUserSession({ userId: user.id }, testPrisma);
    resetCookieJar(sess.token);

    // 1. GET /api/auth/me reports registerOtpVerified: false before OTP verification
    const meBefore = await meGet();
    const meBeforeJson = await meBefore.json();
    expect(meBeforeJson.user?.registerOtpVerified).toBe(false);

    // 2. Missing OTP -> 400 + PROFILE_ONBOARDING_OTP_DENIED + no bonus/session rotation
    const missingOtpRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-request-id": "req-onb-missing-otp-01",
        },
        body: JSON.stringify({
          displayName: "New Creator",
          phone: nextPhone(),
          bkashNumber: nextPhone(),
          socialHandles: { youtube: "@new_creator" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
        }),
      })
    );
    expect(missingOtpRes.status).toBe(400);
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBe(sess.token);
    expect(
      await testPrisma.auditLog.findFirst({
        where: {
          requestId: "req-onb-missing-otp-01",
          action: "PROFILE_ONBOARDING_OTP_DENIED",
          outcome: "DENIED",
        },
      })
    ).not.toBeNull();

    // 3. Wrong OTP while denial audit write fails -> attempts STILL incremented, failure observable
    const challenge = await testPrisma.emailOtpChallenge.create({
      data: {
        userId: user.id,
        email: user.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode("654321"),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });
    // Cross-user OTP must not verify this user
    await testPrisma.emailOtpChallenge.create({
      data: {
        userId: otherUser.id,
        email: otherUser.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode("999999"),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    const consoleSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const auditFailSpy = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("Audit store offline"));

    const wrongOtpRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-request-id": "req-onb-wrong-otp-01",
        },
        body: JSON.stringify({
          displayName: "New Creator",
          phone: nextPhone(),
          bkashNumber: nextPhone(),
          socialHandles: { youtube: "@new_creator" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: "999999",
        }),
      })
    );
    expect(wrongOtpRes.status).toBe(400);
    expect(wrongOtpRes.headers.get("X-Audit-Status")).toBe("FAILED");
    expect(wrongOtpRes.headers.get("X-Audit-Recorded")).toBe("false");
    expect(await wrongOtpRes.json()).toMatchObject({
      auditRecorded: false,
      auditStatus: "FAILED",
    });
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBe(sess.token);
    expect(consoleSpy).toHaveBeenCalled();

    const updatedChallenge = await testPrisma.emailOtpChallenge.findUnique({
      where: { id: challenge.id },
    });
    expect(updatedChallenge?.attempts).toBe(1);
    auditFailSpy.mockRestore();
    consoleSpy.mockRestore();

    // 4. Phone conflict (409) BEFORE OTP consumption must NOT consume valid OTP
    const myPhone = nextPhone();
    const conflictRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({
          displayName: "New Creator",
          phone: otherUser.phone,
          bkashNumber: myPhone,
          socialHandles: { youtube: "@new_creator" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: "654321",
        }),
      })
    );
    expect(conflictRes.status).toBe(409);
    const unconsumedAfterConflict =
      await testPrisma.emailOtpChallenge.findUnique({
        where: { id: challenge.id },
      });
    expect(unconsumedAfterConflict?.consumedAt).toBeNull();

    // 5. Rollback on PROFILE_ONBOARDED audit failure rolls back OTP consumedAt, bonus, and session rotation
    const txAuditFailSpy = vi
      .spyOn(auditModule, "writeAuditLog")
      .mockRejectedValueOnce(new Error("Audit TX failure"));
    const rbRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({
          displayName: "New Creator",
          phone: myPhone,
          bkashNumber: myPhone,
          socialHandles: { youtube: "@new_creator" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: "654321",
        }),
      })
    );
    expect(rbRes.status).toBe(500);
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBe(sess.token);
    expect(
      (
        await testPrisma.emailOtpChallenge.findUnique({
          where: { id: challenge.id },
        })
      )?.consumedAt
    ).toBeNull();
    txAuditFailSpy.mockRestore();

    // 6. Valid REGISTER OTP activates user, consumes OTP, rotates session, and blocks replay
    const okRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.21",
          "x-request-id": "req-onb-valid-otp-01",
        },
        body: JSON.stringify({
          displayName: "New Creator",
          phone: myPhone,
          bkashNumber: myPhone,
          socialHandles: { youtube: "@new_creator" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: "654321",
        }),
      })
    );
    expect(okRes.status).toBe(200);
    const rotatedToken = cookieJar.get(SESSION_COOKIE_NAME)!;
    expect(decodeJwt(rotatedToken).jti).not.toBe(sess.session.id);

    // REGISTER OTP send is now blocked once terms + OTP verification are complete
    const otpSendAfterRes = await otpSendPost(
      new NextRequest("http://localhost:3000/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({ purpose: "REGISTER" }),
      })
    );
    expect(otpSendAfterRes.status).toBe(400);

    // Replaying onboarding fails with 409 (already completed)
    const replayRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({
          displayName: "New Creator",
          phone: myPhone,
          bkashNumber: myPhone,
          socialHandles: { youtube: "@new_creator" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: "654321",
        }),
      })
    );
    expect(replayRes.status).toBe(409);

    await revokeAllUserSessions(user.id, "TEST_CLEANUP", testPrisma);
  });

  it("does not trust hasAcceptedLatestTerms alone for partial historical accounts and blocks concurrent onboarding races", async () => {
    // 1. Historical partial account: hasAcceptedLatestTerms = true WITHOUT any consumed REGISTER OTP
    const legacyPartial = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: true,
    });
    const legacySess = await createUserSession(
      { userId: legacyPartial.id },
      testPrisma
    );
    resetCookieJar(legacySess.token);

    // /api/auth/me detects missing consumed REGISTER OTP
    const mePartialRes = await meGet();
    const mePartialJson = await mePartialRes.json();
    expect(mePartialJson.user?.registerOtpVerified).toBe(false);

    // Onboarding without OTP MUST still be rejected despite hasAcceptedLatestTerms === true
    const bypassAttempt = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({
          displayName: "Legacy Bypass",
          phone: nextPhone(),
          bkashNumber: nextPhone(),
          socialHandles: { x: "@legacy_bypass" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
        }),
      })
    );
    expect(bypassAttempt.status).toBe(400);

    // /api/otp/send allows sending REGISTER OTP so partial historical user is not deadlocked
    let sentCode = "";
    const mailerSpy = vi
      .spyOn(mailerModule, "sendOtpEmail")
      .mockImplementation(async ({ code }) => {
        sentCode = code;
      });
    const sendOtpRes = await otpSendPost(
      new NextRequest("http://localhost:3000/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({ purpose: "REGISTER" }),
      })
    );
    expect(sendOtpRes.status).toBe(200);
    expect(sentCode).toMatch(/^\d{6}$/);
    mailerSpy.mockRestore();

    // 2. Concurrent onboarding requests sharing the same session + valid OTP: strictly ONE succeeds
    const concurrentPhone = nextPhone();
    const reqPayload = JSON.stringify({
      displayName: "Concurrent Creator",
      phone: concurrentPhone,
      bkashNumber: concurrentPhone,
      socialHandles: { x: "@concurrent_creator" },
      termsVersion: CURRENT_TERMS_VERSION,
      acknowledgePlatformRisk: true,
      acknowledgeTokenRules: true,
      otpCode: sentCode,
    });

    const [resA, resB] = await Promise.all([
      onboardingPost(
        new NextRequest("http://localhost:3000/api/profile/onboarding", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: reqPayload,
        })
      ),
      onboardingPost(
        new NextRequest("http://localhost:3000/api/profile/onboarding", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: reqPayload,
        })
      ),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 401]);

    // Exactly 1 consent record, 1 SIGNUP_BONUS ledger entry, and 1 active rotated session
    expect(
      await testPrisma.consentRecord.count({
        where: { userId: legacyPartial.id },
      })
    ).toBe(1);
    expect(
      await testPrisma.ledgerEntry.count({
        where: { userId: legacyPartial.id, type: "SIGNUP_BONUS" },
      })
    ).toBe(getEnv().SIGNUP_BONUS_TOKENS > 0 ? 1 : 0);
    expect(
      await testPrisma.userSession.count({
        where: { userId: legacyPartial.id, revokedAt: null },
      })
    ).toBe(1);

    // 3. Expired OTP rejected cleanly
    const expiredOtpUser = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const expSess = await createUserSession(
      { userId: expiredOtpUser.id },
      testPrisma
    );
    await testPrisma.emailOtpChallenge.create({
      data: {
        userId: expiredOtpUser.id,
        email: expiredOtpUser.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode("112233"),
        expiresAt: new Date(Date.now() - 10_000),
      },
    });
    resetCookieJar(expSess.token);
    const expiredOtpRes = await onboardingPost(
      new NextRequest("http://localhost:3000/api/profile/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({
          displayName: "Expired OTP User",
          phone: nextPhone(),
          bkashNumber: nextPhone(),
          socialHandles: { x: "@expired_otp" },
          termsVersion: CURRENT_TERMS_VERSION,
          acknowledgePlatformRisk: true,
          acknowledgeTokenRules: true,
          otpCode: "112233",
        }),
      })
    );
    expect(expiredOtpRes.status).toBe(400);

    await revokeAllUserSessions(legacyPartial.id, "TEST_CLEANUP", testPrisma);
    await revokeAllUserSessions(expiredOtpUser.id, "TEST_CLEANUP", testPrisma);
  });

  it("serializes concurrent accept-terms and onboarding without 40P01 deadlocks and prevents invalid/expired/revoked sessions from consuming OTPs", async () => {
    // 1. Concurrent accept-terms + onboarding sharing the same user & sessionId
    const sharedUser = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const sharedSess = await createUserSession(
      { userId: sharedUser.id },
      testPrisma
    );
    const otpPlain = "739182";
    await testPrisma.emailOtpChallenge.create({
      data: {
        userId: sharedUser.id,
        email: sharedUser.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode(otpPlain),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    resetCookieJar(sharedSess.token);
    const racePhone = nextPhone();

    const [termsRaceRes, onboardRaceRes] = await Promise.all([
      acceptTermsPost(
        new NextRequest("http://localhost:3000/api/auth/accept-terms", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: JSON.stringify({
            termsVersion: CURRENT_TERMS_VERSION,
            acknowledgePlatformRisk: true,
            acknowledgeTokenRules: true,
            otpCode: otpPlain,
          }),
        })
      ),
      onboardingPost(
        new NextRequest("http://localhost:3000/api/profile/onboarding", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: JSON.stringify({
            displayName: "Deadlock Race User",
            phone: racePhone,
            bkashNumber: racePhone,
            socialHandles: { instagram: "@deadlock_race" },
            termsVersion: CURRENT_TERMS_VERSION,
            acknowledgePlatformRisk: true,
            acknowledgeTokenRules: true,
            otpCode: otpPlain,
          }),
        })
      ),
    ]);

    const raceStatuses = [termsRaceRes.status, onboardRaceRes.status].sort();
    // Strictly one succeeds (200) and one is cleanly rejected (401), never a 500 deadlock
    expect(raceStatuses).toEqual([200, 401]);
    expect(
      await testPrisma.consentRecord.count({ where: { userId: sharedUser.id } })
    ).toBe(1);
    expect(
      await testPrisma.ledgerEntry.count({
        where: { userId: sharedUser.id, type: "SIGNUP_BONUS" },
      })
    ).toBe(getEnv().SIGNUP_BONUS_TOKENS > 0 ? 1 : 0);
    expect(
      await testPrisma.userSession.count({
        where: { userId: sharedUser.id, revokedAt: null },
      })
    ).toBe(1);

    // 2. Concurrent accept-terms + onboarding across TWO distinct active sessions on the same user
    const twoSessUser = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const sessA = await createUserSession({ userId: twoSessUser.id }, testPrisma);
    const sessB = await createUserSession({ userId: twoSessUser.id }, testPrisma);
    const twoSessOtp = "824619";
    await testPrisma.emailOtpChallenge.create({
      data: {
        userId: twoSessUser.id,
        email: twoSessUser.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode(twoSessOtp),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    // Pin session cookie per request using spy on cookies().get for deterministic two-session concurrency
    const twoSessPhone = nextPhone();
    const origGet = (await import("next/headers")).cookies;
    const cookieSpy = vi
      .spyOn(await import("next/headers"), "cookies")
      .mockImplementation(async () => {
        const real = await origGet();
        return real;
      });
    cookieSpy.mockRestore();

    // Alternate tokens cleanly via cookieJar.get mock per endpoint call:
    let callCounter = 0;
    const headersMod = await import("next/headers");
    const dualCookieSpy = vi
      .spyOn(headersMod, "cookies")
      .mockImplementation(async () => {
        const idx = callCounter++;
        const assignedToken = idx % 2 === 0 ? sessA.token : sessB.token;
        return {
          get(name: string) {
            return name === SESSION_COOKIE_NAME
              ? { name, value: assignedToken }
              : undefined;
          },
          set(name: string, value: string) {
            cookieJar.set(name, value);
          },
          delete(name: string) {
            cookieJar.delete(name);
          },
        } as unknown as Awaited<ReturnType<typeof headersMod.cookies>>;
      });

    const [dualTermsRes, dualOnboardRes] = await Promise.all([
      acceptTermsPost(
        new NextRequest("http://localhost:3000/api/auth/accept-terms", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: JSON.stringify({
            termsVersion: CURRENT_TERMS_VERSION,
            acknowledgePlatformRisk: true,
            acknowledgeTokenRules: true,
            otpCode: twoSessOtp,
          }),
        })
      ),
      onboardingPost(
        new NextRequest("http://localhost:3000/api/profile/onboarding", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: JSON.stringify({
            displayName: "Dual Session User",
            phone: twoSessPhone,
            bkashNumber: twoSessPhone,
            socialHandles: { instagram: "@dual_sess" },
            termsVersion: CURRENT_TERMS_VERSION,
            acknowledgePlatformRisk: true,
            acknowledgeTokenRules: true,
            otpCode: twoSessOtp,
          }),
        })
      ),
    ]);
    dualCookieSpy.mockRestore();

    const dualStatuses = [dualTermsRes.status, dualOnboardRes.status].sort();
    expect(dualStatuses).toEqual([200, 400]);
    expect(
      await testPrisma.consentRecord.count({ where: { userId: twoSessUser.id } })
    ).toBe(1);
    expect(
      await testPrisma.ledgerEntry.count({
        where: { userId: twoSessUser.id, type: "SIGNUP_BONUS" },
      })
    ).toBe(getEnv().SIGNUP_BONUS_TOKENS > 0 ? 1 : 0);

    // 3. Invalid, expired, and revoked sessions must NEVER consume OTPs
    const inactiveSessUser = await createRouteTestUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const revSess = await createUserSession(
      { userId: inactiveSessUser.id },
      testPrisma
    );
    await testPrisma.userSession.update({
      where: { id: revSess.session.id },
      data: { revokedAt: new Date(), revokeReason: "USER_LOGOUT" },
    });
    const expDbSess = await createUserSession(
      { userId: inactiveSessUser.id },
      testPrisma
    );
    await testPrisma.userSession.update({
      where: { id: expDbSess.session.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    const inactiveOtp = "519283";
    const challenge = await testPrisma.emailOtpChallenge.create({
      data: {
        userId: inactiveSessUser.id,
        email: inactiveSessUser.email,
        purpose: "REGISTER",
        codeHash: hashOtpCode(inactiveOtp),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    const badTokens = [revSess.token, expDbSess.token, "malformed.jwt.token"];
    for (const token of badTokens) {
      resetCookieJar(token);
      const tRes = await acceptTermsPost(
        new NextRequest("http://localhost:3000/api/auth/accept-terms", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: JSON.stringify({
            termsVersion: CURRENT_TERMS_VERSION,
            acknowledgePlatformRisk: true,
            acknowledgeTokenRules: true,
            otpCode: inactiveOtp,
          }),
        })
      );
      expect(tRes.status).toBe(401);

      const oPhone = nextPhone();
      const oRes = await onboardingPost(
        new NextRequest("http://localhost:3000/api/profile/onboarding", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.20" },
          body: JSON.stringify({
            displayName: "Inactive Sess",
            phone: oPhone,
            bkashNumber: oPhone,
            socialHandles: { x: "@inactive_sess" },
            termsVersion: CURRENT_TERMS_VERSION,
            acknowledgePlatformRisk: true,
            acknowledgeTokenRules: true,
            otpCode: inactiveOtp,
          }),
        })
      );
      expect(oRes.status).toBe(401);
    }

    const untouchedChallenge = await testPrisma.emailOtpChallenge.findUnique({
      where: { id: challenge.id },
    });
    expect(untouchedChallenge?.consumedAt).toBeNull();
    expect(untouchedChallenge?.attempts).toBe(0);

    await revokeAllUserSessions(sharedUser.id, "TEST_CLEANUP", testPrisma);
    await revokeAllUserSessions(twoSessUser.id, "TEST_CLEANUP", testPrisma);
    await revokeAllUserSessions(inactiveSessUser.id, "TEST_CLEANUP", testPrisma);
  });
});
