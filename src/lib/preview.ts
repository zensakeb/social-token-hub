import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  detectPlatformFromUrl,
  type DetectedPlatform,
} from "@/lib/validation";

const PREVIEW_TIMEOUT_MS = 4000;
const MAX_HTML_BYTES = 262_144;
const MAX_REDIRECTS = 3;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number(segment));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }

  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIp(rawIp: string): boolean {
  const normalized = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const ipv4Mapped = normalized.startsWith("::ffff:")
    ? normalized.slice(7)
    : normalized;

  const ipType = isIP(ipv4Mapped);
  if (ipType === 4) {
    return isPrivateIpv4(ipv4Mapped);
  }
  if (ipType === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    const firstHextet = parseInt(normalized.split(":")[0] || "0", 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8
    return false;
  }
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return true;
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".arpa")
  ) {
    return true;
  }
  if (isIP(lower.replace(/^\[|\]$/g, "")) !== 0) {
    return isPrivateOrReservedIp(lower);
  }
  return false;
}

/**
 * Validates that a preview target URL uses `https://` and does not point to
 * localhost, private IP ranges, or internal DNS names (SSRF defense).
 */
export async function assertPublicHttpsUrl(rawUrl: string): Promise<URL> {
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

  const hostname = parsed.hostname;
  if (isBlockedHostname(hostname)) {
    throw new UnsafePreviewUrlError(
      "Localhost and private network URLs are not allowed"
    );
  }

  if (isIP(hostname.replace(/^\[|\]$/g, "")) === 0) {
    try {
      const addresses = await lookup(hostname, { all: true });
      if (
        addresses.length === 0 ||
        addresses.some((entry) => isPrivateOrReservedIp(entry.address))
      ) {
        throw new UnsafePreviewUrlError(
          "Target host resolves to a restricted IP address"
        );
      }
    } catch (err) {
      if (err instanceof UnsafePreviewUrlError) {
        throw err;
      }
      // DNS failures are handled cleanly during fetch fallback
    }
  }

  return parsed;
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
  baseUrl: URL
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
      if (
        resolved.protocol === "https:" &&
        !isBlockedHostname(resolved.hostname)
      ) {
        previewImageUrl = resolved.toString().slice(0, 1000);
      }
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

async function readHtmlPrefix(response: Response): Promise<string> {
  if (!response.body) {
    return (await response.text()).slice(0, MAX_HTML_BYTES);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let totalBytes = 0;
  let result = "";

  try {
    while (totalBytes < MAX_HTML_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        result += decoder.decode(value, { stream: true });
      }
    }
    result += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }

  return result;
}

/**
 * Fetches Open Graph / Twitter Card metadata for a public `https://` URL
 * with a 4-second timeout and YouTube thumbnail fallback. Never throws on scrape errors.
 */
export async function fetchLinkPreview(
  rawUrl: string
): Promise<LinkPreviewResult> {
  const platform = detectPlatformFromUrl(rawUrl);
  const youtubeId = extractYouTubeVideoId(rawUrl);
  const youtubeFallback = youtubeId
    ? `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg`
    : null;

  const initialUrl = await assertPublicHttpsUrl(rawUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PREVIEW_TIMEOUT_MS);

  try {
    let currentUrl = initialUrl;
    let response: Response | null = null;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get("location")
      ) {
        const nextUrl = new URL(
          response.headers.get("location") as string,
          currentUrl
        );
        currentUrl = await assertPublicHttpsUrl(nextUrl.toString());
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      return {
        platform,
        previewImageUrl: youtubeFallback,
        previewTitle: null,
      };
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      return {
        platform,
        previewImageUrl: youtubeFallback,
        previewTitle: null,
      };
    }

    const html = await readHtmlPrefix(response);
    const parsed = parseMetaPreview(html, currentUrl);

    return {
      platform,
      previewImageUrl: parsed.previewImageUrl ?? youtubeFallback,
      previewTitle: parsed.previewTitle,
    };
  } catch (err) {
    if (err instanceof UnsafePreviewUrlError) {
      throw err;
    }
    return {
      platform,
      previewImageUrl: youtubeFallback,
      previewTitle: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}
