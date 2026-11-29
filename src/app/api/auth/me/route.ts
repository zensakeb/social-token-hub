import { NextResponse } from "next/server";
import { connection } from "next/server";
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
      },
    },
    { status: 200 }
  );
}
