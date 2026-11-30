import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { UnsafePreviewUrlError, fetchLinkPreview } from "@/lib/preview";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { previewCampaignUrlSchema } from "@/lib/validation";

const PREVIEW_RATE_LIMIT = 30;
const PREVIEW_WINDOW_MS = 60 * 1000;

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

    const rateLimit = checkRateLimit({
      key: `campaign_preview:user:${user.id}`,
      limit: PREVIEW_RATE_LIMIT,
      windowMs: PREVIEW_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(
        rateLimit.retryAfterSeconds,
        "link previews"
      );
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
        { status: 400 }
      );
    }

    const preview = await fetchLinkPreview(parsed.data.url);
    return NextResponse.json(preview, { status: 200 });
  } catch (error) {
    if (error instanceof UnsafePreviewUrlError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Campaign link preview error:", error);
    return NextResponse.json(
      { error: "Failed to generate link preview" },
      { status: 500 }
    );
  }
}
