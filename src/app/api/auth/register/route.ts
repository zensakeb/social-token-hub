import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    {
      error:
        "Manual registration has been replaced by Google OAuth. Please continue via /api/auth/google.",
    },
    { status: 410 }
  );
}
