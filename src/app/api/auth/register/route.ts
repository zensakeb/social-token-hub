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
import { registerSchema } from "@/lib/validation";

function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "127.0.0.1";
}

export async function POST(request: NextRequest) {
  try {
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
    const ipAddress = extractClientIp(request);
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
