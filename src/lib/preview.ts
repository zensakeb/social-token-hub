import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import {
  detectPlatformFromUrl,
  type DetectedPlatform,
} from "@/lib/validation";

const PREVIEW_TIMEOUT_MS = 4000;
const MAX_HTML_BYTES = 262_144;
const MAX_REDIRECTS = 3;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_HTML_MEDIA_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
]);

const BLOCKED_EXACT_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".arpa",
  ".localdomain",
  ".home",
  ".lan",
];

export interface LinkPreviewResult {
  platform: DetectedPlatform;
  previewImageUrl: string | null;
  previewTitle: string | null;
}

export class UnsafePreviewUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafePreviewUrlError";
  }
}

export class PreviewDnsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewDnsError";
  }
}

export class PreviewTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewTimeoutError";
  }
}

export class PreviewTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewTransportError";
  }
}

export class PreviewContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewContentError";
  }
}

export class PreviewRedirectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewRedirectError";
  }
}

export type PreviewDnsResolver = (
  hostname: string
) => Promise<LookupAddress[]>;

export interface PreviewExecutionOptions {
  resolveAddresses?: PreviewDnsResolver;
  isIpAllowed?: (ip: string) => boolean;
  allowNonStandardPort?: boolean;
  ca?: string | Buffer | Array<string | Buffer>;
  timeoutMs?: number;
  maxHtmlBytes?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

function unbracketIpLiteral(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseStrictIpv4Octets(ip: string): [number, number, number, number] | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

/**
 * Checks whether an IPv4 address belongs to any non-public or special-purpose
 * IANA block (RFC 1122, 1918, 2544, 3927, 5737, 5771, 6598, 6890, 7526, etc.).
 */
function isPublicRoutableIpv4Octets(
  a: number,
  b: number,
  c: number
): boolean {
  if (a === 0) return false; // 0.0.0.0/8 ("This network")
  if (a === 10) return false; // 10.0.0.0/8 (Private-Use)
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 (Shared/CGNAT)
  if (a === 127) return false; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 (Link-Local / Metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 (Private-Use)
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 (6to4 Relay Anycast, deprecated)
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 (Private-Use)
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return false; // 224.0.0.0/4 Multicast & 240.0.0.0/4 Reserved/Broadcast
  return true;
}

function parseIpv6Hextets(rawIpv6: string): number[] | null {
  if (!rawIpv6 || rawIpv6.includes("%") || /\s/.test(rawIpv6)) {
    return null;
  }
  if (isIP(rawIpv6) !== 6) {
    return null;
  }

  let working = rawIpv6.toLowerCase();
  const lastColon = working.lastIndexOf(":");
  const tail = lastColon >= 0 ? working.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    const octets = parseStrictIpv4Octets(tail);
    if (!octets) return null;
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
    if (!/^[0-9a-f]{1,4}$/.test(part)) {
      return null;
    }
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function isPublicRoutableIpv6Groups(groups: number[]): boolean {
  const [g0, g1, g2] = groups;

  // Reject IPv4-mapped IPv6 (::ffff:0:0/96) and all other non-Global-Unicast blocks (outside 2000::/3).
  // This default-denies ::/128, ::1/128, ::/96, ::ffff:0:0/96 (expanded & hex), ::ffff:0:0:0/96,
  // 64:ff9b::/96, 64:ff9b:1::/48, 100::/64, 5f00::/16, fc00::/7, fe80::/10, fec0::/10, ff00::/8, etc.
  if ((g0 & 0xe000) !== 0x2000) {
    return false;
  }

  // Reject IANA special-purpose / transition / non-global ranges inside 2000::/3:
  if (g0 === 0x2001 && g1 === 0x0000) return false; // 2001::/32 (Teredo)
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0x0000) return false; // 2001:2::/48 (Benchmarking)
  if (g0 === 0x2001 && g1 === 0x0003) return false; // 2001:3::/32 (AMT)
  if (g0 === 0x2001 && g1 === 0x0004 && g2 === 0x0112) return false; // 2001:4:112::/48 (AS112-v6)
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0010) return false; // 2001:10::/28 (ORCHID, deprecated)
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0020) return false; // 2001:20::/28 (ORCHIDv2)
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // 2001:db8::/32 (Documentation)
  if (g0 === 0x2002) return false; // 2002::/16 (6to4, deprecated)
  if (g0 === 0x3fff && (g1 & 0xf000) === 0x0000) return false; // 3fff::/20 (Documentation)

  return true;
}

/**
 * Returns `true` strictly when `rawIp` parses cleanly as a globally routable
 * public IPv4 or IPv6 address per IANA special-purpose registries.
 */
export function isPublicRoutableIp(rawIp: string): boolean {
  if (typeof rawIp !== "string") return false;
  const trimmed = rawIp.trim();
  if (!trimmed || trimmed !== rawIp || /[%#\s,;]|[\x00-\x1F\x7F]/.test(trimmed)) {
    return false;
  }

  const bare = unbracketIpLiteral(trimmed);
  const ipVersion = isIP(bare);

  if (ipVersion === 4) {
    const octets = parseStrictIpv4Octets(bare);
    if (!octets) return false;
    return isPublicRoutableIpv4Octets(octets[0], octets[1], octets[2]);
  }

  if (ipVersion === 6) {
    const groups = parseIpv6Hextets(bare);
    if (!groups) return false;
    return isPublicRoutableIpv6Groups(groups);
  }

  return false;
}

function normalizeAndValidateHostname(
  rawHostname: string,
  isIpAllowed: (ip: string) => boolean
): {
  normalizedHost: string;
  isIpLiteral: boolean;
} {
  const lowered = rawHostname.trim().toLowerCase();
  if (!lowered || /[%#\s,;/@?\\]|[\x00-\x1F\x7F]/.test(lowered)) {
    throw new UnsafePreviewUrlError("Invalid hostname");
  }

  const unbracketed = unbracketIpLiteral(lowered);
  if (isIP(unbracketed) !== 0) {
    if (!isIpAllowed(unbracketed)) {
      throw new UnsafePreviewUrlError(
        "Target IP address is not publicly routable"
      );
    }
    return {
      normalizedHost: unbracketed,
      isIpLiteral: true,
    };
  }

  if (lowered.includes("[") || lowered.includes("]")) {
    throw new UnsafePreviewUrlError("Invalid hostname");
  }

  // Strip at most one optional trailing DNS root dot; reject consecutive dots or leading dot.
  if (lowered.endsWith("..") || lowered.startsWith(".") || lowered.includes("..")) {
    throw new UnsafePreviewUrlError("Malformed hostname");
  }
  const normalizedHost = lowered.endsWith(".") ? lowered.slice(0, -1) : lowered;
  if (!normalizedHost) {
    throw new UnsafePreviewUrlError("Invalid hostname");
  }

  if (
    BLOCKED_EXACT_HOSTNAMES.has(normalizedHost) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix)) ||
    !normalizedHost.includes(".")
  ) {
    throw new UnsafePreviewUrlError(
      "Localhost, single-label, and internal network hostnames are not allowed"
    );
  }

  return {
    normalizedHost,
    isIpLiteral: false,
  };
}

function validatePreviewUrlSyntax(
  rawUrl: string,
  options?: Pick<PreviewExecutionOptions, "allowNonStandardPort" | "isIpAllowed">
): {
  url: URL;
  normalizedHost: string;
  port: number;
  hostHeader: string;
  isIpLiteral: boolean;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafePreviewUrlError("Invalid URL");
  }

  if (parsed.protocol !== "https:") {
    throw new UnsafePreviewUrlError("URL must use https://");
  }

  if (parsed.username || parsed.password) {
    throw new UnsafePreviewUrlError("URL must not contain credentials");
  }

  const explicitPort = parsed.port;
  if (
    explicitPort &&
    explicitPort !== "443" &&
    options?.allowNonStandardPort !== true
  ) {
    throw new UnsafePreviewUrlError("Only standard HTTPS port 443 is allowed");
  }

  const port = explicitPort ? Number(explicitPort) : 443;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UnsafePreviewUrlError("Invalid port");
  }

  const isIpAllowed = options?.isIpAllowed ?? isPublicRoutableIp;
  const { normalizedHost, isIpLiteral } = normalizeAndValidateHostname(
    parsed.hostname,
    isIpAllowed
  );

  const formattedHost = isIpLiteral && isIP(normalizedHost) === 6
    ? `[${normalizedHost}]`
    : normalizedHost;
  const hostHeader = port === 443 ? formattedHost : `${formattedHost}:${port}`;

  return {
    url: parsed,
    normalizedHost,
    port,
    hostHeader,
    isIpLiteral,
  };
}

async function defaultResolveAddresses(
  hostname: string
): Promise<LookupAddress[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

interface PinnedDestination {
  url: URL;
  normalizedHost: string;
  port: number;
  hostHeader: string;
  isIpLiteral: boolean;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
}

/**
 * Races DNS lookup against an `AbortSignal`.
 * Note: Node's `dns.lookup()` (libuv `getaddrinfo`) does not support aborting
 * the underlying OS resolver call; on timeout this abandons the pending result
 * so late DNS settlement cannot initiate a socket connection or leak listeners.
 */
async function resolveAddressesWithSignal(
  resolveAddresses: PreviewDnsResolver,
  hostname: string,
  signal?: AbortSignal
): Promise<LookupAddress[]> {
  if (signal?.aborted) {
    throw new PreviewTimeoutError("Preview request timed out before DNS lookup");
  }

  if (!signal) {
    try {
      return await Promise.resolve(resolveAddresses(hostname));
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code ?? "")
          : "";
      throw new PreviewDnsError(
        `DNS lookup failed for target host${code ? ` (${code})` : ""}`
      );
    }
  }

  return new Promise<LookupAddress[]>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new PreviewTimeoutError("Preview request timed out during DNS lookup")
      );
    };

    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }

    let lookupPromise: Promise<LookupAddress[]>;
    try {
      lookupPromise = Promise.resolve(resolveAddresses(hostname));
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code ?? "")
          : "";
      reject(
        new PreviewDnsError(
          `DNS lookup failed for target host${code ? ` (${code})` : ""}`
        )
      );
      return;
    }

    if (signal.aborted) {
      // Consume late settlement/rejection of abandoned lookupPromise to prevent unhandled rejections.
      lookupPromise.catch(() => {});
      onAbort();
      return;
    }

    lookupPromise.then(
      (addresses) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (signal.aborted) {
          reject(
            new PreviewTimeoutError("Preview request timed out during DNS lookup")
          );
          return;
        }
        resolve(addresses);
      },
      (err) => {
        // Always consume rejection from abandoned lookupPromise to avoid unhandled rejections.
        if (settled) return;
        settled = true;
        cleanup();
        const code =
          err && typeof err === "object" && "code" in err
            ? String((err as { code?: unknown }).code ?? "")
            : "";
        reject(
          new PreviewDnsError(
            `DNS lookup failed for target host${code ? ` (${code})` : ""}`
          )
        );
      }
    );
  });
}

async function resolveAndValidateDestination(
  rawUrl: string,
  options?: PreviewExecutionOptions,
  signal?: AbortSignal
): Promise<PinnedDestination> {
  const effectiveSignal = signal ?? options?.signal;
  if (effectiveSignal?.aborted) {
    throw new PreviewTimeoutError("Preview request timed out");
  }

  const validated = validatePreviewUrlSyntax(rawUrl, options);
  const isIpAllowed = options?.isIpAllowed ?? isPublicRoutableIp;

  if (validated.isIpLiteral) {
    const family = isIP(validated.normalizedHost);
    if (family !== 4 && family !== 6) {
      throw new UnsafePreviewUrlError("Invalid IP literal");
    }
    return {
      ...validated,
      pinnedAddress: validated.normalizedHost,
      pinnedFamily: family,
    };
  }

  const resolveAddresses = options?.resolveAddresses ?? defaultResolveAddresses;
  const addresses = await resolveAddressesWithSignal(
    resolveAddresses,
    validated.normalizedHost,
    effectiveSignal
  );

  if (effectiveSignal?.aborted) {
    throw new PreviewTimeoutError("Preview request timed out");
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new PreviewDnsError("DNS lookup returned no addresses");
  }

  for (const entry of addresses) {
    if (!entry || typeof entry.address !== "string") {
      throw new UnsafePreviewUrlError("DNS lookup returned malformed entry");
    }
    const addr = entry.address;
    const version = isIP(addr);
    if (version !== 4 && version !== 6) {
      throw new UnsafePreviewUrlError("DNS lookup returned invalid IP address");
    }
    if (
      entry.family !== undefined &&
      entry.family !== version
    ) {
      throw new UnsafePreviewUrlError("DNS lookup returned mismatched address family");
    }
    if (!isIpAllowed(addr)) {
      throw new UnsafePreviewUrlError(
        "Target host resolves to a restricted IP address"
      );
    }
  }

  const selected = addresses[0];
  const selectedFamily = isIP(selected.address);
  if (selectedFamily !== 4 && selectedFamily !== 6) {
    throw new UnsafePreviewUrlError("DNS lookup returned invalid IP address");
  }

  return {
    ...validated,
    pinnedAddress: selected.address,
    pinnedFamily: selectedFamily,
  };
}

/**
 * Validates that a preview target URL uses `https://`, standard port 443,
 * a public hostname, and resolves strictly to globally routable IPs (fail-closed).
 */
export async function assertPublicHttpsUrl(
  rawUrl: string,
  options?: PreviewExecutionOptions
): Promise<URL> {
  const dest = await resolveAndValidateDestination(rawUrl, options);
  return dest.url;
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^(www|m|music)\./, "");
    let candidate: string | null = null;

    if (host === "youtu.be") {
      candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
    } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (parsed.pathname === "/watch") {
        candidate = parsed.searchParams.get("v");
      } else {
        const segments = parsed.pathname.split("/").filter(Boolean);
        if (
          segments.length >= 2 &&
          ["shorts", "embed", "live", "v"].includes(segments[0])
        ) {
          candidate = segments[1];
        }
      }
    }

    if (candidate && /^[A-Za-z0-9_-]{6,20}$/.test(candidate)) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMetaAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tag)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = val;
  }
  return attrs;
}

function parseMetaPreview(
  html: string,
  baseUrl: URL,
  options?: Pick<PreviewExecutionOptions, "allowNonStandardPort" | "isIpAllowed">
): { previewImageUrl: string | null; previewTitle: string | null } {
  const metaValues = new Map<string, string>();
  const metaTagRegex = /<meta\b[^>]*>/gi;
  let tagMatch: RegExpExecArray | null;

  while ((tagMatch = metaTagRegex.exec(html)) !== null) {
    const attrs = extractMetaAttributes(tagMatch[0]);
    const key = (attrs.property || attrs.name || "").trim().toLowerCase();
    const content = attrs.content?.trim();
    if (key && content && !metaValues.has(key)) {
      metaValues.set(key, decodeHtmlEntities(content));
    }
  }

  const rawImage =
    metaValues.get("og:image:secure_url") ??
    metaValues.get("og:image") ??
    metaValues.get("twitter:image") ??
    metaValues.get("twitter:image:src") ??
    null;

  let previewImageUrl: string | null = null;
  if (rawImage) {
    try {
      const resolved = new URL(rawImage, baseUrl);
      validatePreviewUrlSyntax(resolved.toString(), options);
      previewImageUrl = resolved.toString().slice(0, 1000);
    } catch {
      previewImageUrl = null;
    }
  }

  let previewTitle =
    metaValues.get("og:title") ?? metaValues.get("twitter:title") ?? null;

  if (!previewTitle) {
    const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch?.[1]) {
      previewTitle = decodeHtmlEntities(titleMatch[1]);
    }
  }

  if (previewTitle) {
    previewTitle = previewTitle.slice(0, 200);
  }

  return { previewImageUrl, previewTitle };
}

type HopOutcome =
  | {
      kind: "redirect";
      statusCode: number;
      location: string | null;
    }
  | {
      kind: "html";
      statusCode: number;
      html: string;
    };

function createPinnedHopAgent(dest: PinnedDestination): https.Agent {
  const pinnedLookup: LookupFunction = (
    lookupHostname,
    lookupOptions,
    callback
  ) => {
    const normalizedRequested = lookupHostname
      .trim()
      .toLowerCase()
      .replace(/\.$/, "");
    if (normalizedRequested !== dest.normalizedHost) {
      const err = Object.assign(
        new Error(`Unexpected DNS lookup for unvalidated hostname: ${lookupHostname}`),
        { code: "ENOTFOUND" }
      );
      callback(err, "", 4);
      return;
    }

    const wantsAll =
      typeof lookupOptions === "object" &&
      lookupOptions !== null &&
      "all" in lookupOptions &&
      Boolean(lookupOptions.all);

    if (wantsAll) {
      callback(null, [
        { address: dest.pinnedAddress, family: dest.pinnedFamily },
      ]);
    } else {
      callback(null, dest.pinnedAddress, dest.pinnedFamily);
    }
  };

  return new https.Agent({
    keepAlive: false,
    maxSockets: 1,
    maxCachedSessions: 0,
    autoSelectFamily: false,
    lookup: pinnedLookup,
  });
}

function isStrictHtmlContentType(rawHeader: string | string[] | undefined): boolean {
  if (!rawHeader) return false;
  const headerStr = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!headerStr) return false;
  const mediaType = headerStr.split(";")[0]?.trim().toLowerCase() ?? "";
  return ALLOWED_HTML_MEDIA_TYPES.has(mediaType);
}

async function executePinnedHttpsHop(
  dest: PinnedDestination,
  signal: AbortSignal,
  options: PreviewExecutionOptions | undefined,
  maxHtmlBytes: number
): Promise<HopOutcome> {
  if (signal.aborted) {
    throw new PreviewTimeoutError("Preview request timed out");
  }

  const agent = createPinnedHopAgent(dest);

  return new Promise<HopOutcome>((resolve, reject) => {
    let settled = false;
    let activeReq: ReturnType<typeof https.request> | null = null;
    let activeRes: import("node:http").IncomingMessage | null = null;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      if (activeRes && !activeRes.destroyed) {
        activeRes.destroy();
      }
      if (activeReq && !activeReq.destroyed) {
        activeReq.destroy();
      }
      agent.destroy();
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (outcome: HopOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onAbort = () => {
      fail(new PreviewTimeoutError("Preview request timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const requestOptions: https.RequestOptions = {
      protocol: "https:",
      hostname: dest.normalizedHost,
      port: dest.port,
      path: `${dest.url.pathname}${dest.url.search}`,
      method: "GET",
      agent,
      servername: dest.isIpLiteral ? undefined : dest.normalizedHost,
      rejectUnauthorized: true,
      ca: options?.ca,
      headers: {
        Host: dest.hostHeader,
        "User-Agent": BROWSER_USER_AGENT,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "identity",
        Connection: "close",
      },
    };

    activeReq = https.request(requestOptions, (res) => {
      activeRes = res;
      const statusCode = res.statusCode ?? 0;

      if (REDIRECT_STATUS_CODES.has(statusCode)) {
        const rawLocation = res.headers.location;
        const location = Array.isArray(rawLocation)
          ? rawLocation[0] ?? null
          : rawLocation ?? null;
        succeed({ kind: "redirect", statusCode, location });
        return;
      }

      if (statusCode < 200 || statusCode >= 300) {
        fail(new PreviewContentError(`Preview HTTP status ${statusCode}`));
        return;
      }

      if (!isStrictHtmlContentType(res.headers["content-type"])) {
        fail(
          new PreviewContentError(
            "Preview response missing or unsupported Content-Type"
          )
        );
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on("data", (rawChunk: Buffer | string) => {
        if (settled) return;
        const chunk = Buffer.isBuffer(rawChunk)
          ? rawChunk
          : Buffer.from(rawChunk, "utf8");
        const remaining = maxHtmlBytes - totalBytes;
        if (remaining <= 0) {
          const html = Buffer.concat(chunks).toString("utf8");
          succeed({ kind: "html", statusCode, html });
          return;
        }
        const clipped =
          chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        chunks.push(clipped);
        totalBytes += clipped.length;

        if (totalBytes >= maxHtmlBytes) {
          const html = Buffer.concat(chunks).toString("utf8");
          succeed({ kind: "html", statusCode, html });
        }
      });

      res.on("end", () => {
        if (settled) return;
        const html = Buffer.concat(chunks).toString("utf8");
        succeed({ kind: "html", statusCode, html });
      });

      res.on("error", (err) => {
        if (signal.aborted) {
          fail(new PreviewTimeoutError("Preview response timed out"));
          return;
        }
        fail(new PreviewTransportError(`Preview response stream failed: ${err.message}`));
      });
    });

    activeReq.on("error", (err) => {
      if (signal.aborted) {
        fail(new PreviewTimeoutError("Preview request timed out"));
        return;
      }
      fail(new PreviewTransportError(`Preview HTTPS request failed: ${err.message}`));
    });

    activeReq.end();
  });
}

/**
 * Resolves, pins, and fetches HTML preview metadata with typed failures.
 * Never connects before DNS/URL/redirect validation succeeds.
 */
export async function fetchPreviewWithOptions(
  rawUrl: string,
  options?: PreviewExecutionOptions
): Promise<{
  result: LinkPreviewResult;
  finalUrl: URL;
  pinnedAddresses: string[];
}> {
  const timeoutMs = options?.timeoutMs ?? PREVIEW_TIMEOUT_MS;
  const maxHtmlBytes = options?.maxHtmlBytes ?? MAX_HTML_BYTES;
  const maxRedirects = options?.maxRedirects ?? MAX_REDIRECTS;
  const platform = detectPlatformFromUrl(rawUrl);
  const youtubeId = extractYouTubeVideoId(rawUrl);
  const youtubeFallback = youtubeId
    ? `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg`
    : null;

  const externalSignal = options?.signal;
  if (externalSignal?.aborted) {
    throw new PreviewTimeoutError("Preview request aborted");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const visitedUrls = new Set<string>();
  const pinnedAddresses: string[] = [];

  try {
    let currentUrlString = rawUrl;
    let currentDest = await resolveAndValidateDestination(
      currentUrlString,
      options,
      controller.signal
    );
    visitedUrls.add(currentDest.url.toString());
    pinnedAddresses.push(currentDest.pinnedAddress);

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const outcome = await executePinnedHttpsHop(
        currentDest,
        controller.signal,
        options,
        maxHtmlBytes
      );

      if (outcome.kind === "redirect") {
        if (hop >= maxRedirects) {
          throw new PreviewRedirectError("Exceeded maximum redirect count");
        }
        if (!outcome.location || !outcome.location.trim()) {
          throw new PreviewRedirectError("Redirect response missing Location header");
        }

        let resolvedNext: URL;
        try {
          resolvedNext = new URL(outcome.location.trim(), currentDest.url);
        } catch {
          throw new UnsafePreviewUrlError("Invalid redirect Location URL");
        }

        currentUrlString = resolvedNext.toString();
        currentDest = await resolveAndValidateDestination(
          currentUrlString,
          options,
          controller.signal
        );

        const canonicalNext = currentDest.url.toString();
        if (visitedUrls.has(canonicalNext)) {
          throw new PreviewRedirectError("Redirect loop detected");
        }
        visitedUrls.add(canonicalNext);
        pinnedAddresses.push(currentDest.pinnedAddress);
        continue;
      }

      const parsed = parseMetaPreview(outcome.html, currentDest.url, options);
      return {
        result: {
          platform,
          previewImageUrl: parsed.previewImageUrl ?? youtubeFallback,
          previewTitle: parsed.previewTitle,
        },
        finalUrl: currentDest.url,
        pinnedAddresses,
      };
    }

    throw new PreviewRedirectError("Exceeded maximum redirect count");
  } finally {
    externalSignal?.removeEventListener("abort", onExternalAbort);
    clearTimeout(timeout);
  }
}

/**
 * Fetches Open Graph / Twitter Card metadata for a public `https://` URL
 * using IP-pinned single-resolution HTTPS connections.
 * Throws `UnsafePreviewUrlError` for prohibited/unsafe destinations and
 * degrades cleanly to YouTube/null fallback for transient network/DNS errors.
 */
export async function fetchLinkPreview(
  rawUrl: string
): Promise<LinkPreviewResult> {
  const platform = detectPlatformFromUrl(rawUrl);
  const youtubeId = extractYouTubeVideoId(rawUrl);
  const youtubeFallback = youtubeId
    ? `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg`
    : null;

  try {
    const { result } = await fetchPreviewWithOptions(rawUrl);
    return result;
  } catch (err) {
    if (err instanceof UnsafePreviewUrlError) {
      throw err;
    }
    return {
      platform,
      previewImageUrl: youtubeFallback,
      previewTitle: null,
    };
  }
}
