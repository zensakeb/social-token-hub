import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import {
  InsufficientBalanceError,
  executeLedgerEntry,
} from "@/lib/ledger";
import { verifyAndConsumeEmailOtp } from "@/lib/otp";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createWithdrawalSchema } from "@/lib/validation";

const WITHDRAWAL_LIMIT = 3;
const WITHDRAWAL_WINDOW_MS = 60 * 60 * 1000;

export async function GET() {
  await connection();
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      );
    }

    const env = getEnv();
    const withdrawals = await prisma.withdrawalRequest.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    return NextResponse.json(
      {
        withdrawals: withdrawals.map((w) => ({
          ...w,
          bdtAmount: w.bdtAmount.toString(),
        })),
        availableTokens: user.availableTokens,
        tokenToBdtRate: env.TOKEN_TO_BDT_RATE,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("List withdrawals error:", error);
    return NextResponse.json(
      { error: "Failed to load withdrawals" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      );
    }

    if (user.isSuspended) {
      return NextResponse.json(
        { error: "Account is suspended and cannot request withdrawals" },
        { status: 403 }
      );
    }

    if (!user.profileCompleted || !user.hasAcceptedLatestTerms) {
      return NextResponse.json(
        {
          error:
            "You must complete your profile and accept the latest Terms & Risk Disclosure before requesting withdrawals",
        },
        { status: 403 }
      );
    }

    const rateLimit = checkRateLimit({
      key: `withdrawals:user:${user.id}`,
      limit: WITHDRAWAL_LIMIT,
      windowMs: WITHDRAWAL_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "withdrawal requests"
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = createWithdrawalSchema.safeParse(body);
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

    const { bkashPhone, tokensAmount, otpCode } = parsed.data;
    const env = getEnv();

    if (tokensAmount < env.MIN_WITHDRAWAL_TOKENS) {
      return NextResponse.json(
        {
          error: `Minimum withdrawal is ${env.MIN_WITHDRAWAL_TOKENS} tokens`,
        },
        { status: 400 }
      );
    }

    const rawKey =
      parsed.data.idempotencyKey ??
      request.headers.get("idempotency-key")?.trim() ??
      crypto.randomUUID();
    const scopedIdempotencyKey = `withdrawal-hold:${user.id}:${rawKey}`;

    const bdtAmount = (tokensAmount * env.TOKEN_TO_BDT_RATE).toFixed(2);

    const txResult = await prisma.$transaction(
      async (tx) => {
        const existingLedger = await tx.ledgerEntry.findUnique({
          where: { idempotencyKey: scopedIdempotencyKey },
        });

        if (existingLedger?.referenceId) {
          const existingWithdrawal = await tx.withdrawalRequest.findUnique({
            where: { id: existingLedger.referenceId },
          });
          if (existingWithdrawal) {
            return {
              withdrawal: {
                ...existingWithdrawal,
                bdtAmount: existingWithdrawal.bdtAmount.toString(),
              },
              availableTokens: existingLedger.balanceAfter,
              deduplicated: true,
            };
          }
        }

        const otpCheck = await verifyAndConsumeEmailOtp(
          { userId: user.id, purpose: "WITHDRAWAL", code: otpCode },
          tx
        );
        if (!otpCheck.ok) {
          return { otpError: otpCheck };
        }

        const withdrawalId = crypto.randomUUID();
        const ledger = await executeLedgerEntry(tx, {
          userId: user.id,
          type: "WITHDRAWAL_HOLD",
          amountTokens: -tokensAmount,
          idempotencyKey: scopedIdempotencyKey,
          referenceType: "WITHDRAWAL",
          referenceId: withdrawalId,
          metadata: { bkashPhone, tokensAmount, bdtAmount },
        });

        const withdrawal = await tx.withdrawalRequest.create({
          data: {
            id: withdrawalId,
            userId: user.id,
            bkashPhone,
            tokensAmount,
            bdtAmount,
            status: "PENDING",
          },
        });

        return {
          withdrawal: {
            ...withdrawal,
            bdtAmount: withdrawal.bdtAmount.toString(),
          },
          availableTokens: ledger.availableTokens,
          deduplicated: false,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    if ("otpError" in txResult && txResult.otpError) {
      return NextResponse.json(
        { error: txResult.otpError.error },
        { status: txResult.otpError.status }
      );
    }

    return NextResponse.json(txResult, {
      status: txResult.deduplicated ? 200 : 201,
    });
  } catch (error) {
    if (error instanceof InsufficientBalanceError) {
      return NextResponse.json(
        {
          error: error.message,
          availableTokens: error.available,
          requiredTokens: error.required,
        },
        { status: 400 }
      );
    }
    console.error("Create withdrawal error:", error);
    return NextResponse.json(
      { error: "Failed to create withdrawal request" },
      { status: 500 }
    );
  }
}
