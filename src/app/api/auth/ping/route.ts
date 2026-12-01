import { NextResponse, connection } from "next/server";
import {
  IDLE_TIMEOUT_SECONDS,
  clearSessionCookie,
  getSessionCookieToken,
  refreshSessionIfActive,
  verifySignatureIgnoringExpiry,
  wasRecentlyRotated,
} from "@/lib/auth";

export async function POST() {
  await connection();
  const session = await refreshSessionIfActive();

  if (!session) {
    const token = await getSessionCookieToken();
    const verified = token ? await verifySignatureIgnoringExpiry(token) : null;

    if (
      verified &&
      (await wasRecentlyRotated({
        sessionId: verified.sessionId,
        userId: verified.userId,
      }))
    ) {
      return NextResponse.json(
        { error: "Session rotated concurrently", rotated: true },
        {
          status: 409,
          headers: {
            "Cache-Control": "no-store",
          },
        }
      );
    }

    await clearSessionCookie();
    return NextResponse.json(
      { error: "Session expired due to inactivity" },
      {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      expiresInSeconds: IDLE_TIMEOUT_SECONDS,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
