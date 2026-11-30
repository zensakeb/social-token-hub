import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { executeLedgerEntry } from "@/lib/ledger";
import {
  checkRateLimit,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";
import { completeTaskSchema } from "@/lib/validation";

const TASK_COMPLETE_LIMIT = 20;
const TASK_COMPLETE_WINDOW_MS = 10 * 60 * 1000;

class TaskClaimRuleError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "TaskClaimRuleError";
    this.statusCode = statusCode;
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getSession({ refresh: true });
    if (!session) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      );
    }

    const rateLimit = checkRateLimit({
      key: `tasks_complete:user:${session.userId}`,
      limit: TASK_COMPLETE_LIMIT,
      windowMs: TASK_COMPLETE_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "task submissions"
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = completeTaskSchema.safeParse(body);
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

    const { campaignId, socialHandle, proofUrl } = parsed.data;

    const result = await prisma.$transaction(
      async (tx) => {
        const worker = await tx.user.findUnique({
          where: { id: session.userId },
          select: {
            isSuspended: true,
            hasAcceptedLatestTerms: true,
            profileCompleted: true,
          },
        });
        if (!worker) {
          throw new TaskClaimRuleError("Account not found", 401);
        }
        if (worker.isSuspended) {
          throw new TaskClaimRuleError(
            "Account is suspended and cannot submit task claims",
            403
          );
        }
        if (!worker.profileCompleted || !worker.hasAcceptedLatestTerms) {
          throw new TaskClaimRuleError(
            "You must complete your profile and accept the latest Terms & Risk Disclosure before completing tasks",
            403
          );
        }

        const lockedCampaigns = await tx.$queryRaw<
          Array<{
            id: string;
            buyerId: string;
            rewardTokens: number;
            feeTokens: number;
            platformFeeTokens: number;
            totalTasks: number;
            completedTasks: number;
            escrowTokens: number;
            lockedTokens: number;
            status: string;
          }>
        >`SELECT id, "buyerId", "rewardTokens", "feeTokens", "platformFeeTokens", "totalTasks", "completedTasks", "escrowTokens", "lockedTokens", status::text as status FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;

        const campaign = lockedCampaigns[0];
        if (!campaign) {
          throw new TaskClaimRuleError("Campaign not found", 404);
        }

        if (campaign.status !== "ACTIVE") {
          throw new TaskClaimRuleError("Campaign is no longer active", 400);
        }

        if (campaign.buyerId === session.userId) {
          throw new TaskClaimRuleError(
            "You cannot claim rewards on your own campaign",
            403
          );
        }

        if (campaign.completedTasks >= campaign.totalTasks) {
          throw new TaskClaimRuleError(
            "Campaign has reached its task limit",
            400
          );
        }

        const usesEscrowPool = campaign.escrowTokens > 0;
        const totalPerTaskCost = usesEscrowPool
          ? campaign.rewardTokens
          : campaign.rewardTokens + campaign.feeTokens;

        if (usesEscrowPool) {
          if (campaign.escrowTokens < campaign.rewardTokens) {
            throw new TaskClaimRuleError(
              "Campaign has insufficient escrow tokens remaining",
              400
            );
          }
        } else if (campaign.lockedTokens < totalPerTaskCost) {
          throw new TaskClaimRuleError(
            "Campaign has insufficient locked tokens remaining",
            400
          );
        }

        const claim = await tx.taskClaim.create({
          data: {
            campaignId,
            workerId: session.userId,
            socialHandle,
            proofUrl,
            status: "APPROVED",
          },
        });

        const nextCompletedTasks = campaign.completedTasks + 1;
        const nextStatus =
          nextCompletedTasks >= campaign.totalTasks ? "COMPLETED" : "ACTIVE";

        const updatedCampaign = await tx.campaign.update({
          where: { id: campaignId },
          data: {
            completedTasks: nextCompletedTasks,
            escrowTokens: usesEscrowPool
              ? campaign.escrowTokens - campaign.rewardTokens
              : campaign.escrowTokens,
            lockedTokens: Math.max(0, campaign.lockedTokens - totalPerTaskCost),
            status: nextStatus,
          },
        });

        const workerLedger = await executeLedgerEntry(tx, {
          userId: session.userId,
          type: "TASK_REWARD",
          amountTokens: campaign.rewardTokens,
          idempotencyKey: `task_reward_${claim.id}`,
          referenceType: "TASK_CLAIM",
          referenceId: claim.id,
          metadata: { campaignId, socialHandle, proofUrl },
        });

        if (!usesEscrowPool && campaign.feeTokens > 0) {
          const adminUser = await tx.user.findFirst({
            where: { role: "ADMIN" },
            orderBy: { createdAt: "asc" },
            select: { id: true },
          });

          if (adminUser) {
            await executeLedgerEntry(tx, {
              userId: adminUser.id,
              type: "PLATFORM_FEE",
              amountTokens: campaign.feeTokens,
              idempotencyKey: `platform_fee_${claim.id}`,
              referenceType: "TASK_CLAIM",
              referenceId: claim.id,
              metadata: { campaignId, workerId: session.userId },
            });
          }
        }

        return {
          claim,
          campaign: {
            id: updatedCampaign.id,
            completedTasks: updatedCampaign.completedTasks,
            totalTasks: updatedCampaign.totalTasks,
            lockedTokens: updatedCampaign.lockedTokens,
            status: updatedCampaign.status,
          },
          availableTokens: workerLedger.availableTokens,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof TaskClaimRuleError) {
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
        { error: "You have already completed this campaign" },
        { status: 409 }
      );
    }

    console.error("Complete task error:", error);
    return NextResponse.json(
      { error: "Failed to complete task" },
      { status: 500 }
    );
  }
}
