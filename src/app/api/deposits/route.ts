import { NextRequest, NextResponse, connection } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { verifyAndConsumeEmailOtp } from "@/lib/otp";
import { createDepositSchema } from "@/lib/validation";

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
    if (user.isSuspended) {
      return NextResponse.json(
        { error: "Account is suspended" },
        { status: 403 }
      );
    }

    const env = getEnv();
    const deposits = await prisma.depositRequest.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 25,
    });

    return NextResponse.json(
      {
        deposits,
        bkashMerchantNumber: env.BKASH_MERCHANT_NUMBER,
        tokenToBdtRate: env.TOKEN_TO_BDT_RATE,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("List deposits error:", error);
    return NextResponse.json(
      { error: "Failed to load deposits" },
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
        { error: "Account is suspended" },
        { status: 403 }
      );
    }
    if (!user.profileCompleted || !user.hasAcceptedLatestTerms) {
      return NextResponse.json(
        {
          error:
            "You must complete your profile and accept the latest Terms & Risk Disclosure before submitting deposits",
        },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = createDepositSchema.safeParse(body);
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

    const { senderBkash, bkashTrxId, bdtAmount, otpCode } = parsed.data;
    const env = getEnv();
    const tokensRequested = Math.round(bdtAmount / env.TOKEN_TO_BDT_RATE);

    if (tokensRequested < 1) {
      return NextResponse.json(
        { error: "Calculated token amount must be at least 1" },
        { status: 400 }
      );
    }

    const txResult = await prisma.$transaction(
      async (tx) => {
        const otpCheck = await verifyAndConsumeEmailOtp(
          { userId: user.id, purpose: "DEPOSIT", code: otpCode },
          tx
        );
        if (!otpCheck.ok) {
          return { otpError: otpCheck };
        }

        const deposit = await tx.depositRequest.create({
          data: {
            userId: user.id,
            senderBkash,
            bkashTrxId,
            bdtAmount,
            tokensRequested,
            status: "PENDING",
          },
        });

        return { deposit };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    if ("otpError" in txResult && txResult.otpError) {
      return NextResponse.json(
        { error: txResult.otpError.error },
        { status: txResult.otpError.status }
      );
    }

    return NextResponse.json({ deposit: txResult.deposit }, { status: 201 });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "This bKash TrxID has already been submitted" },
        { status: 409 }
      );
    }

    console.error("Create deposit error:", error);
    return NextResponse.json(
      { error: "Failed to submit deposit request" },
      { status: 500 }
    );
  }
}
