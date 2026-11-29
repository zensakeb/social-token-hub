import { NextResponse, connection } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";

export async function GET() {
  await connection();
  const env = getEnv();
  const user = await getCurrentUser();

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
            isSuspended: user.isSuspended,
            createdAt: user.createdAt,
          }
        : null,
      config: {
        tokenToBdtRate: env.TOKEN_TO_BDT_RATE,
        platformFeePercent: env.PLATFORM_FEE_PERCENT,
        signupBonusTokens: env.SIGNUP_BONUS_TOKENS,
        minWithdrawalTokens: env.MIN_WITHDRAWAL_TOKENS,
        bkashMerchantNumber: env.BKASH_MERCHANT_NUMBER,
      },
    },
    { status: 200 }
  );
}
