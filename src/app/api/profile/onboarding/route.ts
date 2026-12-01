import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import {
  createUserSession,
  getSession,
  revokeOwnedSession,
  setSessionCookie,
} from "@/lib/auth";
import {
  extractRequestIdFromHeaders,
  tryWriteAuditLog,
  writeAuditLog,
} from "@/lib/audit";
import { executeLedgerEntry } from "@/lib/ledger";
import { verifyAndConsumeEmailOtp } from "@/lib/otp";
import {
  enforceRateLimit,
  extractRateLimitIpBucket,
  extractTrustedAuditIp,
  rateLimitExceededResponse,
  rateLimitUnavailableResponse,
} from "@/lib/rate-limit";
import { requireJsonContentType } from "@/lib/request-content-type";
import { profileOnboardingSchema } from "@/lib/validation";

const ONBOARDING_USER_LIMIT = 10;
const ONBOARDING_IP_LIMIT = 60;
const ONBOARDING_WINDOW_MS = 15 * 60 * 1000;

class OnboardingError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "OnboardingError";
    this.statusCode = statusCode;
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      );
    }

    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) {
      return contentTypeError;
    }

    const body = await request.json().catch(() => null);
    const parsed = profileOnboardingSchema.safeParse(body);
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

    const {
      displayName,
      avatarUrl,
      phone,
      bkashNumber,
      socialHandles,
      termsVersion,
      otpCode,
    } = parsed.data;

    const ipAddress = extractTrustedAuditIp(request);
    const ipBucket = extractRateLimitIpBucket(request);
    const userAgent = request.headers.get("user-agent") ?? undefined;
    const requestId = extractRequestIdFromHeaders(request.headers);

    if (!ipBucket || !ipAddress) {
      return rateLimitUnavailableResponse();
    }

    const rateLimit = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "onboarding:user",
          identifier: session.userId,
          limit: ONBOARDING_USER_LIMIT,
          windowMs: ONBOARDING_WINDOW_MS,
        },
        {
          mode: "sliding",
          scope: "onboarding:ip",
          identifier: ipBucket,
          limit: ONBOARDING_IP_LIMIT,
          windowMs: ONBOARDING_WINDOW_MS,
        },
      ],
      onBackendError: "fail-closed",
    });

    if (rateLimit.status === "unavailable") {
      return rateLimitUnavailableResponse();
    }
    if (rateLimit.status === "limited") {
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "profile onboarding"
      );
    }

    const phoneConflict = await prisma.user.findFirst({
      where: {
        phone,
        id: { not: session.userId },
      },
      select: { id: true },
    });

    if (phoneConflict) {
      return NextResponse.json(
        {
          error:
            "This phone number is already registered to another account",
        },
        { status: 409 }
      );
    }

    const cleanedHandles = Object.fromEntries(
      Object.entries(socialHandles).filter(([, value]) => Boolean(value))
    ) as Prisma.InputJsonValue;

    const env = getEnv();

    const result = await prisma.$transaction(
      async (tx) => {
        const lockedSessions = await tx.$queryRaw<
          Array<{ id: string; revokedAt: Date | null; expiresAt: Date }>
        >`SELECT id, "revokedAt", "expiresAt" FROM "UserSession" WHERE id = ${session.sessionId} AND "userId" = ${session.userId} FOR UPDATE`;

        const lockedSession = lockedSessions[0];
        if (
          !lockedSession ||
          lockedSession.revokedAt !== null ||
          new Date(lockedSession.expiresAt).getTime() <= Date.now()
        ) {
          throw new OnboardingError("Session is no longer active", 401);
        }

        const existing = await tx.user.findUnique({
          where: { id: session.userId },
        });

        if (!existing) {
          throw new OnboardingError("Account not found", 401);
        }
        if (existing.isSuspended) {
          throw new OnboardingError("Account is suspended", 403);
        }

        const consumedRegisterOtp = await tx.emailOtpChallenge.findFirst({
          where: {
            userId: existing.id,
            purpose: "REGISTER",
            consumedAt: { not: null },
          },
          select: { id: true },
        });
        const hasVerifiedRegisterOtp =
          existing.hasAcceptedLatestTerms && consumedRegisterOtp !== null;

        if (existing.profileCompleted && hasVerifiedRegisterOtp) {
          throw new OnboardingError(
            "Profile onboarding is already completed",
            409
          );
        }

        const txPhoneConflict = await tx.user.findFirst({
          where: {
            phone,
            id: { not: existing.id },
          },
          select: { id: true },
        });
        if (txPhoneConflict) {
          throw new OnboardingError(
            "This phone number is already registered to another account",
            409
          );
        }

        if (!hasVerifiedRegisterOtp) {
          if (!otpCode) {
            return {
              otpError: {
                ok: false as const,
                status: 400 as const,
                error:
                  "Please enter the 6-digit Gmail OTP code before activating your account.",
              },
              denialReason: "OTP_REQUIRED" as const,
            };
          }

          const otpCheck = await verifyAndConsumeEmailOtp(
            { userId: existing.id, purpose: "REGISTER", code: otpCode },
            tx
          );
          if (!otpCheck.ok) {
            return {
              otpError: otpCheck,
              denialReason: "OTP_VERIFICATION_FAILED" as const,
            };
          }
        }

        const lockedUsers = await tx.$queryRaw<
          Array<{ id: string; profileCompleted: boolean }>
        >`SELECT id, "profileCompleted" FROM "User" WHERE id = ${existing.id} FOR UPDATE`;
        const lockedUser = lockedUsers[0];
        if (!lockedUser) {
          throw new OnboardingError("Account not found", 401);
        }
        if (lockedUser.profileCompleted && hasVerifiedRegisterOtp) {
          throw new OnboardingError(
            "Profile onboarding is already completed",
            409
          );
        }

        const updatedUser = await tx.user.update({
          where: { id: existing.id },
          data: {
            displayName,
            avatarUrl: avatarUrl ?? existing.avatarUrl,
            phone,
            bkashNumber,
            socialHandles: cleanedHandles,
            profileCompleted: true,
            hasAcceptedLatestTerms: true,
          },
        });

        const consent = await tx.consentRecord.create({
          data: {
            userId: existing.id,
            termsVersion,
            ipAddress,
            userAgent,
          },
        });

        let availableTokens = updatedUser.availableTokens;
        if (env.SIGNUP_BONUS_TOKENS > 0) {
          const ledger = await executeLedgerEntry(tx, {
            userId: existing.id,
            type: "SIGNUP_BONUS",
            amountTokens: env.SIGNUP_BONUS_TOKENS,
            idempotencyKey: `signup-bonus:${existing.id}`,
            referenceType: "USER",
            referenceId: existing.id,
            metadata: { termsVersion, ipAddress, source: "onboarding" },
          });
          availableTokens = ledger.availableTokens;
        }

        const revoked = await revokeOwnedSession(
          {
            sessionId: session.sessionId,
            userId: existing.id,
            reason: "SESSION_ROTATED_ONBOARDING",
          },
          tx
        );
        if (!revoked.revoked) {
          throw new OnboardingError("Session is no longer active", 401);
        }

        const nextSession = await createUserSession(
          {
            userId: existing.id,
            ipAddress,
            userAgent,
          },
          tx
        );

        await writeAuditLog(
          {
            actorUserId: existing.id,
            affectedUserId: existing.id,
            action: "PROFILE_ONBOARDED",
            entityType: "USER_SESSION",
            entityId: nextSession.session.id,
            outcome: "SUCCESS",
            requestId,
            ipAddress,
            userAgent,
            metadata: {
              termsVersion,
              sessionId: nextSession.session.id,
              revokeReason: "SESSION_ROTATED_ONBOARDING",
            },
          },
          tx
        );

        return {
          token: nextSession.token,
          responseBody: {
            user: {
              id: updatedUser.id,
              email: updatedUser.email,
              name: updatedUser.name,
              displayName: updatedUser.displayName,
              avatarUrl: updatedUser.avatarUrl,
              phone: updatedUser.phone,
              bkashNumber: updatedUser.bkashNumber,
              socialHandles: updatedUser.socialHandles,
              role: updatedUser.role,
              availableTokens,
              profileCompleted: updatedUser.profileCompleted,
              hasAcceptedLatestTerms: updatedUser.hasAcceptedLatestTerms,
              isSuspended: updatedUser.isSuspended,
              createdAt: updatedUser.createdAt,
            },
            consent: {
              id: consent.id,
              termsVersion: consent.termsVersion,
              acceptedAt: consent.acceptedAt,
            },
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    if ("otpError" in result && result.otpError) {
      const auditResult = await tryWriteAuditLog({
        actorUserId: session.userId,
        affectedUserId: session.userId,
        action: "PROFILE_ONBOARDING_OTP_DENIED",
        entityType: "USER",
        entityId: session.userId,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose: "REGISTER",
          reason: result.denialReason,
          statusCode: result.otpError.status,
        },
      });

      if (!auditResult.ok) {
        console.error("CRITICAL_AUDIT_WRITE_FAILED", {
          requestId,
          action: "PROFILE_ONBOARDING_OTP_DENIED",
          entityType: "USER",
          entityId: session.userId,
          errorCode: auditResult.errorCode,
        });
        return NextResponse.json(
          {
            error: result.otpError.error,
            auditRecorded: false,
            auditStatus: "FAILED",
          },
          {
            status: result.otpError.status,
            headers: {
              "Cache-Control": "no-store",
              "X-Audit-Status": "FAILED",
              "X-Audit-Recorded": "false",
            },
          }
        );
      }

      return NextResponse.json(
        { error: result.otpError.error },
        {
          status: result.otpError.status,
          headers: {
            "Cache-Control": "no-store",
          },
        }
      );
    }

    await setSessionCookie(result.token);

    return NextResponse.json(result.responseBody, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof OnboardingError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        {
          error:
            "This phone number is already registered to another account",
        },
        { status: 409 }
      );
    }
    console.error("Profile onboarding error:", error);
    return NextResponse.json(
      { error: "Failed to save profile onboarding" },
      { status: 500 }
    );
  }
}
