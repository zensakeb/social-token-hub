import { NextResponse, connection } from "next/server";
import {
  IDLE_TIMEOUT_SECONDS,
  clearSessionCookie,
  refreshSessionIfActive,
} from "@/lib/auth";

export async function POST() {
  await connection();
  const session = await refreshSessionIfActive();

  if (!session) {
    await clearSessionCookie();
    return NextResponse.json(
      { error: "Session expired due to inactivity" },
      { status: 401 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      expiresInSeconds: IDLE_TIMEOUT_SECONDS,
    },
    { status: 200 }
  );
}
