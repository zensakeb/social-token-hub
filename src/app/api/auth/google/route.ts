import crypto from "node:crypto";
import { NextRequest, NextResponse, connection } from "next/server";
import { cookies } from "next/headers";
import { getEnv } from "@/lib/env";
import { OAUTH_STATE_COOKIE_NAME, shouldUseSecureCookie } from "@/lib/auth";
import {
  enforceRateLimit,
  extractRateLimitIpBucket,
  rateLimitExceededResponse,
  rateLimitUnavailableResponse,
} from "@/lib/rate-limit";

const OAUTH_INIT_IP_LIMIT = 60;
const OAUTH_INIT_IP_WINDOW_MS = 15 * 60 * 1000;

export async function GET(request: NextRequest) {
  await connection();

  const ipBucket = extractRateLimitIpBucket(request);
  if (!ipBucket) {
    return rateLimitUnavailableResponse();
  }

  const rateLimit = await enforceRateLimit({
    rules: [
      {
        mode: "sliding",
        scope: "oauth_init:ip",
        identifier: ipBucket,
        limit: OAUTH_INIT_IP_LIMIT,
        windowMs: OAUTH_INIT_IP_WINDOW_MS,
      },
    ],
    onBackendError: "fail-open",
  });

  if (rateLimit.status === "limited") {
    return rateLimitExceededResponse(rateLimit.retryAfterSeconds, "Google login");
  }

  const env = getEnv();
  const state = crypto.randomBytes(32).toString("hex");

  const cookieStore = await cookies();
  cookieStore.set(OAUTH_STATE_COOKIE_NAME, state, {
    httpOnly: true,
    secure: shouldUseSecureCookie(),
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${env.NEXT_PUBLIC_APP_URL}/api/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });

  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  return NextResponse.redirect(authUrl);
}
