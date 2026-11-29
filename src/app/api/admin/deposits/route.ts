import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireAdminUser } from "@/lib/auth";
import { executeLedgerEntry } from "@/lib/ledger";
import { adminDepositActionSchema } from "@/lib/validation";

class AdminDepositError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AdminDepositError";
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

    const [deposits, feeAggregate] = await Promise.all([
      prisma.depositRequest.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          user: {
            select: { phone: true, email: true },
          },
        },
      }),
      prisma.ledgerEntry.aggregate({
        where: { type: "PLATFORM_FEE" },
        _sum: { amountTokens: true },
      }),
    ]);

    return NextResponse.json(
      {
        deposits: deposits.map((d) => ({
          id: d.id,
          userId: d.userId,
          userPhone: d.user.phone ?? d.user.email,
          senderBkash: d.senderBkash,
          bkashTrxId: d.bkashTrxId,
          bdtAmount: d.bdtAmount,
          tokensRequested: d.tokensRequested,
          status: d.status,
          adminNote: d.adminNote,
          createdAt: d.createdAt,
          processedAt: d.processedAt,
        })),
        platformFeeTotalTokens: feeAggregate._sum.amountTokens ?? 0,
        adminAvailableTokens: auth.user.availableTokens,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Admin list deposits error:", error);
    return NextResponse.json(
      { error: "Failed to load deposit requests" },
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
    const parsed = adminDepositActionSchema.safeParse(body);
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

    const { depositId, action, adminNote } = parsed.data;

    const result = await prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            userId: string;
            tokensRequested: number;
            status: string;
          }>
        >`SELECT id, "userId", "tokensRequested", status::text as status FROM "DepositRequest" WHERE id = ${depositId} FOR UPDATE`;

        const deposit = lockedRows[0];
        if (!deposit) {
          throw new AdminDepositError("Deposit request not found", 404);
        }

        if (deposit.status !== "PENDING") {
          throw new AdminDepositError(
            "Deposit request has already been processed",
            409
          );
        }

        const nextStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";
        const updatedDeposit = await tx.depositRequest.update({
          where: { id: depositId },
          data: {
            status: nextStatus,
            adminNote: adminNote?.trim() || null,
            processedAt: new Date(),
          },
        });

        let creditedBalance: number | null = null;
        if (action === "APPROVE") {
          const ledger = await executeLedgerEntry(tx, {
            userId: deposit.userId,
            type: "DEPOSIT_APPROVED",
            amountTokens: deposit.tokensRequested,
            idempotencyKey: `deposit_approve_${depositId}`,
            referenceType: "DEPOSIT",
            referenceId: depositId,
            metadata: {
              adminId: auth.user.id,
              adminNote: adminNote?.trim() || null,
            },
          });
          creditedBalance = ledger.availableTokens;
        }

        return {
          deposit: updatedDeposit,
          creditedBalance,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AdminDepositError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Admin process deposit error:", error);
    return NextResponse.json(
      { error: "Failed to process deposit request" },
      { status: 500 }
    );
  }
}
