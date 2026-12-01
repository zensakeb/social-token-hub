import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import {
  CAMPAIGN_FEE_CAP_TOKENS,
  CAMPAIGN_FEE_PERCENT,
  calculateCampaignFee,
} from "@/lib/economics";
import {
  InsufficientBalanceError,
  executeLedgerEntry,
} from "@/lib/ledger";
import { UnsafePreviewUrlError, fetchLinkPreview } from "@/lib/preview";
import {
  createCampaignSchema,
  detectPlatformFromUrl,
} from "@/lib/validation";

function maskIdentifier(phone: string | null, email: string): string {
  if (phone && phone.length >= 7) {
    return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
  }
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const prefix = local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

function maskCreatorHandle(handle: string): string {
  const trimmed = handle.trim();
  if (!trimmed) return "";
  const hasAt = trimmed.startsWith("@");
  const core = hasAt ? trimmed.slice(1) : trimmed;
  if (core.includes("****")) {
    return trimmed;
  }
  let maskedCore: string;
  if (core.length <= 2) {
    maskedCore = `${core.slice(0, 1)}${"*".repeat(Math.max(2, core.length))}`;
  } else if (core.length <= 4) {
    maskedCore = `${core.slice(0, 1)}****${core.slice(-1)}`;
  } else {
    maskedCore = `${core.slice(0, 2)}****${core.slice(-2)}`;
  }
  return hasAt ? `@${maskedCore}` : maskedCore;
}

function sanitizePreviewTitle(title: string | null): string | null {
  if (!title) return null;
  const cleaned = title.replace(/https?:\/\/\S+/gi, "").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : null;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

export async function GET() {
  await connection();
  try {
    const env = getEnv();
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    if (!user.profileCompleted || !user.hasAcceptedLatestTerms) {
      return NextResponse.json(
        {
          error:
            "Complete profile setup and accept the Terms & Risk Disclosure before viewing campaigns",
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const campaigns = await prisma.campaign.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        buyer: {
          select: { phone: true, email: true },
        },
        claims: {
          where: { workerId: user.id },
          select: { id: true, status: true },
        },
      },
    });

    const isAdmin = user.role === "ADMIN";

    return NextResponse.json(
      {
        campaigns: campaigns.map((c) => {
          const isOwner = user.id === c.buyerId;
          const canViewBuyerFields = isOwner || isAdmin;

          return {
            id: c.id,
            creatorHandle: canViewBuyerFields
              ? c.creatorHandle
              : maskCreatorHandle(c.creatorHandle),
            platform: c.platform,
            actionType: c.actionType,
            targetUrl: c.targetUrl,
            description: c.description,
            previewImageUrl: c.previewImageUrl,
            previewTitle: sanitizePreviewTitle(c.previewTitle),
            rewardTokens: c.rewardTokens,
            totalTasks: c.totalTasks,
            completedTasks: c.completedTasks,
            status: c.status,
            createdAt: c.createdAt,
            isOwner,
            hasClaimed: Array.isArray(c.claims) && c.claims.length > 0,
            ...(canViewBuyerFields
              ? {
                  feeTokens: c.feeTokens,
                  platformFeeTokens: c.platformFeeTokens,
                  escrowTokens: c.escrowTokens,
                  lockedTokens: c.lockedTokens,
                  buyerPhoneMasked: maskIdentifier(c.buyer.phone, c.buyer.email),
                }
              : {}),
          };
        }),
        config: {
          platformFeePercent: CAMPAIGN_FEE_PERCENT,
          platformFeeCapTokens: CAMPAIGN_FEE_CAP_TOKENS,
          tokenToBdtRate: env.TOKEN_TO_BDT_RATE,
        },
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("List campaigns error:", error);
    return NextResponse.json(
      { error: "Failed to load campaigns" },
      { status: 500, headers: NO_STORE_HEADERS }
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
        { error: "Account is suspended" },
        { status: 403 }
      );
    }
    if (!user.profileCompleted || !user.hasAcceptedLatestTerms) {
      return NextResponse.json(
        {
          error:
            "You must complete your profile and accept the latest Terms & Risk Disclosure before creating campaigns",
        },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = createCampaignSchema.safeParse(body);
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
      creatorHandle,
      actionType,
      targetUrl,
      description,
      previewImageUrl: providedPreviewImageUrl,
      previewTitle: providedPreviewTitle,
      platform: requestedPlatform,
      rewardTokens,
      totalTasks,
    } = parsed.data;
    const detected = detectPlatformFromUrl(targetUrl);
    const platform =
      detected !== "OTHER" ? detected : requestedPlatform ?? "OTHER";

    let previewImageUrl = providedPreviewImageUrl ?? null;
    let previewTitle = sanitizePreviewTitle(providedPreviewTitle ?? null);

    if (!previewImageUrl || !previewTitle) {
      try {
        const fetchedPreview = await fetchLinkPreview(targetUrl);
        if (!previewImageUrl) {
          previewImageUrl = fetchedPreview.previewImageUrl;
        }
        if (!previewTitle) {
          previewTitle = sanitizePreviewTitle(fetchedPreview.previewTitle);
        }
      } catch (err) {
        if (err instanceof UnsafePreviewUrlError) {
          return NextResponse.json({ error: err.message }, { status: 400 });
        }
      }
    }

    const rawKey =
      parsed.data.idempotencyKey ??
      request.headers.get("idempotency-key")?.trim() ??
      crypto.randomUUID();
    const scopedIdempotencyKey = `campaign-lock:${user.id}:${rawKey}`;

    const rewardPool = rewardTokens * totalTasks;
    const { platformFee, totalLocked } = calculateCampaignFee(rewardPool);

    const txResult = await prisma.$transaction(
      async (tx) => {
        const existingLedger = await tx.ledgerEntry.findUnique({
          where: { idempotencyKey: scopedIdempotencyKey },
        });

        if (existingLedger?.referenceId) {
          const existingCampaign = await tx.campaign.findUnique({
            where: { id: existingLedger.referenceId },
          });
          if (existingCampaign) {
            return {
              campaign: existingCampaign,
              availableTokens: existingLedger.balanceAfter,
              deduplicated: true,
            };
          }
        }

        const campaignId = crypto.randomUUID();
        const ledger = await executeLedgerEntry(tx, {
          userId: user.id,
          type: "CAMPAIGN_LOCK",
          amountTokens: -totalLocked,
          idempotencyKey: scopedIdempotencyKey,
          referenceType: "CAMPAIGN",
          referenceId: campaignId,
          metadata: {
            creatorHandle,
            platform,
            actionType,
            targetUrl,
            description,
            rewardTokens,
            rewardPool,
            platformFeeTokens: platformFee,
            totalLocked,
            totalTasks,
          },
        });

        const adminUser = await tx.user.findFirst({
          where: { role: "ADMIN" },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });

        if (adminUser && platformFee > 0) {
          await executeLedgerEntry(tx, {
            userId: adminUser.id,
            type: "PLATFORM_FEE",
            amountTokens: platformFee,
            idempotencyKey: `platform_fee_campaign_${campaignId}`,
            referenceType: "CAMPAIGN",
            referenceId: campaignId,
            metadata: {
              buyerId: user.id,
              rewardPool,
              platformFee,
            },
          });
        }

        const campaign = await tx.campaign.create({
          data: {
            id: campaignId,
            buyerId: user.id,
            creatorHandle,
            platform,
            actionType,
            targetUrl,
            description,
            previewImageUrl,
            previewTitle,
            rewardTokens,
            feeTokens: platformFee,
            platformFeeTokens: platformFee,
            totalTasks,
            completedTasks: 0,
            escrowTokens: rewardPool,
            lockedTokens: totalLocked,
            status: "ACTIVE",
          },
        });

        return {
          campaign,
          availableTokens: ledger.availableTokens,
          deduplicated: false,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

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
    console.error("Create campaign error:", error);
    return NextResponse.json(
      { error: "Failed to create campaign" },
      { status: 500 }
    );
  }
}
