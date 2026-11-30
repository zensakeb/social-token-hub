import { createHash } from "node:crypto";
import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import {
  MIN_WITHDRAWAL_TOKENS,
  WITHDRAWAL_FLAT_FEE_TOKENS,
  calculateWithdrawalBreakdown,
} from "@/lib/economics";
import { getEnv } from "@/lib/env";
import {
  InsufficientBalanceError,
  LedgerAccountNotFoundError,
  executeLedgerEntry,
} from "@/lib/ledger";
import { verifyAndConsumeEmailOtp } from "@/lib/otp";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createWithdrawalSchema } from "@/lib/validation";

const WITHDRAWAL_LIMIT = 3;
const WITHDRAWAL_WINDOW_MS = 60 * 60 * 1000;

function deriveRequestId(userId: string, clientKey?: string): string {
  if (!clientKey) {
    return crypto.randomUUID();
  }
  const hex = createHash("sha256")
    .update(`${userId}:${clientKey}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export async function GET() {
  await connection();
  try {
    const user = await getCurrentUser({ refresh: true });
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
        withdrawals: withdrawals.map((w) => {
          const gross = w.tokensRequested > 0 ? w.tokensRequested : w.tokensAmount;
          const fee = w.tokensRequested > 0 ? w.feeTokens : 0;
          const net = w.tokensRequested > 0 ? w.netTokens : w.tokensAmount;
          return {
            ...w,
            tokensRequested: gross,
            feeTokens: fee,
            netTokens: net,
            bdtAmount: w.bdtAmount.toString(),
          };
        }),
        availableTokens: user.availableTokens,
        tokenToBdtRate: env.TOKEN_TO_BDT_RATE,
        minWithdrawalTokens: MIN_WITHDRAWAL_TOKENS,
        withdrawalFeeTokens: WITHDRAWAL_FLAT_FEE_TOKENS,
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
    const user = await getCurrentUser({ refresh: true });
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
          error: parsed.error.issues[0]?.message || "Validation failed",
          details: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 }
      );
    }

    const { bkashPhone, tokensRequested, otpCode } = parsed.data;
    const env = getEnv();

    if (tokensRequested < MIN_WITHDRAWAL_TOKENS) {
      return NextResponse.json(
        {
          error: "Minimum withdrawal is 2,000 tokens.",
        },
        { status: 400 }
      );
    }

    const clientIdempotencyKey =
      parsed.data.idempotencyKey ??
      request.headers.get("idempotency-key")?.trim();
    const requestId = deriveRequestId(user.id, clientIdempotencyKey);
    const lockIdempotencyKey = `wd_lock_${requestId}`;
    const feeIdempotencyKey = `wd_fee_${requestId}`;

    const { feeTokens, netTokens, bdtAmount } = calculateWithdrawalBreakdown(
      tokensRequested,
      env.TOKEN_TO_BDT_RATE
    );

    const txResult = await prisma.$transaction(
      async (tx) => {
        const existingLock = await tx.ledgerEntry.findUnique({
          where: { idempotencyKey: lockIdempotencyKey },
        });

        if (existingLock?.referenceId) {
          const existingWithdrawal = await tx.withdrawalRequest.findUnique({
            where: { id: existingLock.referenceId },
          });
          if (existingWithdrawal) {
            const existingFee = await tx.ledgerEntry.findUnique({
              where: { idempotencyKey: feeIdempotencyKey },
            });
            return {
              withdrawal: {
                ...existingWithdrawal,
                bdtAmount: existingWithdrawal.bdtAmount.toString(),
              },
              availableTokens:
                existingFee?.balanceAfter ?? existingLock.balanceAfter,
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

        const lockedUsers = await tx.$queryRaw<
          Array<{ id: string; availableTokens: number }>
        >`SELECT id, "availableTokens" FROM "User" WHERE id = ${user.id} FOR UPDATE`;
        const lockedUser = lockedUsers[0];
        if (!lockedUser) {
          throw new LedgerAccountNotFoundError(user.id);
        }
        if (lockedUser.availableTokens < tokensRequested) {
          throw new InsufficientBalanceError(
            lockedUser.availableTokens,
            tokensRequested
          );
        }

        await executeLedgerEntry(tx, {
          userId: user.id,
          type: "WITHDRAWAL_LOCK",
          amountTokens: -netTokens,
          idempotencyKey: lockIdempotencyKey,
          referenceType: "WITHDRAWAL",
          referenceId: requestId,
          metadata: {
            bkashPhone,
            tokensRequested,
            feeTokens,
            netTokens,
            bdtAmount,
          },
        });

        const feeLedger = await executeLedgerEntry(tx, {
          userId: user.id,
          type: "WITHDRAWAL_FEE",
          amountTokens: -feeTokens,
          idempotencyKey: feeIdempotencyKey,
          referenceType: "WITHDRAWAL",
          referenceId: requestId,
          metadata: {
            bkashPhone,
            tokensRequested,
            feeTokens,
            netTokens,
            bdtAmount,
          },
        });

        const withdrawal = await tx.withdrawalRequest.create({
          data: {
            id: requestId,
            userId: user.id,
            bkashPhone,
            tokensAmount: tokensRequested,
            tokensRequested,
            feeTokens,
            netTokens,
            bdtAmount,
            status: "PENDING",
          },
        });

        return {
          withdrawal: {
            ...withdrawal,
            bdtAmount: withdrawal.bdtAmount.toString(),
          },
          availableTokens: feeLedger.availableTokens,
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
