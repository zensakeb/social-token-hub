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
import { extractRequestIdFromHeaders, writeAuditLog } from "@/lib/audit";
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
import { registrationConsentSchema } from "@/lib/validation";

const ACCEPT_TERMS_USER_LIMIT = 10;
const ACCEPT_TERMS_IP_LIMIT = 60;
const ACCEPT_TERMS_WINDOW_MS = 15 * 60 * 1000;

class AcceptTermsError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AcceptTermsError";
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
    const parsed = registrationConsentSchema.safeParse(body);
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

    const env = getEnv();
    const { termsVersion, otpCode } = parsed.data;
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
          scope: "accept_terms:user",
          identifier: session.userId,
          limit: ACCEPT_TERMS_USER_LIMIT,
          windowMs: ACCEPT_TERMS_WINDOW_MS,
        },
        {
          mode: "sliding",
          scope: "accept_terms:ip",
          identifier: ipBucket,
          limit: ACCEPT_TERMS_IP_LIMIT,
          windowMs: ACCEPT_TERMS_WINDOW_MS,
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
        "terms verification"
      );
    }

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
          throw new AcceptTermsError("Session is no longer active", 401);
        }

        const existing = await tx.user.findUnique({
          where: { id: session.userId },
        });

        if (!existing) {
          throw new AcceptTermsError("Account not found", 401);
        }
        if (existing.isSuspended) {
          throw new AcceptTermsError("Account is suspended", 403);
        }

        const otpCheck = await verifyAndConsumeEmailOtp(
          { userId: existing.id, purpose: "REGISTER", code: otpCode },
          tx
        );
        if (!otpCheck.ok) {
          await writeAuditLog(
            {
              actorUserId: existing.id,
              affectedUserId: existing.id,
              action: "AUTH_TERMS_OTP_DENIED",
              entityType: "USER",
              entityId: existing.id,
              outcome: "DENIED",
              requestId,
              ipAddress,
              userAgent,
              metadata: {
                purpose: "REGISTER",
                reason: "OTP_VERIFICATION_FAILED",
                statusCode: otpCheck.status,
              },
            },
            tx
          );
          return { otpError: otpCheck };
        }

        const consent = await tx.consentRecord.create({
          data: {
            userId: existing.id,
            termsVersion,
            ipAddress,
            userAgent,
          },
        });

        const updatedUser = await tx.user.update({
          where: { id: existing.id },
          data: { hasAcceptedLatestTerms: true },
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
            metadata: { termsVersion, ipAddress },
          });
          availableTokens = ledger.availableTokens;
        }

        const revoked = await revokeOwnedSession(
          {
            sessionId: session.sessionId,
            userId: existing.id,
            reason: "SESSION_ROTATED_TERMS",
          },
          tx
        );
        if (!revoked.revoked) {
          throw new AcceptTermsError("Session is no longer active", 401);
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
            action: "AUTH_TERMS_ACCEPTED",
            entityType: "USER_SESSION",
            entityId: nextSession.session.id,
            outcome: "SUCCESS",
            requestId,
            ipAddress,
            userAgent,
            metadata: {
              termsVersion,
              sessionId: nextSession.session.id,
              revokeReason: "SESSION_ROTATED_TERMS",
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
      return NextResponse.json(
        { error: result.otpError.error },
        { status: result.otpError.status }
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
    if (error instanceof AcceptTermsError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Accept terms error:", error);
    return NextResponse.json(
      { error: "Failed to record consent" },
      { status: 500 }
    );
  }
}
