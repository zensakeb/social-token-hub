import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { profileUpdateSchema } from "@/lib/validation";

export async function PATCH(request: NextRequest) {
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

    const body = await request.json().catch(() => null);
    const parsed = profileUpdateSchema.safeParse(body);
    if (!parsed.success) {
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

    const { displayName, avatarUrl, bkashNumber, socialHandles } = parsed.data;
    const cleanedHandles = Object.fromEntries(
      Object.entries(socialHandles).filter(([, value]) => Boolean(value))
    ) as Prisma.InputJsonValue;

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        displayName,
        avatarUrl: avatarUrl ?? user.avatarUrl,
        bkashNumber,
        socialHandles: cleanedHandles,
      },
      select: {
        id: true,
        email: true,
        name: true,
        displayName: true,
        avatarUrl: true,
        phone: true,
        bkashNumber: true,
        socialHandles: true,
        role: true,
        availableTokens: true,
        profileCompleted: true,
        hasAcceptedLatestTerms: true,
        isSuspended: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ user: updated }, { status: 200 });
  } catch (error) {
    console.error("Update profile error:", error);
    return NextResponse.json(
      { error: "Failed to update profile" },
      { status: 500 }
    );
  }
}
