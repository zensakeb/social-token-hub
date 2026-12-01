import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import {
  extractRequestIdFromHeaders,
  tryWriteAuditLog,
  writeAuditLog,
} from "@/lib/audit";
import {
  enforceRateLimit,
  extractRateLimitIpBucket,
  extractTrustedAuditIp,
  rateLimitExceededResponse,
  rateLimitUnavailableResponse,
} from "@/lib/rate-limit";
import { requireJsonContentType } from "@/lib/request-content-type";
import { profileUpdateSchema } from "@/lib/validation";

const PROFILE_USER_LIMIT = 15;
const PROFILE_IP_LIMIT = 60;
const PROFILE_WINDOW_MS = 15 * 60 * 1000;

function serializeCanonicalJsonValue(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(serializeCanonicalJsonValue).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));

  return `{${entries
    .map(
      ([key, child]) =>
        `${JSON.stringify(key)}:${serializeCanonicalJsonValue(child)}`
    )
    .join(",")}}`;
}

function areSocialHandlesEqual(
  existingRaw: unknown,
  nextPersisted: Record<string, unknown>
): boolean {
  const normalizedExisting =
    existingRaw &&
    typeof existingRaw === "object" &&
    !Array.isArray(existingRaw)
      ? existingRaw
      : {};

  return (
    serializeCanonicalJsonValue(normalizedExisting) ===
    serializeCanonicalJsonValue(nextPersisted)
  );
}

export async function PATCH(request: NextRequest) {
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

    const requestId = extractRequestIdFromHeaders(request.headers);
    const ipAddress = extractTrustedAuditIp(request);
    const ipBucket = extractRateLimitIpBucket(request);
    const userAgent = request.headers.get("user-agent") ?? null;

    if (!user.profileCompleted || !user.hasAcceptedLatestTerms) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "PROFILE_UPDATE_DENIED",
        entityType: "USER",
        entityId: user.id,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          reason: "ACCOUNT_NOT_ACTIVATED",
          statusCode: 403,
        },
      });
      return NextResponse.json(
        {
          error:
            "Complete profile onboarding and accept Terms & Risk Disclosure before updating profile",
        },
        { status: 403 }
      );
    }

    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) {
      return contentTypeError;
    }

    const body = await request.json().catch(() => null);
    const parsed = profileUpdateSchema.safeParse(body);
    if (!parsed.success) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "PROFILE_UPDATE_DENIED",
        entityType: "USER",
        entityId: user.id,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          reason: "VALIDATION_FAILED",
          statusCode: 400,
        },
      });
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

    if (!ipBucket) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "PROFILE_UPDATE_DENIED",
        entityType: "USER",
        entityId: user.id,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          reason: "TRUSTED_IP_UNAVAILABLE",
          statusCode: 503,
        },
      });
      return rateLimitUnavailableResponse();
    }

    const rateLimit = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "profile_update:user",
          identifier: user.id,
          limit: PROFILE_USER_LIMIT,
          windowMs: PROFILE_WINDOW_MS,
        },
        {
          mode: "sliding",
          scope: "profile_update:ip",
          identifier: ipBucket,
          limit: PROFILE_IP_LIMIT,
          windowMs: PROFILE_WINDOW_MS,
        },
      ],
      onBackendError: "fail-closed",
    });

    if (rateLimit.status === "unavailable") {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "PROFILE_UPDATE_DENIED",
        entityType: "USER",
        entityId: user.id,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          reason: "RATE_LIMIT_UNAVAILABLE",
          statusCode: 503,
        },
      });
      return rateLimitUnavailableResponse();
    }

    if (rateLimit.status === "limited") {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "PROFILE_UPDATE_DENIED",
        entityType: "USER",
        entityId: user.id,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          reason: "RATE_LIMITED",
          retryAfterSeconds: rateLimit.retryAfterSeconds,
          statusCode: 429,
        },
      });
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "profile updates"
      );
    }

    const { displayName, avatarUrl, bkashNumber, socialHandles } = parsed.data;
    const cleanedHandlesRecord = Object.fromEntries(
      Object.entries(socialHandles).filter(([, value]) => Boolean(value))
    );
    const cleanedHandles = cleanedHandlesRecord as Prisma.InputJsonValue;

    const changedFields: string[] = [];
    if (displayName !== (user.displayName ?? "")) {
      changedFields.push("displayName");
    }
    if (avatarUrl !== undefined && avatarUrl !== user.avatarUrl) {
      changedFields.push("avatarUrl");
    }
    if (bkashNumber !== (user.bkashNumber ?? "")) {
      changedFields.push("bkashNumber");
    }
    if (!areSocialHandlesEqual(user.socialHandles, cleanedHandlesRecord)) {
      changedFields.push("socialHandles");
    }

    const updated = await prisma.$transaction(
      async (tx) => {
        const nextUser = await tx.user.update({
          where: { id: user.id },
          data: {
            displayName,
            avatarUrl: avatarUrl ?? user.avatarUrl,
            bkashNumber,
            socialHandles: cleanedHandles,
          },
          select: {
            id: true,
            email: true,
            name: true,
            displayName: true,
            avatarUrl: true,
            phone: true,
            bkashNumber: true,
            socialHandles: true,
            role: true,
            availableTokens: true,
            profileCompleted: true,
            hasAcceptedLatestTerms: true,
            isSuspended: true,
            createdAt: true,
          },
        });

        await writeAuditLog(
          {
            actorUserId: user.id,
            affectedUserId: user.id,
            action: "PROFILE_UPDATED",
            entityType: "USER",
            entityId: user.id,
            outcome: "SUCCESS",
            requestId,
            ipAddress,
            userAgent,
            metadata: {
              details:
                changedFields.length > 0 ? changedFields.join(",") : "none",
              hasImage: Boolean(nextUser.avatarUrl),
              statusCode: 200,
            },
          },
          tx
        );

        return nextUser;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    return NextResponse.json(
      { user: updated },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    console.error("Update profile error:", {
      errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      ...(error instanceof Prisma.PrismaClientKnownRequestError
        ? { prismaCode: error.code }
        : {}),
    });
    return NextResponse.json(
      { error: "Failed to update profile" },
      { status: 500 }
    );
  }
}
