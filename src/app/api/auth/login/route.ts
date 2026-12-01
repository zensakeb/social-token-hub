import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  createUserSession,
  setSessionCookie,
  verifyPassword,
} from "@/lib/auth";
import {
  extractRequestIdFromHeaders,
  tryWriteAuditLog,
  writeAuditLog,
} from "@/lib/audit";
import {
  clearRateLimitKey,
  enforceRateLimit,
  extractRateLimitIpBucket,
  extractTrustedAuditIp,
  rateLimitExceededResponse,
  rateLimitUnavailableResponse,
} from "@/lib/rate-limit";
import { requireJsonContentType } from "@/lib/request-content-type";
import { loginSchema } from "@/lib/validation";

const LOGIN_IP_LIMIT = 10;
const LOGIN_IP_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_PHONE_FAIL_WINDOW_MS = 60 * 60 * 1000;
const LOGIN_PHONE_SOFT_THRESHOLD = 5;
const LOGIN_PHONE_BASE_COOLDOWN_MS = 2 * 1000;
const LOGIN_PHONE_MAX_COOLDOWN_MS = 60 * 1000;
const LOGIN_PHONE_HARD_CEILING = 26;

let dummyBcryptHashPromise: Promise<string> | null = null;
function getDummyBcryptHash(): Promise<string> {
  if (!dummyBcryptHashPromise) {
    dummyBcryptHashPromise = bcrypt.hash(
      crypto.randomBytes(24).toString("hex"),
      12
    );
  }
  return dummyBcryptHashPromise;
}

export async function POST(request: NextRequest) {
  try {
    const ipAddress = extractTrustedAuditIp(request);
    const ipBucket = extractRateLimitIpBucket(request);
    const userAgent = request.headers.get("user-agent") ?? null;
    const requestId = extractRequestIdFromHeaders(request.headers);

    if (!ipBucket) {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "credentials",
          reason: "TRUSTED_IP_UNAVAILABLE",
          statusCode: 503,
        },
      });
      return rateLimitUnavailableResponse();
    }

    const ipRateLimit = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "login:ip",
          identifier: ipBucket,
          limit: LOGIN_IP_LIMIT,
          windowMs: LOGIN_IP_WINDOW_MS,
        },
      ],
      onBackendError: "fail-closed",
    });

    if (ipRateLimit.status === "unavailable") {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "credentials",
          reason: "RATE_LIMIT_UNAVAILABLE",
          statusCode: 503,
        },
      });
      return rateLimitUnavailableResponse();
    }

    if (ipRateLimit.status === "limited") {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "credentials",
          reason: "RATE_LIMITED",
          statusCode: 429,
          retryAfterSeconds: ipRateLimit.retryAfterSeconds,
        },
      });
      return rateLimitExceededResponse(ipRateLimit.retryAfterSeconds, "login");
    }

    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) {
      return contentTypeError;
    }

    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Validation failed",
          details: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 }
      );
    }

    const { phone, password } = parsed.data;
    const user = await prisma.user.findUnique({ where: { phone } });

    const candidateHash = user?.passwordHash ?? (await getDummyBcryptHash());
    const passwordMatches = await verifyPassword(password, candidateHash);
    const credentialsValid = Boolean(user && user.passwordHash && passwordMatches);

    if (!credentialsValid) {
      // Progressive per-phone throttling runs ONLY after invalid credentials
      // and executes identically for registered and unknown phone numbers.
      const phoneFailResult = await enforceRateLimit({
        rules: [
          {
            mode: "progressive",
            scope: "login:phone_fail",
            identifier: phone,
            windowMs: LOGIN_PHONE_FAIL_WINDOW_MS,
            hardCeilingCount: LOGIN_PHONE_HARD_CEILING,
            softThreshold: LOGIN_PHONE_SOFT_THRESHOLD,
            baseCooldownMs: LOGIN_PHONE_BASE_COOLDOWN_MS,
            maxCooldownMs: LOGIN_PHONE_MAX_COOLDOWN_MS,
            write: true,
          },
        ],
        onBackendError: "fail-closed",
      });

      if (phoneFailResult.status === "unavailable") {
        await tryWriteAuditLog({
          actorUserId: user?.id ?? null,
          affectedUserId: user?.id ?? null,
          action: "AUTH_LOGIN_DENIED",
          entityType: user ? "USER" : "AUTH",
          entityId: user?.id ?? null,
          outcome: "DENIED",
          requestId,
          ipAddress,
          userAgent,
          metadata: {
            provider: "credentials",
            reason: "RATE_LIMIT_UNAVAILABLE",
            statusCode: 503,
          },
        });
        return rateLimitUnavailableResponse();
      }

      if (phoneFailResult.status === "limited") {
        await tryWriteAuditLog({
          actorUserId: user?.id ?? null,
          affectedUserId: user?.id ?? null,
          action: "AUTH_LOGIN_DENIED",
          entityType: user ? "USER" : "AUTH",
          entityId: user?.id ?? null,
          outcome: "DENIED",
          requestId,
          ipAddress,
          userAgent,
          metadata: {
            provider: "credentials",
            reason: "PHONE_RATE_LIMITED",
            statusCode: 429,
            retryAfterSeconds: phoneFailResult.retryAfterSeconds,
          },
        });
        return rateLimitExceededResponse(
          phoneFailResult.retryAfterSeconds,
          "login"
        );
      }

      await tryWriteAuditLog({
        actorUserId: user?.id ?? null,
        affectedUserId: user?.id ?? null,
        action: "AUTH_LOGIN_DENIED",
        entityType: user ? "USER" : "AUTH",
        entityId: user?.id ?? null,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "credentials",
          reason: "INVALID_CREDENTIALS",
          statusCode: 401,
        },
      });
      return NextResponse.json(
        { error: "Invalid phone number or password" },
        { status: 401 }
      );
    }

    if (user && user.isSuspended) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "AUTH_LOGIN_DENIED",
        entityType: "USER",
        entityId: user.id,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "credentials",
          reason: "ACCOUNT_SUSPENDED",
          statusCode: 403,
        },
      });
      return NextResponse.json(
        { error: "Account is suspended due to policy or clawback review" },
        { status: 403 }
      );
    }

    const activeUser = user!;

    const created = await prisma.$transaction(
      async (tx) => {
        const sessionResult = await createUserSession(
          {
            userId: activeUser.id,
            ipAddress,
            userAgent,
          },
          tx
        );

        await writeAuditLog(
          {
            actorUserId: sessionResult.user.id,
            affectedUserId: sessionResult.user.id,
            action: "AUTH_LOGIN_SUCCESS",
            entityType: "USER_SESSION",
            entityId: sessionResult.session.id,
            outcome: "SUCCESS",
            requestId,
            ipAddress,
            userAgent,
            metadata: {
              provider: "credentials",
              sessionId: sessionResult.session.id,
            },
          },
          tx
        );

        return {
          user: sessionResult.user,
          token: sessionResult.token,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    await clearRateLimitKey("login:phone_fail", phone);
    await setSessionCookie(created.token);

    return NextResponse.json(
      { user: created.user },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Failed to authenticate" },
      { status: 500 }
    );
  }
}
