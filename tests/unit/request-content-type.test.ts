import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  isJsonContentType,
  requireJsonContentType,
} from "@/lib/request-content-type";

function makeRequest(contentType?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (contentType !== undefined) {
    headers["content-type"] = contentType;
  }
  return new NextRequest("http://127.0.0.1:3000/api/profile", {
    method: "POST",
    headers,
  });
}

describe("request-content-type validation (src/lib/request-content-type.ts)", () => {
  it("accepts exact application/json and valid quoted or unquoted MIME parameters (including semicolons inside quotes)", () => {
    for (const valid of [
      "application/json",
      "APPLICATION/JSON",
      "Application/Json",
      "application/json; charset=utf-8",
      "application/json;charset=UTF-8",
      'application/json; charset="utf-8"',
      "  application/json ; charset=utf-8 ; version=1 ",
      'application/json; profile="https://example.test/schema;v=1"',
      'application/json; profile="semi;colon"; charset=utf-8',
      'application/json; note="escaped \\"quote\\" and \\\\slash;ok"',
    ]) {
      const req = makeRequest(valid);
      expect(isJsonContentType(req), valid).toBe(true);
      expect(requireJsonContentType(req), valid).toBeNull();
    }
  });

  it("rejects unsupported media types, trailing separators, empty values, invalid tokens, and malformed quoted strings with 415", async () => {
    for (const invalid of [
      undefined,
      "",
      "   ",
      "text/plain",
      "text/plain; charset=utf-8",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=----abc",
      "application/json-patch+json",
      "application/problem+json",
      "text/html",
      "application/json trailing",
      "application/json, text/plain",
      "application/json;",
      "application/json; ",
      "application/json; charset=utf-8;",
      "application/json;; charset=utf-8",
      "application/json; charset",
      "application/json; charset=",
      'application/json; charset=""',
      "application/json; =utf-8",
      "application/json; charset = utf-8",
      "application/json; bad param=1",
      "application/json; charset=utf/8",
      "application/json; charset=utf-8 garbage",
      'application/json; charset="utf-8" trailing',
      'application/json; charset="unclosed',
      'application/json; note="unescaped"inside"',
      'application/json; note="dangling-escape\\',
    ]) {
      const req = makeRequest(invalid);
      expect(isJsonContentType(req), String(invalid)).toBe(false);

      const res = requireJsonContentType(req);
      expect(res, String(invalid)).not.toBeNull();
      expect(res?.status).toBe(415);
      expect(res?.headers.get("cache-control")).toBe("no-store");
      expect(await res?.json()).toEqual({
        error: "Content-Type must be application/json",
      });
    }

    // Raw header adapter check for control characters inside quoted strings / escapes
    for (const ctlHeader of [
      'application/json; note="bad\x07char"',
      'application/json; note="bad-ctl-escape\\\x7f"',
    ]) {
      const rawReq = {
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-type" ? ctlHeader : null,
        } as Headers,
      };
      expect(isJsonContentType(rawReq)).toBe(false);
      const res = requireJsonContentType(rawReq);
      expect(res?.status).toBe(415);
      expect(res?.headers.get("cache-control")).toBe("no-store");
    }
  });
});
