import crypto from "node:crypto";
import { parseCanonicalIp } from "@/lib/client-ip";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import type { Prisma, UserRole, UserSession } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { prisma } from "@/lib/db";

export const SESSION_COOKIE_NAME = "sth_session";
export const OAUTH_STATE_COOKIE_NAME = "oauth_state";
export const IDLE_TIMEOUT_SECONDS = 5 * 60; // 300 seconds (5 minutes)
export const ROTATION_GRACE_WINDOW_MS = 10 * 1000; // 10 seconds

const MAX_SESSION_USER_AGENT_LENGTH = 256;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AuthDbClient = Prisma.TransactionClient | typeof prisma;

export interface SessionPayload {
  userId: string;
  sessionId: string;
  role: UserRole;
  email: string;
  hasAcceptedLatestTerms: boolean;
  profileCompleted?: boolean;
}

export interface CreateUserSessionInput {
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  ttlSeconds?: number;
}

export interface ValidatedDatabaseSession {
  session: UserSession;
  user: AuthenticatedUser;
  payload: SessionPayload;
}

export interface RefreshedDatabaseSession extends ValidatedDatabaseSession {
  token: string;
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

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

function sanitizeSessionIp(raw?: string | null): string | null {
  return parseCanonicalIp(raw);
}

function sanitizeSessionUserAgent(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_SESSION_USER_AGENT_LENGTH);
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
  if (!isValidUuid(payload.sessionId)) {
    throw new Error("signSessionToken requires a valid UUID sessionId");
  }

  return new SignJWT({
    role: payload.role,
    email: payload.email,
    hasAcceptedLatestTerms: payload.hasAcceptedLatestTerms,
    profileCompleted: Boolean(payload.profileCompleted),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setJti(payload.sessionId)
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
      !payload.sub.trim() ||
      !isValidUuid(payload.jti) ||
      typeof payload.role !== "string" ||
      !["USER", "BUYER", "ADMIN"].includes(payload.role) ||
      typeof payload.email !== "string" ||
      typeof payload.hasAcceptedLatestTerms !== "boolean"
    ) {
      return null;
    }

    return {
      userId: payload.sub,
      sessionId: payload.jti,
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

/**
 * Verifies the HS256 JWT signature and extracts `{ sessionId, userId }` even
 * if `exp` has elapsed. Used ONLY by logout and concurrent-rotation grace checks
 * so expired-cookie revocation cannot be forged and never grants authentication.
 */
export async function verifySignatureIgnoringExpiry(
  token: string
): Promise<{ sessionId: string; userId: string } | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecretBytes(), {
      algorithms: ["HS256"],
      currentDate: new Date(0),
    });

    if (
      typeof payload.sub !== "string" ||
      !payload.sub.trim() ||
      !isValidUuid(payload.jti)
    ) {
      return null;
    }

    return {
      sessionId: payload.jti,
      userId: payload.sub,
    };
  } catch {
    return null;
  }
}

/**
 * Creates a persistent UserSession record and signs a matching HS256 JWT
 * whose `jti` matches `UserSession.id`.
 */
export async function createUserSession(
  input: CreateUserSessionInput,
  client: AuthDbClient = prisma
): Promise<RefreshedDatabaseSession> {
  const user = await client.user.findUnique({
    where: { id: input.userId },
    select: AUTH_USER_SELECT,
  });

  if (!user) {
    throw new Error("Cannot create session for non-existent user");
  }
  if (user.isSuspended) {
    throw new Error("Cannot create session for suspended user");
  }

  const ttlSeconds =
    typeof input.ttlSeconds === "number" && input.ttlSeconds > 0
      ? Math.trunc(input.ttlSeconds)
      : IDLE_TIMEOUT_SECONDS;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
  const sessionId = crypto.randomUUID();

  const session = await client.userSession.create({
    data: {
      id: sessionId,
      userId: user.id,
      lastActiveAt: now,
      expiresAt,
      ipAddress: sanitizeSessionIp(input.ipAddress),
      userAgent: sanitizeSessionUserAgent(input.userAgent),
    },
  });

  const payload: SessionPayload = {
    userId: user.id,
    sessionId: session.id,
    role: user.role,
    email: user.email,
    hasAcceptedLatestTerms: user.hasAcceptedLatestTerms,
    profileCompleted: user.profileCompleted,
  };

  const token = await signSessionToken(payload);

  return {
    session,
    user,
    payload,
    token,
  };
}

/**
 * Validates a UserSession against PostgreSQL and returns live User claims.
 */
export async function validateDatabaseSession(
  params: { sessionId: string; userId: string },
  client: AuthDbClient = prisma
): Promise<ValidatedDatabaseSession | null> {
  if (!isValidUuid(params.sessionId)) {
    return null;
  }

  const record = await client.userSession.findUnique({
    where: { id: params.sessionId },
    include: {
      user: {
        select: AUTH_USER_SELECT,
      },
    },
  });

  if (!record || !record.user) {
    return null;
  }

  const now = Date.now();
  if (
    record.userId !== params.userId ||
    record.revokedAt !== null ||
    record.expiresAt.getTime() <= now ||
    record.user.isSuspended
  ) {
    return null;
  }

  const { user, ...session } = record;
  return {
    session,
    user,
    payload: {
      userId: user.id,
      sessionId: session.id,
      role: user.role,
      email: user.email,
      hasAcceptedLatestTerms: user.hasAcceptedLatestTerms,
      profileCompleted: user.profileCompleted,
    },
  };
}

/**
 * Strictly verifies a JWT requiring a valid UUID `jti` backed by an active,
 * non-revoked, non-expired UserSession and non-suspended User in PostgreSQL.
 */
export async function verifyDatabaseSessionToken(
  token: string,
  client: AuthDbClient = prisma
): Promise<ValidatedDatabaseSession | null> {
  const jwtPayload = await verifySessionToken(token);
  if (!jwtPayload || !jwtPayload.sessionId) {
    return null;
  }

  return validateDatabaseSession(
    {
      sessionId: jwtPayload.sessionId,
      userId: jwtPayload.userId,
    },
    client
  );
}

/**
 * Concurrency-safe sliding session refresh. Uses a conditional `updateMany`
 * (`revokedAt IS NULL`, `expiresAt > now`, `user.isSuspended = false`) so
 * revoked, expired, or suspended sessions are never modified or resurrected,
 * while preserving the same `jti` across concurrent refreshes.
 */
export async function refreshDatabaseSession(
  token: string,
  client: AuthDbClient = prisma
): Promise<RefreshedDatabaseSession | null> {
  const jwtPayload = await verifySessionToken(token);
  if (!jwtPayload || !jwtPayload.sessionId) {
    return null;
  }

  const now = new Date();
  const nextExpiresAt = new Date(now.getTime() + IDLE_TIMEOUT_SECONDS * 1000);

  const updated = await client.userSession.updateMany({
    where: {
      id: jwtPayload.sessionId,
      userId: jwtPayload.userId,
      revokedAt: null,
      expiresAt: { gt: now },
      user: { isSuspended: false },
    },
    data: {
      lastActiveAt: now,
      expiresAt: nextExpiresAt,
    },
  });

  if (updated.count !== 1) {
    return null;
  }

  const validated = await validateDatabaseSession(
    {
      sessionId: jwtPayload.sessionId,
      userId: jwtPayload.userId,
    },
    client
  );
  if (!validated) {
    return null;
  }

  const freshToken = await signSessionToken(validated.payload);
  return {
    ...validated,
    token: freshToken,
  };
}

/**
 * Idempotently revokes a single UserSession by ID without overwriting an
 * existing `revokedAt` timestamp.
 */
export async function revokeSession(
  sessionId: string,
  reason = "REVOKED",
  client: AuthDbClient = prisma
): Promise<{ revoked: boolean }> {
  if (!isValidUuid(sessionId)) {
    return { revoked: false };
  }

  const result = await client.userSession.updateMany({
    where: {
      id: sessionId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
      revokeReason: reason.slice(0, 120),
    },
  });

  return { revoked: result.count > 0 };
}

/**
 * Idempotently revokes a single UserSession only when both `sessionId` and
 * `userId` match. Never overwrites an existing `revokedAt` timestamp.
 */
export async function revokeOwnedSession(
  params: { sessionId: string; userId: string; reason?: string },
  client: AuthDbClient = prisma
): Promise<{ revoked: boolean }> {
  if (!isValidUuid(params.sessionId) || !params.userId.trim()) {
    return { revoked: false };
  }

  const reason = (params.reason ?? "REVOKED").slice(0, 120);
  const result = await client.userSession.updateMany({
    where: {
      id: params.sessionId,
      userId: params.userId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
      revokeReason: reason,
    },
  });

  return { revoked: result.count > 0 };
}

/**
 * Checks whether a signature-verified `(sessionId, userId)` was recently
 * revoked by session rotation (`SESSION_ROTATED_*`) AND has an active
 * replacement session for the same non-suspended user. Never grants auth.
 */
export async function wasRecentlyRotated(
  params: { sessionId: string; userId: string; graceMs?: number },
  client: AuthDbClient = prisma
): Promise<boolean> {
  if (!isValidUuid(params.sessionId) || !params.userId.trim()) {
    return false;
  }

  const graceMs =
    typeof params.graceMs === "number" && params.graceMs > 0
      ? params.graceMs
      : ROTATION_GRACE_WINDOW_MS;
  const now = new Date();
  const earliestRevokedAt = new Date(now.getTime() - graceMs);

  const rotated = await client.userSession.findFirst({
    where: {
      id: params.sessionId,
      userId: params.userId,
      revokedAt: { gte: earliestRevokedAt },
      revokeReason: { startsWith: "SESSION_ROTATED_" },
      user: { isSuspended: false },
    },
    select: { id: true },
  });

  if (!rotated) {
    return false;
  }

  const activeReplacement = await client.userSession.findFirst({
    where: {
      userId: params.userId,
      id: { not: params.sessionId },
      revokedAt: null,
      expiresAt: { gt: now },
      user: { isSuspended: false },
    },
    select: { id: true },
  });

  return activeReplacement !== null;
}

/**
 * Idempotently revokes all active sessions belonging strictly to `userId`.
 */
export async function revokeAllUserSessions(
  userId: string,
  reason = "ALL_SESSIONS_REVOKED",
  client: AuthDbClient = prisma
): Promise<{ revokedCount: number }> {
  if (!userId.trim()) {
    return { revokedCount: 0 };
  }

  const result = await client.userSession.updateMany({
    where: {
      userId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
      revokeReason: reason.slice(0, 120),
    },
  });

  return { revokedCount: result.count };
}

export async function getSessionCookieToken(): Promise<string | null> {
  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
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
  const token = await getSessionCookieToken();
  if (!token) {
    return null;
  }

  const jwtPayload = await verifySessionToken(token);
  if (!jwtPayload) {
    return null;
  }

  if (options?.refresh) {
    const refreshed = await refreshDatabaseSession(token);
    if (!refreshed) {
      return null;
    }
    await setSessionCookie(refreshed.token);
    return refreshed.payload;
  }

  const validated = await validateDatabaseSession({
    sessionId: jwtPayload.sessionId,
    userId: jwtPayload.userId,
  });
  return validated ? validated.payload : null;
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

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: AUTH_USER_SELECT,
  });

  if (!user || user.isSuspended) {
    return null;
  }

  return user;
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

  if (!user || user.isSuspended || user.role !== "ADMIN") {
    return {
      ok: false,
      status: 403,
      error: user?.isSuspended ? "Account is suspended" : "Admin access required",
    };
  }

  return { ok: true, user };
}
