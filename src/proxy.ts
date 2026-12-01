import { NextResponse, type NextRequest } from "next/server";
import { isStateChangingMethod, validateTrustedOrigin } from "@/lib/csrf";

export function proxy(request: NextRequest) {
  if (!isStateChangingMethod(request.method)) {
    return NextResponse.next();
  }

  const check = validateTrustedOrigin(request);
  if (!check.ok) {
    console.warn("CSRF_ORIGIN_REJECTED", {
      method: request.method.toUpperCase(),
      pathname: request.nextUrl.pathname,
      reason: check.reason,
      hasOrigin: request.headers.has("origin"),
      hasReferer: request.headers.has("referer"),
      secFetchSite: request.headers.get("sec-fetch-site") ?? null,
    });

    return NextResponse.json(
      { error: "Cross-origin request rejected" },
      {
        status: 403,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};
