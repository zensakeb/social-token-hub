import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireAdminUser } from "@/lib/auth";
import { executeLedgerEntry } from "@/lib/ledger";
import { adminWithdrawalActionSchema } from "@/lib/validation";

class AdminWithdrawalError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AdminWithdrawalError";
    this.statusCode = statusCode;
  }
}

export async function GET() {
  await connection();
  try {
    const auth = await requireAdminUser();
    if (!auth.ok) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const withdrawals = await prisma.withdrawalRequest.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        user: {
          select: { phone: true, email: true },
        },
      },
    });

    return NextResponse.json(
      {
        withdrawals: withdrawals.map((w) => ({
          id: w.id,
          userId: w.userId,
          userPhone: w.user.phone ?? w.user.email,
          bkashPhone: w.bkashPhone,
          tokensAmount: w.tokensAmount,
          bdtAmount: w.bdtAmount.toString(),
          status: w.status,
          bkashTrxId: w.bkashTrxId,
          createdAt: w.createdAt,
          updatedAt: w.updatedAt,
        })),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Admin list withdrawals error:", error);
    return NextResponse.json(
      { error: "Failed to load withdrawal requests" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAdminUser();
    if (!auth.ok) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = adminWithdrawalActionSchema.safeParse(body);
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

    const { withdrawalId, action, bkashTrxId } = parsed.data;

    const result = await prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            userId: string;
            tokensAmount: number;
            status: string;
          }>
        >`SELECT id, "userId", "tokensAmount", status::text as status FROM "WithdrawalRequest" WHERE id = ${withdrawalId} FOR UPDATE`;

        const withdrawal = lockedRows[0];
        if (!withdrawal) {
          throw new AdminWithdrawalError("Withdrawal request not found", 404);
        }

        if (withdrawal.status !== "PENDING") {
          throw new AdminWithdrawalError(
            "Withdrawal request has already been processed",
            409
          );
        }

        if (action === "MARK_PAID") {
          const updated = await tx.withdrawalRequest.update({
            where: { id: withdrawalId },
            data: {
              status: "COMPLETED",
              bkashTrxId,
            },
          });

          return {
            withdrawal: {
              ...updated,
              bdtAmount: updated.bdtAmount.toString(),
            },
            refundedBalance: null,
          };
        }

        const updated = await tx.withdrawalRequest.update({
          where: { id: withdrawalId },
          data: {
            status: "REJECTED",
          },
        });

        const ledger = await executeLedgerEntry(tx, {
          userId: withdrawal.userId,
          type: "WITHDRAWAL_REFUND",
          amountTokens: withdrawal.tokensAmount,
          idempotencyKey: `withdraw_refund_${withdrawalId}`,
          referenceType: "WITHDRAWAL",
          referenceId: withdrawalId,
          metadata: { adminId: auth.user.id },
        });

        return {
          withdrawal: {
            ...updated,
            bdtAmount: updated.bdtAmount.toString(),
          },
          refundedBalance: ledger.availableTokens,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AdminWithdrawalError) {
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
        { error: "This bKash TrxID is already linked to another withdrawal" },
        { status: 409 }
      );
    }

    console.error("Admin process withdrawal error:", error);
    return NextResponse.json(
      { error: "Failed to process withdrawal request" },
      { status: 500 }
    );
  }
}
