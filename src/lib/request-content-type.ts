import { NextResponse } from "next/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const MIME_TOKEN_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function isHorizontalWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isControlCharExceptTab(code: number): boolean {
  return (code <= 0x1f && code !== 0x09) || code === 0x7f;
}

function parseQuotedParameterValue(
  raw: string,
  startIdx: number
): number | null {
  if (raw[startIdx] !== '"') {
    return null;
  }

  let idx = startIdx + 1;
  let hasContent = false;

  while (idx < raw.length) {
    const ch = raw[idx];
    const code = raw.charCodeAt(idx);
    if (isControlCharExceptTab(code)) {
      return null;
    }

    if (ch === "\\") {
      if (idx + 1 >= raw.length) {
        return null;
      }
      const nextCode = raw.charCodeAt(idx + 1);
      if (isControlCharExceptTab(nextCode)) {
        return null;
      }
      hasContent = true;
      idx += 2;
      continue;
    }

    if (ch === '"') {
      return hasContent ? idx + 1 : null;
    }

    hasContent = true;
    idx += 1;
  }

  return null;
}

function parseValidMimeParameters(raw: string, firstSemicolonIdx: number): boolean {
  let idx = firstSemicolonIdx;

  while (idx < raw.length) {
    if (raw[idx] !== ";") {
      return false;
    }
    idx += 1;

    while (idx < raw.length && isHorizontalWhitespace(raw[idx])) {
      idx += 1;
    }

    // Trailing semicolon or empty parameter segment (;;)
    if (idx >= raw.length || raw[idx] === ";") {
      return false;
    }

    const eqIdx = raw.indexOf("=", idx);
    if (eqIdx === -1) {
      return false;
    }

    const name = raw.slice(idx, eqIdx);
    if (!MIME_TOKEN_REGEX.test(name)) {
      return false;
    }

    idx = eqIdx + 1;
    if (idx >= raw.length) {
      return false;
    }

    if (raw[idx] === '"') {
      const endQuoteIdx = parseQuotedParameterValue(raw, idx);
      if (endQuoteIdx === null) {
        return false;
      }
      idx = endQuoteIdx;
    } else {
      const tokenStart = idx;
      while (
        idx < raw.length &&
        raw[idx] !== ";" &&
        !isHorizontalWhitespace(raw[idx])
      ) {
        idx += 1;
      }
      const token = raw.slice(tokenStart, idx);
      if (!MIME_TOKEN_REGEX.test(token)) {
        return false;
      }
    }

    while (idx < raw.length && isHorizontalWhitespace(raw[idx])) {
      idx += 1;
    }
  }

  return true;
}

/**
 * Quote-aware Content-Type validator requiring exact `application/json`
 * media type and strictly valid RFC 9110 MIME parameters (supporting quoted
 * values that contain semicolons or valid backslash escapes).
 */
export function isJsonContentType(request: Pick<Request, "headers">): boolean {
  const raw = request.headers.get("content-type");
  if (!raw) {
    return false;
  }

  const firstSemicolon = raw.indexOf(";");
  const mediaType = (
    firstSemicolon === -1 ? raw : raw.slice(0, firstSemicolon)
  )
    .trim()
    .toLowerCase();

  if (mediaType !== "application/json") {
    return false;
  }

  if (firstSemicolon === -1) {
    return true;
  }

  return parseValidMimeParameters(raw, firstSemicolon);
}

/**
 * Returns an HTTP 415 Unsupported Media Type response when a JSON endpoint
 * receives a missing or non-`application/json` Content-Type header, or `null`
 * when valid.
 */
export function requireJsonContentType(
  request: Pick<Request, "headers">
): NextResponse | null {
  if (isJsonContentType(request)) {
    return null;
  }

  return NextResponse.json(
    { error: "Content-Type must be application/json" },
    {
      status: 415,
      headers: NO_STORE_HEADERS,
    }
  );
}
