import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  setSessionCookie,
  signSessionToken,
  verifyPassword,
} from "@/lib/auth";
import {
  checkRateLimit,
  extractClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";
import { loginSchema } from "@/lib/validation";

const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export async function POST(request: NextRequest) {
  try {
    const ipAddress = extractClientIp(request);
    const rateLimit = checkRateLimit({
      key: `login:ip:${ipAddress}`,
      limit: LOGIN_LIMIT,
      windowMs: LOGIN_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(rateLimit.retryAfterSeconds, "login");
    }

    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);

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

    const { phone, password } = parsed.data;
    const user = await prisma.user.findUnique({ where: { phone } });

    if (
      !user ||
      !user.passwordHash ||
      !(await verifyPassword(password, user.passwordHash))
    ) {
      return NextResponse.json(
        { error: "Invalid phone number or password" },
        { status: 401 }
      );
    }

    if (user.isSuspended) {
      return NextResponse.json(
        { error: "Account is suspended due to policy or clawback review" },
        { status: 403 }
      );
    }

    const token = await signSessionToken({
      userId: user.id,
      role: user.role,
      email: user.email,
      hasAcceptedLatestTerms: user.hasAcceptedLatestTerms,
      profileCompleted: user.profileCompleted,
    });
    await setSessionCookie(token);

    return NextResponse.json(
      {
        user: {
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
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Failed to authenticate" },
      { status: 500 }
    );
  }
}
