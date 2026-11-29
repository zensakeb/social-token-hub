import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import {
  getSession,
  setSessionCookie,
  signSessionToken,
} from "@/lib/auth";
import { executeLedgerEntry } from "@/lib/ledger";
import { verifyAndConsumeEmailOtp } from "@/lib/otp";
import { extractClientIp } from "@/lib/rate-limit";
import { registrationConsentSchema } from "@/lib/validation";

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
    const ipAddress = extractClientIp(request);
    const userAgent = request.headers.get("user-agent") ?? undefined;

    const result = await prisma.$transaction(
      async (tx) => {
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

        return {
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

    const refreshedToken = await signSessionToken({
      userId: result.user.id,
      role: result.user.role,
      email: result.user.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: result.user.profileCompleted,
    });
    await setSessionCookie(refreshedToken);

    return NextResponse.json(result, { status: 200 });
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
