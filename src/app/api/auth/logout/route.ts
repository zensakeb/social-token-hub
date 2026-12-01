import { NextRequest, NextResponse } from "next/server";
import {
  clearSessionCookie,
  getSessionCookieToken,
  revokeOwnedSession,
  verifySignatureIgnoringExpiry,
} from "@/lib/auth";
import { extractRequestIdFromHeaders, tryWriteAuditLog } from "@/lib/audit";
import { extractTrustedAuditIp } from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  const requestId = extractRequestIdFromHeaders(request.headers);
  const ipAddress = extractTrustedAuditIp(request);
  const userAgent = request.headers.get("user-agent") ?? null;

  const token = await getSessionCookieToken();
  const verified = token ? await verifySignatureIgnoringExpiry(token) : null;

  if (!verified) {
    await clearSessionCookie();
    return NextResponse.json(
      {
        ok: true,
        revoked: false,
        auditRecorded: null,
        auditStatus: "NOT_ATTEMPTED",
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  let revoked = false;
  try {
    const result = await revokeOwnedSession({
      sessionId: verified.sessionId,
      userId: verified.userId,
      reason: "USER_LOGOUT",
    });
    revoked = result.revoked;
  } catch (error) {
    console.error("Logout session revocation failed:", {
      requestId,
      sessionId: verified.sessionId,
      errorName: error instanceof Error ? error.name : "UNKNOWN_ERROR",
    });
    return NextResponse.json(
      {
        error: "Failed to revoke session",
        revoked: false,
        auditRecorded: null,
        auditStatus: "NOT_ATTEMPTED",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  await clearSessionCookie();

  if (!revoked) {
    return NextResponse.json(
      {
        ok: true,
        revoked: false,
        auditRecorded: null,
        auditStatus: "NOT_ATTEMPTED",
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const auditResult = await tryWriteAuditLog({
    actorUserId: verified.userId,
    affectedUserId: verified.userId,
    action: "AUTH_LOGOUT",
    entityType: "USER_SESSION",
    entityId: verified.sessionId,
    outcome: "SUCCESS",
    requestId,
    ipAddress,
    userAgent,
    metadata: {
      sessionId: verified.sessionId,
      revokeReason: "USER_LOGOUT",
    },
  });

  if (!auditResult.ok) {
    console.error("CRITICAL_AUDIT_WRITE_FAILED", {
      requestId,
      action: "AUTH_LOGOUT",
      entityType: "USER_SESSION",
      entityId: verified.sessionId,
      errorCode: auditResult.errorCode,
    });

    return NextResponse.json(
      {
        ok: true,
        revoked: true,
        auditRecorded: false,
        auditStatus: "FAILED",
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Audit-Status": "FAILED",
          "X-Audit-Recorded": "false",
        },
      }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      revoked: true,
      auditRecorded: true,
      auditStatus: "RECORDED",
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
