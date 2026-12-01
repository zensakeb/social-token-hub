import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { UnsafePreviewUrlError, fetchLinkPreview } from "@/lib/preview";
import {
  enforceRateLimit,
  extractRateLimitIpBucket,
  rateLimitExceededResponse,
  rateLimitUnavailableResponse,
} from "@/lib/rate-limit";
import { requireJsonContentType } from "@/lib/request-content-type";
import { previewCampaignUrlSchema } from "@/lib/validation";

const PREVIEW_USER_LIMIT = 30;
const PREVIEW_IP_LIMIT = 90;
const PREVIEW_WINDOW_MS = 60 * 1000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function POST(request: NextRequest) {
  try {
    const user = await getCurrentUser({ refresh: true });
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    if (user.isSuspended) {
      return NextResponse.json(
        { error: "Account is suspended" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) {
      return contentTypeError;
    }

    const body = await request.json().catch(() => null);
    const parsed = previewCampaignUrlSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Must be a valid https:// post or profile URL",
        },
        {
          status: 400,
          headers: NO_STORE_HEADERS,
        }
      );
    }

    const ipBucket = extractRateLimitIpBucket(request);
    if (!ipBucket) {
      return rateLimitUnavailableResponse();
    }

    const rateLimit = await enforceRateLimit({
      rules: [
        {
          mode: "sliding",
          scope: "campaign_preview:user",
          identifier: user.id,
          limit: PREVIEW_USER_LIMIT,
          windowMs: PREVIEW_WINDOW_MS,
        },
        {
          mode: "sliding",
          scope: "campaign_preview:ip",
          identifier: ipBucket,
          limit: PREVIEW_IP_LIMIT,
          windowMs: PREVIEW_WINDOW_MS,
        },
      ],
      onBackendError: "fail-closed",
    });

    if (rateLimit.status === "unavailable") {
      return rateLimitUnavailableResponse();
    }
    if (rateLimit.status === "limited") {
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "link previews"
      );
    }

    const preview = await fetchLinkPreview(parsed.data.url);
    return NextResponse.json(preview, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    if (error instanceof UnsafePreviewUrlError) {
      return NextResponse.json(
        { error: error.message },
        {
          status: 400,
          headers: NO_STORE_HEADERS,
        }
      );
    }
    console.error("Campaign link preview error:", error);
    return NextResponse.json(
      { error: "Failed to generate link preview" },
      {
        status: 500,
        headers: NO_STORE_HEADERS,
      }
    );
  }
}
