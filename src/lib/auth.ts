import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import type { Prisma, UserRole } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { prisma } from "@/lib/db";

export const SESSION_COOKIE_NAME = "sth_session";
export const OAUTH_STATE_COOKIE_NAME = "oauth_state";
export const IDLE_TIMEOUT_SECONDS = 5 * 60; // 300 seconds (5 minutes)

export interface SessionPayload {
  userId: string;
  role: UserRole;
  email: string;
  hasAcceptedLatestTerms: boolean;
  profileCompleted?: boolean;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  phone: string | null;
  bkashNumber: string | null;
  socialHandles: Prisma.JsonValue | null;
  role: UserRole;
  availableTokens: number;
  profileCompleted: boolean;
  hasAcceptedLatestTerms: boolean;
  isSuspended: boolean;
  createdAt: Date;
}

const AUTH_USER_SELECT = {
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
} satisfies Prisma.UserSelect;

function getJwtSecretBytes(): Uint8Array {
  return new TextEncoder().encode(getEnv().JWT_SECRET);
}

export function shouldUseSecureCookie(): boolean {
  const env = getEnv();
  if (env.COOKIE_SECURE !== undefined) {
    return env.COOKIE_SECURE;
  }
  return env.NODE_ENV === "production";
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(
  password: string,
  passwordHash: string
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function signSessionToken(
  payload: SessionPayload
): Promise<string> {
  return new SignJWT({
    role: payload.role,
    email: payload.email,
    hasAcceptedLatestTerms: payload.hasAcceptedLatestTerms,
    profileCompleted: Boolean(payload.profileCompleted),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(getJwtSecretBytes());
}

export async function verifySessionToken(
  token: string
): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecretBytes(), {
      algorithms: ["HS256"],
    });

    if (
      typeof payload.exp !== "number" ||
      payload.exp * 1000 <= Date.now() ||
      typeof payload.sub !== "string" ||
      typeof payload.role !== "string" ||
      !["USER", "BUYER", "ADMIN"].includes(payload.role) ||
      typeof payload.email !== "string" ||
      typeof payload.hasAcceptedLatestTerms !== "boolean"
    ) {
      return null;
    }

    return {
      userId: payload.sub,
      role: payload.role as UserRole,
      email: payload.email,
      hasAcceptedLatestTerms: payload.hasAcceptedLatestTerms,
      profileCompleted:
        typeof payload.profileCompleted === "boolean"
          ? payload.profileCompleted
          : false,
    };
  } catch {
    return null;
  }
}

export async function setSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(),
    sameSite: "lax",
    path: "/",
    maxAge: IDLE_TIMEOUT_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export async function getSession(options?: {
  refresh?: boolean;
}): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }
  const session = await verifySessionToken(token);
  if (!session) {
    return null;
  }
  if (options?.refresh) {
    const freshToken = await signSessionToken(session);
    await setSessionCookie(freshToken);
  }
  return session;
}

export async function refreshSessionIfActive(): Promise<SessionPayload | null> {
  return getSession({ refresh: true });
}

export async function getCurrentUser(options?: {
  refresh?: boolean;
}): Promise<AuthenticatedUser | null> {
  const session = await getSession(options);
  if (!session) {
    return null;
  }

  return prisma.user.findUnique({
    where: { id: session.userId },
    select: AUTH_USER_SELECT,
  });
}

export async function requireAdminUser(): Promise<
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; status: 401 | 403; error: string }
> {
  const session = await getSession({ refresh: true });
  if (!session) {
    return { ok: false, status: 401, error: "Authentication required" };
  }

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: AUTH_USER_SELECT,
  });

  if (!user || user.role !== "ADMIN") {
    return { ok: false, status: 403, error: "Admin access required" };
  }

  return { ok: true, user };
}
