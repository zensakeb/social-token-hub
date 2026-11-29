import crypto from "node:crypto";
import type { OtpPurpose, Prisma } from "@prisma/client";

export const OTP_EXPIRY_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 3;

export function hashOtpCode(code: string): string {
  return crypto.createHash("sha256").update(code.trim()).digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export type OtpVerificationResult =
  | { ok: true; challengeId: string }
  | { ok: false; status: 400 | 429; error: string };

/**
 * Verifies and consumes the latest unconsumed EmailOtpChallenge for a user and purpose
 * inside an active Prisma transaction using `SELECT ... FOR UPDATE`.
 * Returns `{ ok: false }` (without throwing) so callers can commit `attempts` increments.
 */
export async function verifyAndConsumeEmailOtp(
  params: { userId: string; purpose: OtpPurpose; code: string },
  tx: Prisma.TransactionClient
): Promise<OtpVerificationResult> {
  const locked = await tx.$queryRaw<
    Array<{
      id: string;
      codeHash: string;
      attempts: number;
      expiresAt: Date;
    }>
  >`SELECT id, "codeHash", attempts, "expiresAt" FROM "EmailOtpChallenge" WHERE "userId" = ${params.userId} AND purpose = ${params.purpose}::"OtpPurpose" AND "consumedAt" IS NULL ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`;

  const challenge = locked[0];
  if (!challenge) {
    return {
      ok: false,
      status: 400,
      error: "No active OTP challenge found. Please request a new code.",
    };
  }

  if (new Date(challenge.expiresAt).getTime() <= Date.now()) {
    return {
      ok: false,
      status: 400,
      error: "OTP code has expired. Please request a new code.",
    };
  }

  if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
    return {
      ok: false,
      status: 429,
      error: "Maximum OTP attempts exceeded. Please request a new code.",
    };
  }

  const candidateHash = hashOtpCode(params.code);
  const matches = timingSafeHexEqual(candidateHash, challenge.codeHash);

  if (!matches) {
    await tx.emailOtpChallenge.update({
      where: { id: challenge.id },
      data: { attempts: { increment: 1 } },
    });
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - (challenge.attempts + 1));
    return {
      ok: false,
      status: 400,
      error:
        remaining > 0
          ? `Invalid OTP code (${remaining} attempt${remaining === 1 ? "" : "s"} remaining).`
          : "Invalid OTP code. Maximum attempts exceeded; please request a new code.",
    };
  }

  await tx.emailOtpChallenge.update({
    where: { id: challenge.id },
    data: { consumedAt: new Date() },
  });

  return { ok: true, challengeId: challenge.id };
}
