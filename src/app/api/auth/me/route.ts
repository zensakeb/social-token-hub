import { NextResponse, connection } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";

export async function GET() {
  await connection();
  const env = getEnv();
  const user = await getCurrentUser();

  return NextResponse.json(
    {
      user,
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
