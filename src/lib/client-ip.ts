import { isIP } from "node:net";

export type ConfiguredProxyMode = "auto" | "vercel" | "dev-headers";
export type ResolvedProxyMode = "vercel" | "dev-headers" | "unverified";

export interface TrustedProxyEnvInput {
  NODE_ENV?: string;
  VERCEL?: string;
  RATE_LIMIT_TRUSTED_PROXY?: string;
}

const VERCEL_IP_HEADERS = [
  "x-real-ip",
  "x-vercel-forwarded-for",
  "x-forwarded-for",
] as const;

const DEV_IP_HEADERS = [
  "x-real-ip",
  "x-forwarded-for",
  "x-vercel-forwarded-for",
] as const;

const IPV4_MAPPED_PREFIX = /^::ffff:/i;
const ZONE_OR_CONTROL_PATTERN = /[%#\s,;]|[\x00-\x1F\x7F]/;

function stripBracketsAndPort(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || ZONE_OR_CONTROL_PATTERN.test(trimmed)) {
    return null;
  }

  // [ipv6] or [ipv6]:port
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) return null;
    const host = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest) {
      const portMatch = rest.match(/^:(\d{1,5})$/);
      if (!portMatch) return null;
      const port = Number(portMatch[1]);
      if (port < 1 || port > 65535) return null;
    }
    return isIP(host) === 6 ? host : null;
  }

  if (trimmed.includes("]")) {
    return null;
  }

  const version = isIP(trimmed);
  if (version !== 0) {
    return trimmed;
  }

  // ipv4:port (single colon + dotted IPv4)
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && trimmed.indexOf(":", colonIdx + 1) === -1) {
    const host = trimmed.slice(0, colonIdx);
    const portRaw = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portRaw)) return null;
    const port = Number(portRaw);
    if (port < 1 || port > 65535) return null;
    return isIP(host) === 4 ? host : null;
  }

  return null;
}

function expandIpv6Groups(ipv6: string): number[] | null {
  if (isIP(ipv6) !== 6) return null;

  let working = ipv6.toLowerCase();
  // Convert embedded IPv4 suffix (e.g., ::ffff:192.0.2.1) into 2 uint16 hextets
  const lastColon = working.lastIndexOf(":");
  const tail = lastColon >= 0 ? working.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const octets = tail.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = working.split("::");
  if (parts.length > 2) return null;

  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const missing = 8 - (left.length + right.length);

  if (parts.length === 1 && missing !== 0) return null;
  if (parts.length === 2 && missing < 1) return null;

  const fullParts = [
    ...left,
    ...Array<string>(missing).fill("0"),
    ...right,
  ];
  if (fullParts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function formatCanonicalIpv6FromGroups(groups: number[]): string {
  // RFC 5952 longest run of >= 2 consecutive zero groups (leftmost on tie)
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;

  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) {
        curStart = i;
        curLen = 1;
      } else {
        curLen++;
      }
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(":");
  }

  const left = groups
    .slice(0, bestStart)
    .map((g) => g.toString(16))
    .join(":");
  const right = groups
    .slice(bestStart + bestLen)
    .map((g) => g.toString(16))
    .join(":");
  return `${left}::${right}`;
}

function formatCanonicalIpv4(ipv4: string): string | null {
  if (isIP(ipv4) !== 4) return null;
  return ipv4
    .split(".")
    .map((octet) => String(Number(octet)))
    .join(".");
}

function canonicalizeValidatedIp(host: string): string | null {
  const version = isIP(host);
  if (version === 4) {
    return formatCanonicalIpv4(host);
  }

  if (version === 6) {
    const groups = expandIpv6Groups(host);
    if (!groups) return null;

    // Unwrap ::ffff:0:0/96 (IPv4-mapped IPv6) to canonical IPv4
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff
    ) {
      const a = (groups[6] >> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >> 8) & 0xff;
      const d = groups[7] & 0xff;
      return `${a}.${b}.${c}.${d}`;
    }

    // Preserve prefix case clarity even if caller passed ::FFFF:...
    if (IPV4_MAPPED_PREFIX.test(host) && groups[5] === 0xffff) {
      return null;
    }

    return formatCanonicalIpv6FromGroups(groups);
  }

  return null;
}

/**
 * Validates and canonicalizes a single IPv4 or IPv6 literal.
 * - Unwraps IPv4-mapped IPv6 (`::ffff:192.0.2.1`, `::ffff:c000:0201`) to IPv4.
 * - Normalizes IPv6 per RFC 5952.
 * - Rejects multi-IP lists, zone IDs, and malformed strings.
 */
export function parseCanonicalIp(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const host = stripBracketsAndPort(raw);
  if (!host) return null;

  return canonicalizeValidatedIp(host);
}

/**
 * Strict bare-IP parser for trusted Vercel forwarding headers.
 * Rejects leading/trailing whitespace, brackets, port suffixes, comma chains,
 * zone IDs, control chars, and malformed/non-IP values.
 */
export function parseStrictBareIp(raw?: string | null): string | null {
  if (typeof raw !== "string" || !raw) return null;
  if (raw !== raw.trim()) return null;
  if (
    ZONE_OR_CONTROL_PATTERN.test(raw) ||
    raw.includes("[") ||
    raw.includes("]")
  ) {
    return null;
  }
  if (isIP(raw) === 0) return null;

  return canonicalizeValidatedIp(raw);
}

/**
 * Computes the /64 network prefix identifier for canonical IPv6 or exact /32 for IPv4.
 */
export function toRateLimitIpBucket(canonicalIp: string): string | null {
  const normalized = parseCanonicalIp(canonicalIp);
  if (!normalized) return null;

  const version = isIP(normalized);
  if (version === 4) {
    return `v4:${normalized}`;
  }
  if (version === 6) {
    const groups = expandIpv6Groups(normalized);
    if (!groups) return null;
    const prefix64 = groups
      .slice(0, 4)
      .map((g) => g.toString(16).padStart(4, "0"))
      .join(":");
    return `v6:${prefix64}::/64`;
  }
  return null;
}

/**
 * Resolves the active proxy trust boundary using both configuration AND actual runtime deployment signals.
 * In production, Vercel edge is required (`VERCEL === "1"`); config alone is never enough.
 */
export function resolveTrustedProxyMode(
  envInput: TrustedProxyEnvInput = process.env
): ResolvedProxyMode {
  const nodeEnv = envInput.NODE_ENV ?? "development";
  const configured = envInput.RATE_LIMIT_TRUSTED_PROXY?.trim() || "auto";
  const onVercel = envInput.VERCEL === "1";

  if (nodeEnv === "production") {
    if (!onVercel) {
      return "unverified";
    }
    if (configured === "auto" || configured === "vercel") {
      return "vercel";
    }
    return "unverified";
  }

  if (configured === "vercel") {
    return onVercel ? "vercel" : "unverified";
  }
  if (configured === "auto" || configured === "dev-headers") {
    return "dev-headers";
  }
  return "unverified";
}

function parseSingleHeaderIp(
  headerValue: string | null,
  strictBare: boolean
): {
  present: boolean;
  valid: boolean;
  ip: string | null;
} {
  if (headerValue === null) {
    return { present: false, valid: true, ip: null };
  }
  if (strictBare) {
    const canonical = parseStrictBareIp(headerValue);
    return {
      present: true,
      valid: canonical !== null,
      ip: canonical,
    };
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return { present: false, valid: true, ip: null };
  }
  if (trimmed.includes(",")) {
    // Reject multi-hop forwarding chains rather than guessing leftmost/rightmost hop
    return { present: true, valid: false, ip: null };
  }
  const canonical = parseCanonicalIp(trimmed);
  return {
    present: true,
    valid: canonical !== null,
    ip: canonical,
  };
}

function extractVerifiedRequestIp(
  request: Pick<Request, "headers">,
  envInput: TrustedProxyEnvInput = process.env
): string | null {
  const mode = resolveTrustedProxyMode(envInput);
  if (mode === "unverified") {
    return null;
  }

  const strictBare = mode === "vercel";
  const headerNames =
    mode === "vercel" ? VERCEL_IP_HEADERS : DEV_IP_HEADERS;

  const parsedIps: string[] = [];
  for (const name of headerNames) {
    const parsed = parseSingleHeaderIp(request.headers.get(name), strictBare);
    if (!parsed.valid) {
      return null;
    }
    if (parsed.present && parsed.ip) {
      parsedIps.push(parsed.ip);
    }
  }

  if (parsedIps.length === 0) {
    return null;
  }

  // If multiple trusted headers are present, every canonicalized value must agree.
  if (new Set(parsedIps).size !== 1) {
    return null;
  }

  return parsedIps[0];
}

/**
 * Full-precision trusted client IP (`/32` IPv4 or `/128` IPv6) for AuditLog & UserSession.
 * Returns `null` when unavailable, conflicting, multi-hop, or running without a verified proxy.
 */
export function extractTrustedAuditIp(
  request: Pick<Request, "headers">,
  envInput: TrustedProxyEnvInput = process.env
): string | null {
  return extractVerifiedRequestIp(request, envInput);
}

/**
 * Rate-limit IP bucket identifier (`v4:<ip>` or `v6:<subnet>/64`) for distributed quotas.
 * Returns `null` when trusted IP cannot be verified — callers enforcing IP limits MUST fail closed.
 */
export function extractRateLimitIpBucket(
  request: Pick<Request, "headers">,
  envInput: TrustedProxyEnvInput = process.env
): string | null {
  const ip = extractVerifiedRequestIp(request, envInput);
  if (!ip) return null;
  return toRateLimitIpBucket(ip);
}
