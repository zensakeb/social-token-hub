import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { extractRequestIdFromHeaders, tryWriteAuditLog } from "@/lib/audit";
import {
  MailerConfigurationError,
  MailerDeliveryError,
  assertOtpMailerReady,
  sendOtpEmail,
} from "@/lib/mailer";
import { OTP_EXPIRY_MS, hashOtpCode } from "@/lib/otp";
import {
  enforceRateLimit,
  extractRateLimitIpBucket,
  extractTrustedAuditIp,
  rateLimitExceededResponse,
  rateLimitUnavailableResponse,
} from "@/lib/rate-limit";
import { requireJsonContentType } from "@/lib/request-content-type";
import { sendOtpSchema } from "@/lib/validation";

const OTP_SEND_USER_LIMIT = 5;
const OTP_SEND_IP_LIMIT = 60;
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

    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) {
      return contentTypeError;
    }

    const requestId = extractRequestIdFromHeaders(request.headers);
    const ipAddress = extractTrustedAuditIp(request);
    const ipBucket = extractRateLimitIpBucket(request);
    const userAgent = request.headers.get("user-agent") ?? null;

    const body = await request.json().catch(() => null);
    const parsed = sendOtpSchema.safeParse(body);
    if (!parsed.success) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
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

    const { purpose } = parsed.data;

    if (purpose !== "REGISTER" && !user.hasAcceptedLatestTerms) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose,
          reason: "TERMS_NOT_ACCEPTED",
          statusCode: 403,
        },
      });
      return NextResponse.json(
        {
          error:
            "You must accept the latest Terms & Risk Disclosure before requesting transaction OTPs",
        },
        { status: 403 }
      );
    }

    if (purpose === "REGISTER") {
      const consumedRegisterOtp = await prisma.emailOtpChallenge.findFirst({
        where: {
          userId: user.id,
          purpose: "REGISTER",
          consumedAt: { not: null },
        },
        select: { id: true },
      });

      if (user.hasAcceptedLatestTerms && consumedRegisterOtp) {
        await tryWriteAuditLog({
          actorUserId: user.id,
          affectedUserId: user.id,
          action: "OTP_SEND_DENIED",
          entityType: "EMAIL_OTP",
          outcome: "DENIED",
          requestId,
          ipAddress,
          userAgent,
          metadata: {
            purpose,
            reason: "REGISTER_ALREADY_VERIFIED",
            statusCode: 400,
          },
        });
        return NextResponse.json(
          { error: "Account has already accepted the latest terms" },
          { status: 400 }
        );
      }
    }

    if (!ipBucket) {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose,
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
          scope: "otp_send:user",
          identifier: user.id,
          limit: OTP_SEND_USER_LIMIT,
          windowMs: OTP_SEND_WINDOW_MS,
        },
        {
          mode: "sliding",
          scope: "otp_send:ip",
          identifier: ipBucket,
          limit: OTP_SEND_IP_LIMIT,
          windowMs: OTP_SEND_WINDOW_MS,
        },
      ],
      onBackendError: "fail-closed",
    });

    if (rateLimit.status === "unavailable") {
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose,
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
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose,
          reason: "RATE_LIMIT_EXCEEDED",
          retryAfterSeconds: rateLimit.retryAfterSeconds,
          statusCode: 429,
        },
      });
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
        await tryWriteAuditLog({
          actorUserId: user.id,
          affectedUserId: user.id,
          action: "OTP_SEND_DENIED",
          entityType: "EMAIL_OTP",
          outcome: "DENIED",
          requestId,
          ipAddress,
          userAgent,
          metadata: {
            purpose,
            reason: "COOLDOWN_ACTIVE",
            retryAfterSeconds,
            statusCode: 429,
          },
        });
        return NextResponse.json(
          {
            error: `Please wait ${retryAfterSeconds}s before requesting another ${purpose.toLowerCase()} OTP.`,
            retryAfterSeconds,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(retryAfterSeconds),
              "Cache-Control": "no-store",
            },
          }
        );
      }
    }

    try {
      assertOtpMailerReady();
    } catch (error) {
      const errorCode =
        error instanceof MailerConfigurationError
          ? error.code
          : "MAILER_NOT_CONFIGURED";
      console.error("OTP mailer configuration check failed:", {
        requestId,
        purpose,
        errorCode,
      });
      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
        outcome: "ERROR",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose,
          reason: "SMTP_NOT_CONFIGURED",
          errorCode,
          statusCode: 503,
        },
      });
      return NextResponse.json(
        { error: "Email verification service is temporarily unavailable" },
        { status: 503 }
      );
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashOtpCode(code);
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

    const challenge = await prisma.emailOtpChallenge.create({
      data: {
        userId: user.id,
        email: user.email,
        purpose,
        codeHash,
        expiresAt,
      },
    });

    try {
      await sendOtpEmail({
        to: user.email,
        code,
        purpose,
      });
    } catch (error) {
      const errorCode =
        error instanceof MailerDeliveryError ||
        error instanceof MailerConfigurationError
          ? error.code
          : "SMTP_DELIVERY_FAILED";
      const certainNonDelivery =
        error instanceof MailerConfigurationError ||
        (error instanceof MailerDeliveryError && error.certainNonDelivery);

      if (certainNonDelivery) {
        await prisma.emailOtpChallenge
          .delete({ where: { id: challenge.id } })
          .catch(() => undefined);
      }

      console.error("OTP email delivery failed:", {
        requestId,
        purpose,
        errorCode,
        certainNonDelivery,
      });

      await tryWriteAuditLog({
        actorUserId: user.id,
        affectedUserId: user.id,
        action: "OTP_SEND_DENIED",
        entityType: "EMAIL_OTP",
        entityId: certainNonDelivery ? null : challenge.id,
        outcome: "ERROR",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          purpose,
          reason: "EMAIL_DELIVERY_FAILED",
          errorCode,
          statusCode: 503,
        },
      });

      return NextResponse.json(
        { error: "Failed to send verification email" },
        { status: 503 }
      );
    }

    const auditResult = await tryWriteAuditLog({
      actorUserId: user.id,
      affectedUserId: user.id,
      action: "OTP_SENT",
      entityType: "EMAIL_OTP",
      entityId: challenge.id,
      outcome: "SUCCESS",
      requestId,
      ipAddress,
      userAgent,
      metadata: {
        purpose,
        statusCode: 200,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        email: user.email,
        purpose,
        expiresInSeconds: Math.floor(OTP_EXPIRY_MS / 1000),
        cooldownSeconds: Math.floor(OTP_COOLDOWN_MS / 1000),
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          ...(auditResult.ok ? {} : { "X-Audit-Status": "FAILED" }),
        },
      }
    );
  } catch (error) {
    console.error("Send OTP error:", {
      errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR",
    });
    return NextResponse.json(
      { error: "Failed to send OTP code" },
      { status: 500 }
    );
  }
}
