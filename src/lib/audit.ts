import crypto from "node:crypto";
import { parseCanonicalIp } from "@/lib/client-ip";
import type { AuditLog, AuditOutcome, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

export type AuditClient = Prisma.TransactionClient | typeof prisma;

export const MAX_AUDIT_USER_AGENT_LENGTH = 256;
export const MAX_AUDIT_METADATA_DEPTH = 4;
export const MAX_AUDIT_METADATA_ARRAY_LENGTH = 25;
export const MAX_AUDIT_METADATA_BYTES = 4096;
export const MAX_AUDIT_STRING_LENGTH = 500;

const REQUEST_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{7,63}$/;

/**
 * Global allowlist of non-sensitive audit metadata fields.
 * Unknown keys are dropped before persisting to PostgreSQL.
 */
export const AUDIT_METADATA_ALLOWLIST: ReadonlySet<string> = new Set([
  "actionType",
  "attemptsRemaining",
  "bdtAmount",
  "decision",
  "details",
  "errorCode",
  "escrowTokens",
  "feeTokens",
  "hasImage",
  "method",
  "netTokens",
  "nextRole",
  "nextStatus",
  "originalBytes",
  "path",
  "platform",
  "previousRole",
  "previousStatus",
  "provider",
  "purpose",
  "reason",
  "refundedTokens",
  "retryAfterSeconds",
  "revokeReason",
  "revokedCount",
  "rewardTokens",
  "role",
  "sessionId",
  "source",
  "status",
  "statusCode",
  "termsVersion",
  "totalTasks",
  "truncated",
  "amountTokens",
]);

/**
 * Token-economy numeric counters allowed inside AUDIT_METADATA_ALLOWLIST,
 * permitted ONLY when their runtime value is a finite number.
 */
const NUMERIC_TOKEN_COUNT_KEYS: ReadonlySet<string> = new Set([
  "amountTokens",
  "escrowTokens",
  "feeTokens",
  "netTokens",
  "refundedTokens",
  "rewardTokens",
]);

const SENSITIVE_KEY_PATTERN =
  /pass(word|hash)?|secret|token|cookie|auth(orization)?|otp|codehash|bearer|session_?secret|private_?key|api_?key|smtp|credential|signature|access_token|refresh_token|id_token/i;

const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const DATA_BASE64_URI_PATTERN = /data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]{16,}/i;
const LONG_BASE64_PATTERN = /^[A-Za-z0-9+/=_-]{256,}$/;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/i;
const SESSION_COOKIE_PATTERN = /\b(?:sth_session|oauth_state)=[^;\s]+/i;
const DB_CREDENTIALS_URL_PATTERN = /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/i;
const PROVIDER_KEY_PATTERN =
  /\b(?:ya29\.[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|sk_(?:live|test)_[0-9A-Za-z]{16,}|ghp_[0-9A-Za-z]{20,})\b/;

export interface WriteAuditLogInput {
  actorUserId?: string | null;
  affectedUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  outcome: AuditOutcome;
  requestId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown> | null;
  allowedMetadataKeys?: ReadonlySet<string>;
}

export function generateRequestId(): string {
  return crypto.randomUUID();
}

/**
 * Validates a caller-supplied request ID and falls back to a fresh CSPRNG UUID
 * if the candidate is missing or contains invalid characters.
 */
export function resolveRequestId(candidate?: string | null): string {
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (REQUEST_ID_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return generateRequestId();
}

export function extractRequestIdFromHeaders(headers?: Headers | null): string {
  if (!headers) {
    return generateRequestId();
  }
  return resolveRequestId(headers.get("x-request-id"));
}

/**
 * Validates that an IP address string is syntactically valid IPv4 or IPv6.
 */
export function sanitizeIpAddress(raw?: string | null): string | null {
  return parseCanonicalIp(raw);
}

/**
 * Strips control characters and caps user-agent strings to a safe length.
 */
export function sanitizeUserAgent(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_AUDIT_USER_AGENT_LENGTH);
}

function isSensitiveValueString(value: string): boolean {
  if (DATA_BASE64_URI_PATTERN.test(value)) return true;
  if (LONG_BASE64_PATTERN.test(value.trim())) return true;
  if (JWT_PATTERN.test(value)) return true;
  if (BEARER_PATTERN.test(value)) return true;
  if (SESSION_COOKIE_PATTERN.test(value)) return true;
  if (DB_CREDENTIALS_URL_PATTERN.test(value)) return true;
  if (PROVIDER_KEY_PATTERN.test(value)) return true;
  return false;
}

function sanitizeAuditValue(
  value: unknown,
  depth: number,
  effectiveAllowlist: ReadonlySet<string>
): Prisma.InputJsonValue | null | undefined {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    if (isSensitiveValueString(value)) {
      return "[REDACTED]";
    }
    const cleaned = value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim();
    return cleaned.slice(0, MAX_AUDIT_STRING_LENGTH);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }

  if (depth >= MAX_AUDIT_METADATA_DEPTH) {
    return "[MAX_DEPTH_EXCEEDED]";
  }

  if (Array.isArray(value)) {
    const items: Array<Prisma.InputJsonValue | null> = [];
    const limit = Math.min(value.length, MAX_AUDIT_METADATA_ARRAY_LENGTH);
    for (let i = 0; i < limit; i++) {
      const sanitizedItem = sanitizeAuditValue(
        value[i],
        depth + 1,
        effectiveAllowlist
      );
      if (sanitizedItem !== undefined) {
        items.push(sanitizedItem);
      }
    }
    return items as Prisma.InputJsonValue;
  }

  if (typeof value === "object") {
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [key, rawChild] of Object.entries(
      value as Record<string, unknown>
    )) {
      if (!effectiveAllowlist.has(key)) {
        continue;
      }

      if (NUMERIC_TOKEN_COUNT_KEYS.has(key)) {
        if (typeof rawChild !== "number" || !Number.isFinite(rawChild)) {
          continue;
        }
      } else if (SENSITIVE_KEY_PATTERN.test(key)) {
        continue;
      }

      const sanitizedChild = sanitizeAuditValue(
        rawChild,
        depth + 1,
        effectiveAllowlist
      );
      if (sanitizedChild !== undefined) {
        out[key] = sanitizedChild;
      }
    }

    return Object.keys(out).length > 0
      ? (out as Prisma.InputJsonValue)
      : undefined;
  }

  return undefined;
}

/**
 * Sanitizes audit metadata using an explicit allowlist, recursive secret/base64
 * scrubbing, nesting depth bounds, and serialized byte-size capping.
 */
export function sanitizeAuditMetadata(
  metadata?: Record<string, unknown> | null,
  customAllowlist?: ReadonlySet<string>
): Prisma.InputJsonObject | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return undefined;
  }

  const effectiveAllowlist = customAllowlist
    ? new Set(
        [...customAllowlist].filter((key) => AUDIT_METADATA_ALLOWLIST.has(key))
      )
    : AUDIT_METADATA_ALLOWLIST;

  const sanitized = sanitizeAuditValue(metadata, 0, effectiveAllowlist);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return undefined;
  }

  const serializedBytes = Buffer.byteLength(
    JSON.stringify(sanitized),
    "utf8"
  );
  if (serializedBytes > MAX_AUDIT_METADATA_BYTES) {
    return {
      truncated: true,
      originalBytes: serializedBytes,
    };
  }

  return sanitized as Prisma.InputJsonObject;
}

function normalizeIdentifier(raw?: string | null, maxLength = 120): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLength);
}

/**
 * Writes a sanitized AuditLog entry using the supplied Prisma client or active
 * transaction client. Database errors propagate to callers so transactional writes
 * roll back atomically.
 */
export async function writeAuditLog(
  input: WriteAuditLogInput,
  client: AuditClient = prisma
): Promise<AuditLog> {
  const action = normalizeIdentifier(input.action, 120);
  const entityType = normalizeIdentifier(input.entityType, 80);

  if (!action) {
    throw new Error("AuditLog action must be a non-empty string");
  }
  if (!entityType) {
    throw new Error("AuditLog entityType must be a non-empty string");
  }

  const requestId = resolveRequestId(input.requestId);
  const metadata = sanitizeAuditMetadata(
    input.metadata,
    input.allowedMetadataKeys
  );

  return client.auditLog.create({
    data: {
      actorUserId: normalizeIdentifier(input.actorUserId, 128),
      affectedUserId: normalizeIdentifier(input.affectedUserId, 128),
      action,
      entityType,
      entityId: normalizeIdentifier(input.entityId, 128),
      outcome: input.outcome,
      requestId,
      ipAddress: sanitizeIpAddress(input.ipAddress),
      userAgent: sanitizeUserAgent(input.userAgent),
      ...(metadata !== undefined ? { metadata } : {}),
    },
  });
}

/**
 * Explicit best-effort wrapper for non-transactional audit events (such as rejected
 * login/auth denials) where an audit storage error should not mask the HTTP denial.
 */
export async function tryWriteAuditLog(
  input: WriteAuditLogInput,
  client: AuditClient = prisma
): Promise<
  { ok: true; record: AuditLog } | { ok: false; errorCode: string }
> {
  try {
    const record = await writeAuditLog(input, client);
    return { ok: true, record };
  } catch (error) {
    const errorCode =
      error instanceof Error ? error.name : "AUDIT_WRITE_FAILED";
    console.error("Best-effort audit log write failed:", {
      action: input.action,
      entityType: input.entityType,
      errorCode,
    });
    return { ok: false, errorCode };
  }
}
