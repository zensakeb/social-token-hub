import crypto from "node:crypto";
import { NextRequest, NextResponse, connection } from "next/server";
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import {
  OAUTH_STATE_COOKIE_NAME,
  createUserSession,
  setSessionCookie,
} from "@/lib/auth";
import {
  extractRequestIdFromHeaders,
  tryWriteAuditLog,
  writeAuditLog,
} from "@/lib/audit";
import { extractTrustedAuditIp } from "@/lib/rate-limit";

interface GoogleTokenResponse {
  access_token?: string;
  error?: string;
}

interface GoogleUserInfo {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(request: NextRequest) {
  await connection();
  const env = getEnv();
  const appUrl = env.NEXT_PUBLIC_APP_URL;
  const ipAddress = extractTrustedAuditIp(request);
  const userAgent = request.headers.get("user-agent") ?? null;
  const requestId = extractRequestIdFromHeaders(request.headers);

  const cookieStore = await cookies();
  const expectedState = cookieStore.get(OAUTH_STATE_COOKIE_NAME)?.value;
  cookieStore.delete(OAUTH_STATE_COOKIE_NAME);

  const searchParams = request.nextUrl.searchParams;
  const oauthError = searchParams.get("error");
  const code = searchParams.get("code");
  const returnedState = searchParams.get("state");

  if (oauthError || !code || !returnedState || !expectedState) {
    await tryWriteAuditLog({
      action: "AUTH_LOGIN_DENIED",
      entityType: "AUTH",
      outcome: "DENIED",
      requestId,
      ipAddress,
      userAgent,
      metadata: {
        provider: "google",
        reason: "google_oauth_failed",
        statusCode: 302,
      },
    });
    return NextResponse.redirect(`${appUrl}/?authError=google_oauth_failed`);
  }

  if (!timingSafeEqualString(returnedState, expectedState)) {
    await tryWriteAuditLog({
      action: "AUTH_LOGIN_DENIED",
      entityType: "AUTH",
      outcome: "DENIED",
      requestId,
      ipAddress,
      userAgent,
      metadata: {
        provider: "google",
        reason: "invalid_oauth_state",
        statusCode: 302,
      },
    });
    return NextResponse.redirect(`${appUrl}/?authError=invalid_oauth_state`);
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${appUrl}/api/auth/google/callback`,
        grant_type: "authorization_code",
      }),
    });

    if (!tokenRes.ok) {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "google",
          reason: "token_exchange_failed",
          statusCode: 302,
        },
      });
      return NextResponse.redirect(
        `${appUrl}/?authError=token_exchange_failed`
      );
    }

    const tokenData = (await tokenRes.json()) as GoogleTokenResponse;
    if (!tokenData.access_token) {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "google",
          reason: "missing_access_token",
          statusCode: 302,
        },
      });
      return NextResponse.redirect(
        `${appUrl}/?authError=missing_access_token`
      );
    }

    const userInfoRes = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
        },
      }
    );

    if (!userInfoRes.ok) {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "google",
          reason: "userinfo_failed",
          statusCode: 302,
        },
      });
      return NextResponse.redirect(`${appUrl}/?authError=userinfo_failed`);
    }

    const profile = (await userInfoRes.json()) as GoogleUserInfo;
    if (
      profile.email_verified !== true ||
      typeof profile.sub !== "string" ||
      typeof profile.email !== "string"
    ) {
      await tryWriteAuditLog({
        action: "AUTH_LOGIN_DENIED",
        entityType: "AUTH",
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "google",
          reason: "email_not_verified",
          statusCode: 302,
        },
      });
      return NextResponse.redirect(`${appUrl}/?authError=email_not_verified`);
    }

    const normalizedEmail = profile.email.trim().toLowerCase();
    const googleSub = profile.sub;
    const googleName =
      typeof profile.name === "string" && profile.name.trim()
        ? profile.name.trim()
        : null;
    const googlePicture =
      typeof profile.picture === "string" &&
      profile.picture.trim().startsWith("https://")
        ? profile.picture.trim()
        : null;

    const txResult = await prisma.$transaction(
      async (tx) => {
        let user = await tx.user.findFirst({
          where: {
            OR: [{ googleSub }, { email: normalizedEmail }],
          },
        });

        if (user) {
          if (user.isSuspended) {
            return { suspendedUserId: user.id } as const;
          }
          const nextName = googleName ?? user.name;
          const nextDisplayName = user.displayName ?? googleName;
          const nextAvatarUrl = googlePicture ?? user.avatarUrl;

          if (
            user.googleSub !== googleSub ||
            user.email !== normalizedEmail ||
            user.name !== nextName ||
            user.displayName !== nextDisplayName ||
            user.avatarUrl !== nextAvatarUrl
          ) {
            user = await tx.user.update({
              where: { id: user.id },
              data: {
                googleSub,
                email: normalizedEmail,
                name: nextName,
                displayName: nextDisplayName,
                avatarUrl: nextAvatarUrl,
              },
            });
          }
        } else {
          user = await tx.user.create({
            data: {
              email: normalizedEmail,
              googleSub,
              name: googleName,
              displayName: googleName,
              avatarUrl: googlePicture,
              role: "USER",
              availableTokens: 0,
              profileCompleted: false,
              hasAcceptedLatestTerms: false,
            },
          });
        }

        const created = await createUserSession(
          {
            userId: user.id,
            ipAddress,
            userAgent,
          },
          tx
        );

        await writeAuditLog(
          {
            actorUserId: user.id,
            affectedUserId: user.id,
            action: "AUTH_GOOGLE_LOGIN_SUCCESS",
            entityType: "USER_SESSION",
            entityId: created.session.id,
            outcome: "SUCCESS",
            requestId,
            ipAddress,
            userAgent,
            metadata: {
              provider: "google",
              sessionId: created.session.id,
            },
          },
          tx
        );

        return { token: created.token } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );

    if ("suspendedUserId" in txResult) {
      await tryWriteAuditLog({
        actorUserId: txResult.suspendedUserId,
        affectedUserId: txResult.suspendedUserId,
        action: "AUTH_LOGIN_DENIED",
        entityType: "USER",
        entityId: txResult.suspendedUserId,
        outcome: "DENIED",
        requestId,
        ipAddress,
        userAgent,
        metadata: {
          provider: "google",
          reason: "account_suspended",
          statusCode: 302,
        },
      });
      return NextResponse.redirect(`${appUrl}/?authError=account_suspended`);
    }

    await setSessionCookie(txResult.token);

    return NextResponse.redirect(`${appUrl}/`, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Google OAuth callback error:", error);
    return NextResponse.redirect(`${appUrl}/?authError=google_callback_error`);
  }
}
