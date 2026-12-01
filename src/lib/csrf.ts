import { getEnv } from "@/lib/env";

const SAFE_HTTP_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
]);

const MUTATING_HTTP_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

export type CsrfRejectionReason =
  | "UNTRUSTED_SEC_FETCH_SITE"
  | "NULL_ORIGIN"
  | "MALFORMED_ORIGIN"
  | "ORIGIN_WITH_CREDENTIALS"
  | "ORIGIN_WITH_PATH"
  | "NON_CANONICAL_ORIGIN"
  | "UNTRUSTED_ORIGIN"
  | "MALFORMED_REFERER"
  | "REFERER_WITH_CREDENTIALS"
  | "UNTRUSTED_REFERER"
  | "MISSING_ORIGIN_AND_REFERER"
  | "INVALID_APP_URL_CONFIG";

export type TrustedOriginResult =
  | { ok: true; via: "safe-method" | "origin" | "referer" | "sec-fetch-site" }
  | { ok: false; reason: CsrfRejectionReason };

export interface CsrfConfigOverride {
  appUrl?: string;
  nodeEnv?: string;
}

export function isSafeHttpMethod(method: string): boolean {
  return SAFE_HTTP_METHODS.has(method.trim().toUpperCase());
}

export function isStateChangingMethod(method: string): boolean {
  const normalized = method.trim().toUpperCase();
  return (
    MUTATING_HTTP_METHODS.has(normalized) || !SAFE_HTTP_METHODS.has(normalized)
  );
}

/**
 * Derives trusted origins strictly from validated application config (`NEXT_PUBLIC_APP_URL`).
 * Never reads `Host` or `X-Forwarded-Host` headers.
 */
export function getTrustedOrigins(override?: CsrfConfigOverride): Set<string> {
  let rawAppUrl: string | undefined;
  let nodeEnv: string | undefined;

  try {
    if (override?.appUrl !== undefined) {
      rawAppUrl = override.appUrl;
      nodeEnv = override.nodeEnv ?? process.env.NODE_ENV;
    } else {
      const env = getEnv();
      rawAppUrl = process.env.NEXT_PUBLIC_APP_URL ?? env.NEXT_PUBLIC_APP_URL;
      nodeEnv = override?.nodeEnv ?? process.env.NODE_ENV ?? env.NODE_ENV;
    }
  } catch {
    // Fail closed when application environment validation throws
    return new Set();
  }

  if (
    typeof rawAppUrl !== "string" ||
    !rawAppUrl ||
    rawAppUrl !== rawAppUrl.trim()
  ) {
    return new Set();
  }

  let canonicalUrl: URL;
  try {
    canonicalUrl = new URL(rawAppUrl);
  } catch {
    return new Set();
  }

  if (
    canonicalUrl.origin === "null" ||
    (canonicalUrl.protocol !== "http:" && canonicalUrl.protocol !== "https:")
  ) {
    return new Set();
  }

  const trusted = new Set<string>([canonicalUrl.origin]);

  // In non-production only, allow localhost <-> 127.0.0.1 loopback equivalence
  // strictly preserving the exact scheme and port of NEXT_PUBLIC_APP_URL.
  if (
    nodeEnv !== "production" &&
    LOOPBACK_HOSTS.has(canonicalUrl.hostname.toLowerCase())
  ) {
    const siblingHost =
      canonicalUrl.hostname.toLowerCase() === "localhost"
        ? "127.0.0.1"
        : "localhost";
    const portSuffix = canonicalUrl.port ? `:${canonicalUrl.port}` : "";
    trusted.add(`${canonicalUrl.protocol}//${siblingHost}${portSuffix}`);
  }

  return trusted;
}

function validateRawOriginHeader(
  rawOrigin: string,
  trustedOrigins: ReadonlySet<string>
):
  | { ok: true }
  | {
      ok: false;
      reason:
        | "NULL_ORIGIN"
        | "MALFORMED_ORIGIN"
        | "ORIGIN_WITH_CREDENTIALS"
        | "ORIGIN_WITH_PATH"
        | "NON_CANONICAL_ORIGIN"
        | "UNTRUSTED_ORIGIN";
    } {
  if (!rawOrigin || rawOrigin.toLowerCase() === "null") {
    return { ok: false, reason: "NULL_ORIGIN" };
  }

  if (rawOrigin !== rawOrigin.trim()) {
    return { ok: false, reason: "MALFORMED_ORIGIN" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return { ok: false, reason: "MALFORMED_ORIGIN" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "MALFORMED_ORIGIN" };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "ORIGIN_WITH_CREDENTIALS" };
  }

  if (
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    rawOrigin.endsWith("/")
  ) {
    return { ok: false, reason: "ORIGIN_WITH_PATH" };
  }

  if (rawOrigin !== parsed.origin) {
    return { ok: false, reason: "NON_CANONICAL_ORIGIN" };
  }

  if (!trustedOrigins.has(parsed.origin)) {
    return { ok: false, reason: "UNTRUSTED_ORIGIN" };
  }

  return { ok: true };
}

function validateRefererHeader(
  rawReferer: string,
  trustedOrigins: ReadonlySet<string>
):
  | { ok: true }
  | {
      ok: false;
      reason:
        | "MALFORMED_REFERER"
        | "REFERER_WITH_CREDENTIALS"
        | "UNTRUSTED_REFERER";
    } {
  const trimmed = rawReferer.trim();
  if (!trimmed) {
    return { ok: false, reason: "MALFORMED_REFERER" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "MALFORMED_REFERER" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "MALFORMED_REFERER" };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "REFERER_WITH_CREDENTIALS" };
  }

  if (!trustedOrigins.has(parsed.origin)) {
    return { ok: false, reason: "UNTRUSTED_REFERER" };
  }

  return { ok: true };
}

/**
 * Validates that a mutating HTTP request originates from the trusted app origin.
 */
export function validateTrustedOrigin(
  request: Pick<Request, "method" | "headers">,
  override?: CsrfConfigOverride
): TrustedOriginResult {
  if (!isStateChangingMethod(request.method)) {
    return { ok: true, via: "safe-method" };
  }

  const trustedOrigins = getTrustedOrigins(override);
  if (trustedOrigins.size === 0) {
    return { ok: false, reason: "INVALID_APP_URL_CONFIG" };
  }

  const rawSecFetchSite = request.headers.get("sec-fetch-site");
  const normalizedSecFetchSite =
    rawSecFetchSite !== null ? rawSecFetchSite.trim().toLowerCase() : null;

  if (normalizedSecFetchSite !== null && normalizedSecFetchSite !== "same-origin") {
    return { ok: false, reason: "UNTRUSTED_SEC_FETCH_SITE" };
  }

  const rawOrigin = request.headers.get("origin");
  if (rawOrigin !== null) {
    const originCheck = validateRawOriginHeader(rawOrigin, trustedOrigins);
    if (!originCheck.ok) {
      return originCheck;
    }
    return { ok: true, via: "origin" };
  }

  const rawReferer = request.headers.get("referer");
  if (rawReferer !== null) {
    const refererCheck = validateRefererHeader(rawReferer, trustedOrigins);
    if (!refererCheck.ok) {
      return refererCheck;
    }
    return { ok: true, via: "referer" };
  }

  if (normalizedSecFetchSite === "same-origin") {
    return { ok: true, via: "sec-fetch-site" };
  }

  return { ok: false, reason: "MISSING_ORIGIN_AND_REFERER" };
}
