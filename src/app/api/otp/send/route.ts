import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { sendOtpEmail } from "@/lib/mailer";
import { OTP_EXPIRY_MS, hashOtpCode } from "@/lib/otp";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { sendOtpSchema } from "@/lib/validation";

const OTP_SEND_LIMIT = 5;
const OTP_SEND_WINDOW_MS = 15 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;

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

    const body = await request.json().catch(() => null);
    const parsed = sendOtpSchema.safeParse(body);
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

    const { purpose } = parsed.data;

    if (purpose !== "REGISTER" && !user.hasAcceptedLatestTerms) {
      return NextResponse.json(
        {
          error:
            "You must accept the latest Terms & Risk Disclosure before requesting transaction OTPs",
        },
        { status: 403 }
      );
    }

    if (purpose === "REGISTER" && user.hasAcceptedLatestTerms) {
      return NextResponse.json(
        { error: "Account has already accepted the latest terms" },
        { status: 400 }
      );
    }

    const rateLimit = checkRateLimit({
      key: `otp_send:user:${user.id}`,
      limit: OTP_SEND_LIMIT,
      windowMs: OTP_SEND_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(rateLimit.retryAfterSeconds, "OTP");
    }

    const latestChallenge = await prisma.emailOtpChallenge.findFirst({
      where: { userId: user.id, purpose },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });

    if (latestChallenge) {
      const elapsedMs = Date.now() - latestChallenge.createdAt.getTime();
      if (elapsedMs < OTP_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((OTP_COOLDOWN_MS - elapsedMs) / 1000)
        );
        return NextResponse.json(
          {
            error: `Please wait ${retryAfterSeconds}s before requesting another ${purpose.toLowerCase()} OTP.`,
            retryAfterSeconds,
          },
          {
            status: 429,
            headers: { "Retry-After": String(retryAfterSeconds) },
          }
        );
      }
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashOtpCode(code);
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

    await prisma.emailOtpChallenge.create({
      data: {
        userId: user.id,
        email: user.email,
        purpose,
        codeHash,
        expiresAt,
      },
    });

    await sendOtpEmail({
      to: user.email,
      code,
      purpose,
    });

    return NextResponse.json(
      {
        ok: true,
        email: user.email,
        purpose,
        expiresInSeconds: Math.floor(OTP_EXPIRY_MS / 1000),
        cooldownSeconds: Math.floor(OTP_COOLDOWN_MS / 1000),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Send OTP error:", error);
    return NextResponse.json(
      { error: "Failed to send OTP code" },
      { status: 500 }
    );
  }
}
