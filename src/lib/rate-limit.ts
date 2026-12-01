import { createHmac, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  extractRateLimitIpBucket,
  extractTrustedAuditIp,
} from "@/lib/client-ip";

export { extractRateLimitIpBucket, extractTrustedAuditIp };

const DEFAULT_REDIS_TIMEOUT_MS = 2500;
const DEV_ONLY_FALLBACK_PEPPER =
  "dev-only-rate-limit-pepper-never-used-in-production";

export interface SlidingRateLimitRule {
  mode: "sliding";
  scope: string;
  identifier: string;
  limit: number;
  windowMs: number;
  write?: boolean;
}

export interface ProgressiveRateLimitRule {
  mode: "progressive";
  scope: string;
  identifier: string;
  windowMs: number;
  hardCeilingCount: number;
  softThreshold: number;
  baseCooldownMs: number;
  maxCooldownMs: number;
  write?: boolean;
}

export type RateLimitRule = SlidingRateLimitRule | ProgressiveRateLimitRule;

export interface EnforceRateLimitOptions {
  rules: RateLimitRule[];
  onBackendError?: "fail-closed" | "fail-open";
}

export type EnforceRateLimitResult =
  | { status: "allowed"; remaining: number }
  | { status: "limited"; retryAfterSeconds: number; blockedScope: string }
  | { status: "unavailable"; reason: "RATE_LIMIT_UNAVAILABLE" };

/**
 * Atomic multi-key sliding-window + progressive-cooldown Lua script.
 * - Uses Redis server TIME (never app server clock).
 * - Phase 1 is strictly read-only (ZCOUNT, ZRANGEBYSCORE, ZREVRANGEBYSCORE).
 * - Rejections exit before Phase 2, leaving all keys and TTLs untouched.
 * - Phase 2 cleans expired members and inserts unique same-ms nonced members.
 */
export const MULTI_POLICY_LUA = `
local requestNonce = ARGV[1]
local numRules = tonumber(ARGV[2])
local t = redis.call("TIME")
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

local blocked = false
local blockedIndex = 0
local maxRetryAfter = 0

for i = 1, numRules do
  local base = 3 + (i - 1) * 8
  local mode = ARGV[base]
  local windowMs = tonumber(ARGV[base + 2])
  local limit = tonumber(ARGV[base + 3])
  local softThreshold = tonumber(ARGV[base + 4])
  local baseCooldownMs = tonumber(ARGV[base + 5])
  local maxCooldownMs = tonumber(ARGV[base + 6])

  local key = KEYS[i]
  local windowStart = nowMs - windowMs
  local cutoff = "(" .. string.format("%.0f", windowStart)
  local count = redis.call("ZCOUNT", key, cutoff, "+inf")

  if mode == "sliding" then
    if count >= limit then
      local oldest = redis.call("ZRANGEBYSCORE", key, cutoff, "+inf", "WITHSCORES", "LIMIT", 0, 1)
      local waitSec = 1
      if oldest and oldest[2] then
        local waitMs = (tonumber(oldest[2]) + windowMs) - nowMs
        waitSec = math.max(1, math.ceil(waitMs / 1000))
      end
      if not blocked then
        blocked = true
        blockedIndex = i
      end
      if waitSec > maxRetryAfter then
        maxRetryAfter = waitSec
      end
    end
  elseif mode == "progressive" then
    if count >= limit then
      local oldest = redis.call("ZRANGEBYSCORE", key, cutoff, "+inf", "WITHSCORES", "LIMIT", 0, 1)
      local waitSec = 1
      if oldest and oldest[2] then
        local waitMs = (tonumber(oldest[2]) + windowMs) - nowMs
        waitSec = math.max(1, math.ceil(waitMs / 1000))
      end
      if not blocked then
        blocked = true
        blockedIndex = i
      end
      if waitSec > maxRetryAfter then
        maxRetryAfter = waitSec
      end
    elseif count > softThreshold then
      local newest = redis.call("ZREVRANGEBYSCORE", key, "+inf", cutoff, "WITHSCORES", "LIMIT", 0, 1)
      if newest and newest[2] then
        local exponent = math.min(20, count - (softThreshold + 1))
        local cooldownMs = math.min(maxCooldownMs, baseCooldownMs * (2 ^ exponent))
        local newestScore = tonumber(newest[2])
        local unlockAtMs = newestScore + cooldownMs
        if nowMs < unlockAtMs then
          local waitSec = math.max(1, math.ceil((unlockAtMs - nowMs) / 1000))
          if not blocked then
            blocked = true
            blockedIndex = i
          end
          if waitSec > maxRetryAfter then
            maxRetryAfter = waitSec
          end
        end
      end
    end
  end
end

if blocked then
  return {0, blockedIndex, maxRetryAfter, 0}
end

local postMinRemaining = -1
local nowScoreStr = string.format("%.0f", nowMs)

for i = 1, numRules do
  local base = 3 + (i - 1) * 8
  local mode = ARGV[base]
  local writeFlag = ARGV[base + 1]
  local windowMs = tonumber(ARGV[base + 2])
  local limit = tonumber(ARGV[base + 3])

  if writeFlag == "1" then
    local key = KEYS[i]
    local windowStartStr = string.format("%.0f", nowMs - windowMs)
    redis.call("ZREMRANGEBYSCORE", key, "-inf", windowStartStr)
    local member = nowScoreStr .. ":" .. requestNonce .. ":" .. tostring(i)
    redis.call("ZADD", key, nowScoreStr, member)
    local curPttl = redis.call("PTTL", key)
    if curPttl < windowMs then
      redis.call("PEXPIRE", key, windowMs)
    end
    if mode == "sliding" then
      local afterCount = redis.call("ZCARD", key)
      local rem = math.max(0, limit - afterCount)
      if postMinRemaining == -1 or rem < postMinRemaining then
        postMinRemaining = rem
      end
    end
  end
end

if postMinRemaining == -1 then
  postMinRemaining = 0
end

return {1, 0, 0, postMinRemaining}
`.trim();

function getPepperForCurrentEnv(): string | null {
  const configured = process.env.RATE_LIMIT_KEY_PEPPER;
  if (process.env.NODE_ENV === "production") {
    if (
      !configured ||
      configured.length < 32 ||
      configured === process.env.JWT_SECRET
    ) {
      return null;
    }
    return configured;
  }
  return configured && configured.trim().length > 0
    ? configured
    : DEV_ONLY_FALLBACK_PEPPER;
}

const MAX_SCOPE_LENGTH = 64;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_RATE_LIMIT_RULES = 10;

function validateRateLimitRules(rules: RateLimitRule[]): void {
  if (!Array.isArray(rules)) {
    throw new TypeError("Rate-limit rules must be an array");
  }
  if (rules.length > MAX_RATE_LIMIT_RULES) {
    throw new RangeError(
      `Rate-limit rules array must not exceed ${MAX_RATE_LIMIT_RULES} entries`
    );
  }

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || typeof rule !== "object") {
      throw new TypeError(`Rate-limit rule at index ${i} must be an object`);
    }
    if (typeof rule.scope !== "string") {
      throw new Error(`Rate-limit rule at index ${i} must have a string scope`);
    }
    const trimmedScopeLength = rule.scope.trim().length;
    if (trimmedScopeLength === 0 || trimmedScopeLength > MAX_SCOPE_LENGTH) {
      throw new RangeError(
        `Rate-limit rule at index ${i} scope must have trimmed length 1-${MAX_SCOPE_LENGTH}`
      );
    }
    if (typeof rule.identifier !== "string") {
      throw new Error(
        `Rate-limit rule at index ${i} must have a string identifier`
      );
    }
    const trimmedIdentifierLength = rule.identifier.trim().length;
    if (
      trimmedIdentifierLength === 0 ||
      trimmedIdentifierLength > MAX_IDENTIFIER_LENGTH
    ) {
      throw new RangeError(
        `Rate-limit rule at index ${i} identifier must have trimmed length 1-${MAX_IDENTIFIER_LENGTH}`
      );
    }
    if (rule.write !== undefined && typeof rule.write !== "boolean") {
      throw new TypeError(
        `Rate-limit rule at index ${i} has non-boolean write flag`
      );
    }
    if (!Number.isSafeInteger(rule.windowMs) || rule.windowMs <= 0) {
      throw new RangeError(
        `Rate-limit rule at index ${i} must have a positive integer windowMs`
      );
    }

    if (rule.mode === "sliding") {
      if (!Number.isSafeInteger(rule.limit) || rule.limit <= 0) {
        throw new RangeError(
          `Sliding rate-limit rule at index ${i} must have a positive integer limit`
        );
      }
    } else if (rule.mode === "progressive") {
      if (
        !Number.isSafeInteger(rule.hardCeilingCount) ||
        rule.hardCeilingCount <= 0
      ) {
        throw new RangeError(
          `Progressive rate-limit rule at index ${i} must have a positive integer hardCeilingCount`
        );
      }
      if (
        !Number.isSafeInteger(rule.softThreshold) ||
        rule.softThreshold < 0 ||
        rule.softThreshold > rule.hardCeilingCount
      ) {
        throw new RangeError(
          `Progressive rate-limit rule at index ${i} must have softThreshold in [0, hardCeilingCount]`
        );
      }
      if (
        !Number.isSafeInteger(rule.baseCooldownMs) ||
        rule.baseCooldownMs <= 0
      ) {
        throw new RangeError(
          `Progressive rate-limit rule at index ${i} must have a positive integer baseCooldownMs`
        );
      }
      if (
        !Number.isSafeInteger(rule.maxCooldownMs) ||
        rule.maxCooldownMs < rule.baseCooldownMs
      ) {
        throw new RangeError(
          `Progressive rate-limit rule at index ${i} must have maxCooldownMs >= baseCooldownMs`
        );
      }
    } else {
      throw new TypeError(
        `Rate-limit rule at index ${i} has unsupported mode`
      );
    }
  }
}

/**
 * Derives an opaque domain-separated HMAC-SHA256 Redis key.
 * Raw IPs, user IDs, and phone numbers never leave this process.
 */
export function deriveRateLimitKey(
  scope: string,
  identifier: string,
  pepperOverride?: string
): string {
  const pepper = pepperOverride ?? getPepperForCurrentEnv();
  if (!pepper) {
    throw new Error("RATE_LIMIT_KEY_PEPPER is required in production");
  }
  const digest = createHmac("sha256", pepper)
    .update(`backstage:rl:v1:${scope}:${identifier}`)
    .digest("hex");
  return `rl:v1:${scope}:${digest}`;
}

interface UpstashRestConfig {
  url: string;
  token: string;
}

function getUpstashRestConfig(): UpstashRestConfig | null {
  const rawUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const rawToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!rawUrl || !rawToken) {
    return null;
  }
  return {
    url: rawUrl.replace(/\/+$/, ""),
    token: rawToken,
  };
}

async function executeUpstashCommand<T>(
  config: UpstashRestConfig,
  command: (string | number)[]
): Promise<T> {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
    signal: AbortSignal.timeout(DEFAULT_REDIS_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Redis REST HTTP ${response.status}`);
  }

  const payload = (await response.json()) as {
    result?: T;
    error?: string;
  };
  if (payload && typeof payload.error === "string" && payload.error.length > 0) {
    throw new Error(`Redis REST command error: ${payload.error}`);
  }
  if (!payload || !("result" in payload)) {
    throw new Error("Redis REST malformed response");
  }
  return payload.result as T;
}

// ============================================================================
// Development/Test-only atomic in-memory mirror (never used in production)
// ============================================================================

interface DevRateLimitEntry {
  timestamps: number[];
  expiresAt: number;
}

const globalForDevRateLimit = globalThis as unknown as {
  devRateLimitStore?: Map<string, DevRateLimitEntry>;
  lastDevRateLimitPrune?: number;
};

function getDevStore(): Map<string, DevRateLimitEntry> {
  if (!globalForDevRateLimit.devRateLimitStore) {
    globalForDevRateLimit.devRateLimitStore = new Map();
  }
  return globalForDevRateLimit.devRateLimitStore;
}

function pruneDevStore(store: Map<string, DevRateLimitEntry>, nowMs: number) {
  const lastPrune = globalForDevRateLimit.lastDevRateLimitPrune ?? 0;
  if (nowMs - lastPrune < 60_000 && store.size < 1000) {
    return;
  }
  globalForDevRateLimit.lastDevRateLimitPrune = nowMs;
  for (const [k, entry] of store.entries()) {
    if (entry.expiresAt <= nowMs) {
      store.delete(k);
    }
  }
}

export function resetInMemoryRateLimitsForTests(): void {
  globalForDevRateLimit.devRateLimitStore?.clear();
  globalForDevRateLimit.lastDevRateLimitPrune = 0;
}

function enforceInMemoryRules(
  rules: RateLimitRule[],
  derivedKeys: string[]
): EnforceRateLimitResult {
  const nowMs = Date.now();
  const store = getDevStore();
  pruneDevStore(store, nowMs);

  let blocked = false;
  let blockedScope = "";
  let maxRetryAfter = 0;

  // Phase 1: strictly read-only evaluation
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    const key = derivedKeys[i];
    const windowStart = nowMs - rule.windowMs;
    const entry = store.get(key);
    const active = entry
      ? entry.timestamps.filter((ts) => ts > windowStart)
      : [];
    const count = active.length;

    if (rule.mode === "sliding") {
      if (count >= rule.limit) {
        const oldest = active[0] ?? nowMs;
        const waitSec = Math.max(
          1,
          Math.ceil((oldest + rule.windowMs - nowMs) / 1000)
        );
        if (!blocked) {
          blocked = true;
          blockedScope = rule.scope;
        }
        maxRetryAfter = Math.max(maxRetryAfter, waitSec);
      }
    } else {
      if (count >= rule.hardCeilingCount) {
        const oldest = active[0] ?? nowMs;
        const waitSec = Math.max(
          1,
          Math.ceil((oldest + rule.windowMs - nowMs) / 1000)
        );
        if (!blocked) {
          blocked = true;
          blockedScope = rule.scope;
        }
        maxRetryAfter = Math.max(maxRetryAfter, waitSec);
      } else if (count > rule.softThreshold) {
        const newest = active[active.length - 1];
        if (newest !== undefined) {
          const exponent = Math.min(20, count - (rule.softThreshold + 1));
          const cooldownMs = Math.min(
            rule.maxCooldownMs,
            rule.baseCooldownMs * 2 ** exponent
          );
          const unlockAt = newest + cooldownMs;
          if (nowMs < unlockAt) {
            const waitSec = Math.max(1, Math.ceil((unlockAt - nowMs) / 1000));
            if (!blocked) {
              blocked = true;
              blockedScope = rule.scope;
            }
            maxRetryAfter = Math.max(maxRetryAfter, waitSec);
          }
        }
      }
    }
  }

  if (blocked) {
    return {
      status: "limited",
      retryAfterSeconds: maxRetryAfter,
      blockedScope,
    };
  }

  // Phase 2: atomic commit for write rules
  let postMinRemaining = -1;
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (rule.write === false) continue;

    const key = derivedKeys[i];
    const windowStart = nowMs - rule.windowMs;
    const existing = store.get(key);
    const active = existing
      ? existing.timestamps.filter((ts) => ts > windowStart)
      : [];
    active.push(nowMs);
    const nextExpiry = Math.max(existing?.expiresAt ?? 0, nowMs + rule.windowMs);
    store.set(key, {
      timestamps: active,
      expiresAt: nextExpiry,
    });

    if (rule.mode === "sliding") {
      const rem = Math.max(0, rule.limit - active.length);
      if (postMinRemaining === -1 || rem < postMinRemaining) {
        postMinRemaining = rem;
      }
    }
  }

  return {
    status: "allowed",
    remaining: postMinRemaining === -1 ? 0 : postMinRemaining,
  };
}

function handleBackendFailure(
  onBackendError: "fail-closed" | "fail-open",
  error: unknown
): EnforceRateLimitResult {
  const message =
    error instanceof Error ? error.message : "Unknown rate-limit backend error";
  console.error("Distributed rate limit backend failure:", message);
  if (onBackendError === "fail-open") {
    return { status: "allowed", remaining: 0 };
  }
  return { status: "unavailable", reason: "RATE_LIMIT_UNAVAILABLE" };
}

/**
 * Enforces an ordered set of distributed rate-limit rules atomically.
 * - Production MUST use Upstash Redis REST + RATE_LIMIT_KEY_PEPPER (never falls back to memory).
 * - Development/test without UPSTASH_REDIS_REST_URL uses the local in-memory mirror.
 */
export async function enforceRateLimit({
  rules,
  onBackendError = "fail-closed",
}: EnforceRateLimitOptions): Promise<EnforceRateLimitResult> {
  validateRateLimitRules(rules);

  if (rules.length === 0) {
    return { status: "allowed", remaining: 0 };
  }

  const isProd = process.env.NODE_ENV === "production";
  const pepper = getPepperForCurrentEnv();
  if (!pepper) {
    return handleBackendFailure(
      onBackendError,
      new Error("Invalid or unconfigured RATE_LIMIT_KEY_PEPPER in production")
    );
  }

  const derivedKeys = rules.map((rule) =>
    deriveRateLimitKey(rule.scope, rule.identifier, pepper)
  );

  const restConfig = getUpstashRestConfig();
  if (!restConfig) {
    if (isProd) {
      return handleBackendFailure(
        onBackendError,
        new Error("UPSTASH_REDIS_REST_URL / TOKEN unconfigured in production")
      );
    }
    return enforceInMemoryRules(rules, derivedKeys);
  }

  const requestNonce = randomUUID();
  const evalArgs: (string | number)[] = [
    "EVAL",
    MULTI_POLICY_LUA,
    rules.length,
    ...derivedKeys,
    requestNonce,
    String(rules.length),
  ];

  for (const rule of rules) {
    const writeFlag = rule.write === false ? "0" : "1";
    if (rule.mode === "sliding") {
      evalArgs.push(
        "sliding",
        writeFlag,
        String(rule.windowMs),
        String(rule.limit),
        "0",
        "0",
        "0",
        "0"
      );
    } else {
      evalArgs.push(
        "progressive",
        writeFlag,
        String(rule.windowMs),
        String(rule.hardCeilingCount),
        String(rule.softThreshold),
        String(rule.baseCooldownMs),
        String(rule.maxCooldownMs),
        "0"
      );
    }
  }

  try {
    const rawResult = await executeUpstashCommand<unknown>(
      restConfig,
      evalArgs
    );
    if (!Array.isArray(rawResult) || rawResult.length < 4) {
      throw new Error("Unexpected Lua return shape");
    }
    const allowedFlag = Number(rawResult[0]);
    const blockedIndex = Number(rawResult[1]);
    const retryAfter = Number(rawResult[2]);
    const remaining = Number(rawResult[3]);

    if (
      !Number.isFinite(allowedFlag) ||
      !Number.isFinite(blockedIndex) ||
      !Number.isFinite(retryAfter) ||
      !Number.isFinite(remaining)
    ) {
      throw new Error("Non-numeric Lua return elements");
    }

    if (allowedFlag === 0) {
      const blockedRule = rules[Math.max(0, blockedIndex - 1)];
      return {
        status: "limited",
        retryAfterSeconds: Math.max(1, Math.trunc(retryAfter)),
        blockedScope: blockedRule?.scope ?? "unknown",
      };
    }

    return {
      status: "allowed",
      remaining: Math.max(0, Math.trunc(remaining)),
    };
  } catch (error) {
    return handleBackendFailure(onBackendError, error);
  }
}

/**
 * Best-effort cleanup of a single derived rate-limit bucket (e.g. clearing
 * accumulated login failure history only after verified correct-password auth).
 */
export async function clearRateLimitKey(
  scope: string,
  identifier: string
): Promise<void> {
  const pepper = getPepperForCurrentEnv();
  if (!pepper) {
    return;
  }
  const key = deriveRateLimitKey(scope, identifier, pepper);
  const restConfig = getUpstashRestConfig();
  if (!restConfig) {
    if (process.env.NODE_ENV !== "production") {
      getDevStore().delete(key);
    }
    return;
  }
  try {
    await executeUpstashCommand<number>(restConfig, ["DEL", key]);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown rate-limit DEL error";
    console.error("Failed to clear rate-limit key:", message);
  }
}

export function rateLimitExceededResponse(
  retryAfterSeconds: number,
  actionLabel?: string
): NextResponse {
  const scope = actionLabel ? ` for ${actionLabel}` : "";
  return NextResponse.json(
    {
      error: `Too many requests${scope}. Please retry in ${retryAfterSeconds} seconds.`,
      retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfterSeconds),
        "Cache-Control": "no-store",
      },
    }
  );
}

export function rateLimitUnavailableResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        "Rate limiting service is temporarily unavailable. Please try again shortly.",
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}

// ============================================================================
// Temporary Phase 4A compatibility shim for untouched Phase 4B callers ONLY.
// Remove after Phase 4B migrates withdrawals and tasks/complete to enforceRateLimit.
// ============================================================================

export interface RateLimitOptions {
  key: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * @deprecated Retained temporarily in Phase 4A strictly so untouched Phase 4B
 * financial routes (`withdrawals`, `tasks/complete`) compile without modification.
 */
export function checkRateLimit({
  key,
  limit,
  windowMs,
}: RateLimitOptions): RateLimitResult {
  const now = Date.now();
  const store = getDevStore();
  pruneDevStore(store, now);

  const windowStart = now - windowMs;
  const existing = store.get(key);
  const activeTimestamps = existing
    ? existing.timestamps.filter((ts) => ts > windowStart)
    : [];

  if (activeTimestamps.length >= limit) {
    const oldest = activeTimestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + windowMs - now) / 1000)
    );
    store.set(key, {
      timestamps: activeTimestamps,
      expiresAt: oldest + windowMs,
    });
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  activeTimestamps.push(now);
  store.set(key, {
    timestamps: activeTimestamps,
    expiresAt: now + windowMs,
  });

  return {
    allowed: true,
    remaining: Math.max(0, limit - activeTimestamps.length),
    retryAfterSeconds: 0,
  };
}
