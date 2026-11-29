import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireAdminUser } from "@/lib/auth";
import { executeLedgerEntry } from "@/lib/ledger";
import { adminClawbackSchema } from "@/lib/validation";

class AdminClawbackError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AdminClawbackError";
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

    const claims = await prisma.taskClaim.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        worker: {
          select: {
            id: true,
            phone: true,
            email: true,
            availableTokens: true,
            isSuspended: true,
          },
        },
        campaign: {
          select: {
            id: true,
            actionType: true,
            targetUrl: true,
            rewardTokens: true,
          },
        },
      },
    });

    return NextResponse.json(
      {
        claims: claims.map((c) => ({
          id: c.id,
          campaignId: c.campaignId,
          workerId: c.workerId,
          socialHandle: c.socialHandle,
          proofUrl: c.proofUrl,
          status: c.status,
          clawbackReason: c.clawbackReason,
          clawedBackAt: c.clawedBackAt,
          createdAt: c.createdAt,
          workerPhone: c.worker.phone ?? c.worker.email,
          workerAvailableTokens: c.worker.availableTokens,
          workerSuspended: c.worker.isSuspended,
          campaignActionType: c.campaign.actionType,
          campaignTargetUrl: c.campaign.targetUrl,
          rewardTokens: c.campaign.rewardTokens,
        })),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Admin list claims error:", error);
    return NextResponse.json(
      { error: "Failed to load task claims" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdminUser();
    if (!auth.ok) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = adminClawbackSchema.safeParse(body);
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

    const { claimId, reason } = parsed.data;

    const result = await prisma.$transaction(
      async (tx) => {
        const lockedClaims = await tx.$queryRaw<
          Array<{
            id: string;
            campaignId: string;
            workerId: string;
            status: string;
          }>
        >`SELECT id, "campaignId", "workerId", status::text as status FROM "TaskClaim" WHERE id = ${claimId} FOR UPDATE`;

        const claim = lockedClaims[0];
        if (!claim) {
          throw new AdminClawbackError("Task claim not found", 404);
        }

        if (claim.status !== "APPROVED") {
          throw new AdminClawbackError(
            "Task claim has already been clawed back",
            409
          );
        }

        const campaign = await tx.campaign.findUnique({
          where: { id: claim.campaignId },
          select: { rewardTokens: true },
        });
        if (!campaign) {
          throw new AdminClawbackError("Associated campaign not found", 404);
        }

        const updatedClaim = await tx.taskClaim.update({
          where: { id: claimId },
          data: {
            status: "CLAWED_BACK",
            clawbackReason: reason,
            clawedBackAt: new Date(),
          },
        });

        const ledger = await executeLedgerEntry(tx, {
          userId: claim.workerId,
          type: "TASK_CLAWBACK",
          amountTokens: -campaign.rewardTokens,
          idempotencyKey: `clawback_${claimId}`,
          referenceType: "TASK_CLAIM",
          referenceId: claimId,
          metadata: {
            adminId: auth.user.id,
            campaignId: claim.campaignId,
            reason,
          },
          allowNegativeBalance: true,
        });

        await tx.user.update({
          where: { id: claim.workerId },
          data: { isSuspended: true },
        });

        return {
          claim: updatedClaim,
          workerAvailableTokens: ledger.availableTokens,
          isSuspended: true,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AdminClawbackError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Admin clawback error:", error);
    return NextResponse.json(
      { error: "Failed to claw back task claim" },
      { status: 500 }
    );
  }
}
