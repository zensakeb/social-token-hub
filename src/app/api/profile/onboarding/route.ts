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
import { extractClientIp } from "@/lib/rate-limit";
import { profileOnboardingSchema } from "@/lib/validation";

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
    } = parsed.data;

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
    const ipAddress = extractClientIp(request);
    const userAgent = request.headers.get("user-agent") ?? undefined;

    const result = await prisma.$transaction(
      async (tx) => {
        const existing = await tx.user.findUnique({
          where: { id: session.userId },
        });

        if (!existing) {
          throw new OnboardingError("Account not found", 401);
        }
        if (existing.isSuspended) {
          throw new OnboardingError("Account is suspended", 403);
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

    const refreshedToken = await signSessionToken({
      userId: result.user.id,
      role: result.user.role,
      email: result.user.email,
      hasAcceptedLatestTerms: true,
      profileCompleted: true,
    });
    await setSessionCookie(refreshedToken);

    return NextResponse.json(result, { status: 200 });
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
