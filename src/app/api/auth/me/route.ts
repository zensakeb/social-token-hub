import { NextResponse, connection } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  CAMPAIGN_FEE_CAP_TOKENS,
  CAMPAIGN_FEE_PERCENT,
  MIN_WITHDRAWAL_TOKENS,
  WITHDRAWAL_FLAT_FEE_TOKENS,
} from "@/lib/economics";
import { getEnv } from "@/lib/env";

export async function GET() {
  await connection();
  const env = getEnv();
  const user = await getCurrentUser();

  let registerOtpVerified = false;
  if (user) {
    if (user.profileCompleted && user.hasAcceptedLatestTerms) {
      registerOtpVerified = true;
    } else {
      const consumedRegisterOtp = await prisma.emailOtpChallenge.findFirst({
        where: {
          userId: user.id,
          purpose: "REGISTER",
          consumedAt: { not: null },
        },
        select: { id: true },
      });
      registerOtpVerified =
        user.hasAcceptedLatestTerms && consumedRegisterOtp !== null;
    }
  }

  return NextResponse.json(
    {
      user: user
        ? {
            id: user.id,
            email: user.email,
            name: user.name,
            displayName: user.displayName,
            avatarUrl: user.avatarUrl,
            phone: user.phone,
            bkashNumber: user.bkashNumber,
            socialHandles: user.socialHandles,
            role: user.role,
            availableTokens: user.availableTokens,
            profileCompleted: user.profileCompleted,
            hasAcceptedLatestTerms: user.hasAcceptedLatestTerms,
            registerOtpVerified,
            isSuspended: user.isSuspended,
            createdAt: user.createdAt,
          }
        : null,
      config: {
        tokenToBdtRate: env.TOKEN_TO_BDT_RATE,
        platformFeePercent: CAMPAIGN_FEE_PERCENT,
        platformFeeCapTokens: CAMPAIGN_FEE_CAP_TOKENS,
        signupBonusTokens: env.SIGNUP_BONUS_TOKENS,
        minWithdrawalTokens: MIN_WITHDRAWAL_TOKENS,
        withdrawalFeeTokens: WITHDRAWAL_FLAT_FEE_TOKENS,
        bkashMerchantNumber: env.BKASH_MERCHANT_NUMBER,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
