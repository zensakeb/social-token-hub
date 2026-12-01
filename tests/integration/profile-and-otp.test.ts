import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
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
import { SESSION_COOKIE_NAME, createUserSession } from "@/lib/auth";
import { PATCH as profilePatch } from "@/app/api/profile/route";
import { POST as otpSendPost } from "@/app/api/otp/send/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as acceptTermsPost } from "@/app/api/auth/accept-terms/route";
import { POST as onboardingPost } from "@/app/api/profile/onboarding/route";
import { POST as previewPost } from "@/app/api/campaigns/preview/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { POST as pingPost } from "@/app/api/auth/ping/route";

const testDatabaseUrl = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

const createdUserIds: string[] = [];
let phoneCounter = 30000000;

function nextPhone(): string {
  phoneCounter += 1;
  return `019${String(phoneCounter).padStart(8, "0")}`;
}

async function createRouteUser(overrides?: {
  email?: string;
  phone?: string | null;
  displayName?: string;
  bkashNumber?: string;
  profileCompleted?: boolean;
  hasAcceptedLatestTerms?: boolean;
}) {
  const id = crypto.randomUUID();
  const phone = overrides?.phone === undefined ? nextPhone() : overrides.phone;
  const user = await testPrisma.user.create({
    data: {
      id,
      email: overrides?.email ?? `substep28-${id}@example.test`,
      phone,
      displayName: overrides?.displayName ?? "Initial Name",
      bkashNumber: overrides?.bkashNumber ?? phone ?? "01900000001",
      role: "USER",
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

function makeJsonReq(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": "198.51.100.30",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeAll(async () => {
  await testPrisma.$queryRaw`SELECT 1`;
});

beforeEach(() => {
  resetCookieJar();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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

describe("Substep 2.8 non-financial security & audit integration (127.0.0.1:5433)", () => {
  it("PATCH /api/profile enforces activation guard, rolls back on audit failure, and writes PII-free PROFILE_UPDATED audit", async () => {
    // 1. Un-activated users are denied (403) with PROFILE_UPDATE_DENIED
    const partialUser = await createRouteUser({
      profileCompleted: false,
      hasAcceptedLatestTerms: true,
    });
    const partialSession = await createUserSession({ userId: partialUser.id });
    resetCookieJar(partialSession.token);

    const deniedRes = await profilePatch(
      makeJsonReq("http://127.0.0.1:3000/api/profile", "PATCH", {
        displayName: "Should Not Save",
        bkashNumber: "01711111111",
        socialHandles: { youtube: "@blocked" },
      })
    );
    expect(deniedRes.status).toBe(403);

    const unchangedPartial = await testPrisma.user.findUniqueOrThrow({
      where: { id: partialUser.id },
    });
    expect(unchangedPartial.displayName).toBe("Initial Name");

    const deniedAudit = await testPrisma.auditLog.findFirst({
      where: {
        actorUserId: partialUser.id,
        action: "PROFILE_UPDATE_DENIED",
      },
    });
    expect(deniedAudit?.outcome).toBe("DENIED");
    expect(deniedAudit?.metadata).toMatchObject({
      reason: "ACCOUNT_NOT_ACTIVATED",
      statusCode: 403,
    });

    // 2. Activated user update rolls back atomically if transactional writeAuditLog throws
    //    and outer catch sanitizes logs (no raw error details or PII logged)
    const activatedUser = await createRouteUser({
      displayName: "Original Activated",
      bkashNumber: "01722222222",
    });
    await testPrisma.user.update({
      where: { id: activatedUser.id },
      data: { socialHandles: { youtube: "@existing" } },
    });
    const activeSession = await createUserSession({ userId: activatedUser.id });
    resetCookieJar(activeSession.token);

    const errLogSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const writeAuditSpy = vi
      .spyOn(auditModule, "writeAuditLog")
      .mockRejectedValueOnce(
        new Error("Audit storage unavailable 01899999999 @rolledback")
      );

    const rollbackRes = await profilePatch(
      makeJsonReq("http://127.0.0.1:3000/api/profile", "PATCH", {
        displayName: "Rolled Back Name",
        bkashNumber: "01899999999",
        socialHandles: { youtube: "@rolledback" },
      })
    );
    expect(rollbackRes.status).toBe(500);
    expect(JSON.stringify(errLogSpy.mock.calls)).not.toContain("01899999999");
    expect(JSON.stringify(errLogSpy.mock.calls)).not.toContain("@rolledback");

    const afterRollback = await testPrisma.user.findUniqueOrThrow({
      where: { id: activatedUser.id },
    });
    expect(afterRollback.displayName).toBe("Original Activated");
    expect(afterRollback.bkashNumber).toBe("01722222222");

    writeAuditSpy.mockRestore();
    errLogSpy.mockRestore();

    // 3. Valid update with unchanged socialHandles omits "socialHandles" from changedFields
    const noHandleChangeRes = await profilePatch(
      makeJsonReq("http://127.0.0.1:3000/api/profile", "PATCH", {
        displayName: "Updated Name Only",
        bkashNumber: "01722222222",
        socialHandles: { youtube: "@existing" },
      })
    );
    expect(noHandleChangeRes.status).toBe(200);

    const noHandleChangeAudit = await testPrisma.auditLog.findFirst({
      where: {
        actorUserId: activatedUser.id,
        action: "PROFILE_UPDATED",
      },
      orderBy: { createdAt: "desc" },
    });
    expect(noHandleChangeAudit?.metadata).toMatchObject({
      details: "displayName",
      statusCode: 200,
    });

    // 3b. Whitespace difference between stored handle (" @whitespace ") and normalized persisted handle ("@whitespace")
    //     MUST record "socialHandles" in changedFields because the persisted JSON changes
    await testPrisma.user.update({
      where: { id: activatedUser.id },
      data: { socialHandles: { youtube: " @whitespace " } },
    });
    const whitespaceChangeRes = await profilePatch(
      makeJsonReq("http://127.0.0.1:3000/api/profile", "PATCH", {
        displayName: "Updated Name Only",
        bkashNumber: "01722222222",
        socialHandles: { youtube: "@whitespace" },
      })
    );
    expect(whitespaceChangeRes.status).toBe(200);

    const whitespaceAudit = await testPrisma.auditLog.findFirst({
      where: {
        actorUserId: activatedUser.id,
        action: "PROFILE_UPDATED",
      },
      orderBy: { createdAt: "desc" },
    });
    expect(whitespaceAudit?.metadata).toMatchObject({
      details: "socialHandles",
      statusCode: 200,
    });

    // Restore exact handle for next check
    await testPrisma.user.update({
      where: { id: activatedUser.id },
      data: { socialHandles: { youtube: "@existing" } },
    });

    // 4. Valid update with modified socialHandles & bKash includes both in changedFields with zero PII values
    const okRes = await profilePatch(
      makeJsonReq("http://127.0.0.1:3000/api/profile", "PATCH", {
        displayName: "Updated Creator",
        avatarUrl: "https://cdn.example.test/avatar.png",
        bkashNumber: "01888888888",
        socialHandles: { youtube: "@creatorhandle" },
      })
    );
    expect(okRes.status).toBe(200);

    const afterSuccess = await testPrisma.user.findUniqueOrThrow({
      where: { id: activatedUser.id },
    });
    expect(afterSuccess.displayName).toBe("Updated Creator");
    expect(afterSuccess.bkashNumber).toBe("01888888888");

    const okAudit = await testPrisma.auditLog.findFirst({
      where: {
        actorUserId: activatedUser.id,
        action: "PROFILE_UPDATED",
      },
      orderBy: { createdAt: "desc" },
    });
    expect(okAudit?.outcome).toBe("SUCCESS");
    expect(okAudit?.metadata).toMatchObject({
      details: "displayName,avatarUrl,bkashNumber,socialHandles",
      hasImage: true,
      statusCode: 200,
    });
    const serializedMeta = JSON.stringify(okAudit?.metadata ?? {});
    expect(serializedMeta).not.toContain("Updated Creator");
    expect(serializedMeta).not.toContain("01888888888");
    expect(serializedMeta).not.toContain("@creatorhandle");
    expect(serializedMeta).not.toContain("https://cdn.example.test");
  });

  it("POST /api/otp/send logs OTP_SENT/OTP_SEND_DENIED safely, avoids duplicate sends on audit error, and handles fail-closed & SMTP delivery errors", async () => {
    const user = await createRouteUser({
      email: "otp-audit-user@example.test",
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const session = await createUserSession({ userId: user.id });
    resetCookieJar(session.token);

    // 1. Terms not accepted for DEPOSIT -> 403 + OTP_SEND_DENIED
    const noTermsRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "DEPOSIT",
      })
    );
    expect(noTermsRes.status).toBe(403);
    const noTermsAudit = await testPrisma.auditLog.findFirst({
      where: { actorUserId: user.id, action: "OTP_SEND_DENIED" },
      orderBy: { createdAt: "desc" },
    });
    expect(noTermsAudit?.metadata).toMatchObject({
      purpose: "DEPOSIT",
      reason: "TERMS_NOT_ACCEPTED",
      statusCode: 403,
    });

    // 2. Production missing SMTP -> fails closed 503 BEFORE creating challenge
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://mock.upstash.test");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
    vi.stubEnv("SMTP_USER", "");
    vi.stubEnv("SMTP_PASS", "");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ result: [1, 0, 0, 4] }), { status: 200 })
      )
    );
    const sendSpy = vi.spyOn(mailerModule, "sendOtpEmail");

    const unconfiguredRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "REGISTER",
      })
    );
    expect(unconfiguredRes.status).toBe(503);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(
      await testPrisma.emailOtpChallenge.count({ where: { userId: user.id } })
    ).toBe(0);

    const smtpAudit = await testPrisma.auditLog.findFirst({
      where: { actorUserId: user.id, action: "OTP_SEND_DENIED" },
      orderBy: { createdAt: "desc" },
    });
    expect(smtpAudit?.outcome).toBe("ERROR");
    expect(smtpAudit?.metadata).toMatchObject({
      purpose: "REGISTER",
      reason: "SMTP_NOT_CONFIGURED",
      errorCode: "MAILER_NOT_CONFIGURED",
      statusCode: 503,
    });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    // 3. Certain pre-DATA delivery error cleans up challenge so 60s cooldown is not stuck
    sendSpy.mockRejectedValueOnce(
      new mailerModule.MailerDeliveryError("EAUTH", true)
    );
    const preDataFailRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "REGISTER",
      })
    );
    expect(preDataFailRes.status).toBe(503);
    expect(
      await testPrisma.emailOtpChallenge.count({ where: { userId: user.id } })
    ).toBe(0);

    // 4. Ambiguous DATA delivery error preserves challenge (do not delete when delivery is uncertain)
    sendSpy.mockRejectedValueOnce(
      new mailerModule.MailerDeliveryError("ETIMEDOUT", false)
    );
    const ambiguousFailRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "REGISTER",
      })
    );
    expect(ambiguousFailRes.status).toBe(503);
    expect(
      await testPrisma.emailOtpChallenge.count({ where: { userId: user.id } })
    ).toBe(1);

    // 5. Post-delivery audit failure does NOT fail 200 or trigger duplicate send
    const user2 = await createRouteUser({
      email: "otp-audit-nonretry@example.test",
      profileCompleted: false,
      hasAcceptedLatestTerms: false,
    });
    const session2 = await createUserSession({ userId: user2.id });
    resetCookieJar(session2.token);

    sendSpy.mockClear();
    sendSpy.mockResolvedValueOnce(undefined);
    const auditCreateSpy = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("Audit DB hiccup"));

    const auditFailSuccessRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "REGISTER",
      })
    );
    expect(auditFailSuccessRes.status).toBe(200);
    expect(auditFailSuccessRes.headers.get("x-audit-status")).toBe("FAILED");
    expect(sendSpy).toHaveBeenCalledTimes(1); // single send only, no retry
    expect(
      await testPrisma.emailOtpChallenge.count({ where: { userId: user2.id } })
    ).toBe(1);
    auditCreateSpy.mockRestore();

    // Immediate retry hits 60s cooldown -> 429 + OTP_SEND_DENIED
    const cooldownRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "REGISTER",
      })
    );
    expect(cooldownRes.status).toBe(429);

    // 6. Normal OTP_SENT succeeds & logs safe metadata without OTP code/hash/email
    const user3 = await createRouteUser({
      email: "otp-clean-audit@example.test",
      profileCompleted: true,
      hasAcceptedLatestTerms: true,
    });
    const session3 = await createUserSession({ userId: user3.id });
    resetCookieJar(session3.token);

    sendSpy.mockImplementationOnce(async () => undefined);
    const okOtpRes = await otpSendPost(
      makeJsonReq("http://127.0.0.1:3000/api/otp/send", "POST", {
        purpose: "WITHDRAWAL",
      })
    );
    expect(okOtpRes.status).toBe(200);

    const sentAudit = await testPrisma.auditLog.findFirst({
      where: { actorUserId: user3.id, action: "OTP_SENT" },
      orderBy: { createdAt: "desc" },
    });
    expect(sentAudit?.outcome).toBe("SUCCESS");
    expect(sentAudit?.metadata).toMatchObject({
      purpose: "WITHDRAWAL",
      statusCode: 200,
    });
    expect(JSON.stringify(sentAudit?.metadata)).not.toContain(
      "otp-clean-audit@example.test"
    );
  });

  it("enforces 415 Unsupported Media Type on non-financial JSON routes while preserving bodyless logout and ping", async () => {
    const user = await createRouteUser();
    const session = await createUserSession({ userId: user.id });

    const textPlainHeaders = {
      "Content-Type": "text/plain",
      "x-forwarded-for": "198.51.100.31",
    };

    // 1. Login with text/plain -> 415
    const loginRes = await loginPost(
      new NextRequest("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: textPlainHeaders,
        body: JSON.stringify({ phone: "01700000000", password: "secret" }),
      })
    );
    expect(loginRes.status).toBe(415);
    expect(loginRes.headers.get("cache-control")).toBe("no-store");

    // 2. Authenticated routes with text/plain -> 415
    resetCookieJar(session.token);

    const acceptTermsRes = await acceptTermsPost(
      new NextRequest("http://127.0.0.1:3000/api/auth/accept-terms", {
        method: "POST",
        headers: textPlainHeaders,
        body: "{}",
      })
    );
    expect(acceptTermsRes.status).toBe(415);

    const onboardingRes = await onboardingPost(
      new NextRequest("http://127.0.0.1:3000/api/profile/onboarding", {
        method: "POST",
        headers: textPlainHeaders,
        body: "{}",
      })
    );
    expect(onboardingRes.status).toBe(415);

    const profileRes = await profilePatch(
      new NextRequest("http://127.0.0.1:3000/api/profile", {
        method: "PATCH",
        headers: textPlainHeaders,
        body: "{}",
      })
    );
    expect(profileRes.status).toBe(415);

    const otpRes = await otpSendPost(
      new NextRequest("http://127.0.0.1:3000/api/otp/send", {
        method: "POST",
        headers: textPlainHeaders,
        body: "{}",
      })
    );
    expect(otpRes.status).toBe(415);

    const previewRes = await previewPost(
      new NextRequest("http://127.0.0.1:3000/api/campaigns/preview", {
        method: "POST",
        headers: textPlainHeaders,
        body: "{}",
      })
    );
    expect(previewRes.status).toBe(415);

    // 3. Bodyless POST routes (/api/auth/ping and /api/auth/logout) keep working without Content-Type
    const pingRes = await pingPost();
    expect(pingRes.status).toBe(200);

    const logoutRes = await logoutPost(
      new NextRequest("http://127.0.0.1:3000/api/auth/logout", {
        method: "POST",
      })
    );
    expect(logoutRes.status).toBe(200);
  });
});
