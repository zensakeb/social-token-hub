import { NextResponse } from "next/server";

interface RateLimitStoreEntry {
  timestamps: number[];
  expiresAt: number;
}

const globalForRateLimit = globalThis as unknown as {
  rateLimitStore?: Map<string, RateLimitStoreEntry>;
  lastRateLimitPrune?: number;
};

function getStore(): Map<string, RateLimitStoreEntry> {
  if (!globalForRateLimit.rateLimitStore) {
    globalForRateLimit.rateLimitStore = new Map();
  }
  return globalForRateLimit.rateLimitStore;
}

function pruneExpiredEntries(store: Map<string, RateLimitStoreEntry>, now: number) {
  const lastPrune = globalForRateLimit.lastRateLimitPrune ?? 0;
  if (now - lastPrune < 60_000 && store.size < 1000) {
    return;
  }
  globalForRateLimit.lastRateLimitPrune = now;
  for (const [key, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(key);
    }
  }
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "127.0.0.1";
}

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
 * In-memory sliding-window rate limiter keyed by IP and/or userId.
 */
export function checkRateLimit({
  key,
  limit,
  windowMs,
}: RateLimitOptions): RateLimitResult {
  const now = Date.now();
  const store = getStore();
  pruneExpiredEntries(store, now);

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
      },
    }
  );
}
