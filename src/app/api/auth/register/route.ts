import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import {
  hashPassword,
  setSessionCookie,
  signSessionToken,
} from "@/lib/auth";
import { executeLedgerEntry } from "@/lib/ledger";
import {
  checkRateLimit,
  extractClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";
import { registerSchema } from "@/lib/validation";

const REGISTER_LIMIT = 5;
const REGISTER_WINDOW_MS = 15 * 60 * 1000;

export async function POST(request: NextRequest) {
  try {
    const ipAddress = extractClientIp(request);
    const rateLimit = checkRateLimit({
      key: `register:ip:${ipAddress}`,
      limit: REGISTER_LIMIT,
      windowMs: REGISTER_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "registration"
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = registerSchema.safeParse(body);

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

    const { phone, password, role, termsVersion } = parsed.data;
    const existingUser = await prisma.user.findUnique({ where: { phone } });
    if (existingUser) {
      return NextResponse.json(
        { error: "An account with this phone number already exists" },
        { status: 409 }
      );
    }

    const env = getEnv();
    const passwordHash = await hashPassword(password);
    const userAgent = request.headers.get("user-agent") ?? undefined;

    const result = await prisma.$transaction(
      async (tx) => {
        const user = await tx.user.create({
          data: {
            phone,
            passwordHash,
            role,
            availableTokens: 0,
          },
        });

        const consent = await tx.consentRecord.create({
          data: {
            userId: user.id,
            termsVersion,
            ipAddress,
            userAgent,
          },
        });

        let availableTokens = user.availableTokens;
        if (env.SIGNUP_BONUS_TOKENS > 0) {
          const ledger = await executeLedgerEntry(tx, {
            userId: user.id,
            type: "SIGNUP_BONUS",
            amountTokens: env.SIGNUP_BONUS_TOKENS,
            idempotencyKey: `signup-bonus:${user.id}`,
            referenceType: "USER",
            referenceId: user.id,
            metadata: { termsVersion, ipAddress },
          });
          availableTokens = ledger.availableTokens;
        }

        return {
          user: {
            id: user.id,
            phone: user.phone,
            role: user.role,
            availableTokens,
            createdAt: user.createdAt,
          },
          consent: {
            id: consent.id,
            termsVersion: consent.termsVersion,
            acceptedAt: consent.acceptedAt,
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    const token = await signSessionToken({
      userId: result.user.id,
      role: result.user.role,
    });
    await setSessionCookie(token);

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "An account with this phone number already exists" },
        { status: 409 }
      );
    }
    console.error("Register error:", error);
    return NextResponse.json(
      { error: "Failed to register user" },
      { status: 500 }
    );
  }
}
