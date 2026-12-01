import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  extractRateLimitIpBucket,
  extractTrustedAuditIp,
  parseCanonicalIp,
  parseStrictBareIp,
  resolveTrustedProxyMode,
  toRateLimitIpBucket,
} from "@/lib/client-ip";

function reqWithHeaders(headers: Record<string, string>): NextRequest {
  return new NextRequest("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers,
  });
}

function rawReqWithHeaders(headers: Record<string, string | undefined>): Request {
  const lowered = new Map<string, string>();
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) {
      lowered.set(k.toLowerCase(), v);
    }
  }
  return {
    headers: {
      get(name: string) {
        return lowered.get(name.toLowerCase()) ?? null;
      },
    } as Headers,
  } as Request;
}

describe("client-ip canonicalization & verified proxy boundaries", () => {
  it("parses IPv4, IPv6, brackets, ports, and unwraps IPv4-mapped IPv6", () => {
    expect(parseCanonicalIp("198.51.100.10")).toBe("198.51.100.10");
    expect(parseCanonicalIp("198.51.100.10:8080")).toBe("198.51.100.10");
    expect(parseCanonicalIp("[2001:db8::1]")).toBe("2001:db8::1");
    expect(parseCanonicalIp("[2001:0db8:0000:0000::1]:443")).toBe("2001:db8::1");
    expect(parseCanonicalIp("::ffff:198.51.100.10")).toBe("198.51.100.10");
    expect(parseCanonicalIp("::ffff:c633:640a")).toBe("198.51.100.10");
    expect(parseCanonicalIp("0:0:0:0:0:ffff:192.0.2.5")).toBe("192.0.2.5");
  });

  it("rejects malformed IPs, zone suffixes, and multi-hop values", () => {
    expect(parseCanonicalIp("not-an-ip")).toBeNull();
    expect(parseCanonicalIp("2001:db8::1%eth0")).toBeNull();
    expect(parseCanonicalIp("198.51.100.10, 10.0.0.1")).toBeNull();
    expect(parseCanonicalIp("[198.51.100.10]")).toBeNull();
    expect(parseCanonicalIp("")).toBeNull();
    expect(parseCanonicalIp(null)).toBeNull();
  });

  it("separates /128 audit fidelity from /64 rate-limit subnet grouping", () => {
    const req1 = reqWithHeaders({
      "x-real-ip": "2001:db8:0:1::aaaa",
    });
    const req2 = reqWithHeaders({
      "x-real-ip": "2001:db8:0:1:dead:beef:cafe:1234",
    });
    const env = { NODE_ENV: "test", RATE_LIMIT_TRUSTED_PROXY: "dev-headers" };

    expect(extractTrustedAuditIp(req1, env)).toBe("2001:db8:0:1::aaaa");
    expect(extractTrustedAuditIp(req2, env)).toBe(
      "2001:db8:0:1:dead:beef:cafe:1234"
    );

    const bucket1 = extractRateLimitIpBucket(req1, env);
    const bucket2 = extractRateLimitIpBucket(req2, env);
    expect(bucket1).toBe("v6:2001:0db8:0000:0001::/64");
    expect(bucket2).toBe(bucket1);
    expect(toRateLimitIpBucket("198.51.100.42")).toBe("v4:198.51.100.42");
  });

  it("requires actual VERCEL=1 in production — never trusts vercel config string alone", () => {
    expect(
      resolveTrustedProxyMode({
        NODE_ENV: "production",
        VERCEL: undefined,
        RATE_LIMIT_TRUSTED_PROXY: "auto",
      })
    ).toBe("unverified");

    expect(
      resolveTrustedProxyMode({
        NODE_ENV: "production",
        VERCEL: undefined,
        RATE_LIMIT_TRUSTED_PROXY: "vercel",
      })
    ).toBe("unverified");

    expect(
      resolveTrustedProxyMode({
        NODE_ENV: "production",
        VERCEL: "1",
        RATE_LIMIT_TRUSTED_PROXY: "dev-headers",
      })
    ).toBe("unverified");

    expect(
      resolveTrustedProxyMode({
        NODE_ENV: "production",
        VERCEL: "1",
        RATE_LIMIT_TRUSTED_PROXY: "auto",
      })
    ).toBe("vercel");

    expect(
      resolveTrustedProxyMode({
        NODE_ENV: "production",
        VERCEL: "1",
        RATE_LIMIT_TRUSTED_PROXY: "vercel",
      })
    ).toBe("vercel");
  });

  it("returns null in unverified production mode even if forwarding headers exist", () => {
    const req = reqWithHeaders({
      "x-real-ip": "198.51.100.5",
      "x-vercel-forwarded-for": "198.51.100.5",
      "x-forwarded-for": "198.51.100.5",
    });
    const fakeProdOutsideVercel = {
      NODE_ENV: "production",
      VERCEL: "0",
      RATE_LIMIT_TRUSTED_PROXY: "vercel",
    };

    expect(extractTrustedAuditIp(req, fakeProdOutsideVercel)).toBeNull();
    expect(extractRateLimitIpBucket(req, fakeProdOutsideVercel)).toBeNull();
  });

  it("rejects conflicting trusted IP headers and multi-hop chains in Vercel mode", () => {
    const vercelEnv = {
      NODE_ENV: "production",
      VERCEL: "1",
      RATE_LIMIT_TRUSTED_PROXY: "vercel",
    };

    const conflicting = reqWithHeaders({
      "x-real-ip": "198.51.100.1",
      "x-vercel-forwarded-for": "198.51.100.2",
    });
    expect(extractTrustedAuditIp(conflicting, vercelEnv)).toBeNull();
    expect(extractRateLimitIpBucket(conflicting, vercelEnv)).toBeNull();

    const multiHop = reqWithHeaders({
      "x-forwarded-for": "198.51.100.1, 10.0.0.1",
    });
    expect(extractTrustedAuditIp(multiHop, vercelEnv)).toBeNull();
    expect(extractRateLimitIpBucket(multiHop, vercelEnv)).toBeNull();

    const matchingAfterCanonicalization = reqWithHeaders({
      "x-real-ip": "::ffff:198.51.100.1",
      "x-vercel-forwarded-for": "198.51.100.1",
      "x-forwarded-for": "198.51.100.1",
    });
    expect(
      extractTrustedAuditIp(matchingAfterCanonicalization, vercelEnv)
    ).toBe("198.51.100.1");
    expect(
      extractRateLimitIpBucket(matchingAfterCanonicalization, vercelEnv)
    ).toBe("v4:198.51.100.1");

    const missingHeaders = reqWithHeaders({});
    expect(extractTrustedAuditIp(missingHeaders, vercelEnv)).toBeNull();
    expect(extractRateLimitIpBucket(missingHeaders, vercelEnv)).toBeNull();
  });

  it("enforces bare-IP-only parsing in Vercel mode while keeping parseCanonicalIp flexible", () => {
    const vercelEnv = {
      NODE_ENV: "production",
      VERCEL: "1",
      RATE_LIMIT_TRUSTED_PROXY: "vercel",
    };

    // Valid bare IPv4 & IPv6 accepted in Vercel mode
    const bareV4 = reqWithHeaders({ "x-real-ip": "198.51.100.10" });
    expect(extractTrustedAuditIp(bareV4, vercelEnv)).toBe("198.51.100.10");
    expect(extractRateLimitIpBucket(bareV4, vercelEnv)).toBe("v4:198.51.100.10");

    const bareV6 = reqWithHeaders({ "x-real-ip": "2001:0db8::1" });
    expect(extractTrustedAuditIp(bareV6, vercelEnv)).toBe("2001:db8::1");
    expect(extractRateLimitIpBucket(bareV6, vercelEnv)).toBe(
      "v6:2001:0db8:0000:0000::/64"
    );

    // Non-bare forms rejected strictly in Vercel mode
    const rejectedHeaders = [
      " 198.51.100.10", // leading whitespace
      "198.51.100.10 ", // trailing whitespace
      "198.51.100.10:8080", // port suffix on IPv4
      "[2001:db8::1]", // bracketed IPv6
      "[2001:db8::1]:443", // bracketed IPv6 with port
      "198.51.100.10, 10.0.0.1", // comma-separated chain
      "2001:db8::1%eth0", // zone identifier
      "not-an-ip", // malformed / non-IP
      "", // empty present header
    ];

    for (const rawValue of rejectedHeaders) {
      expect(parseStrictBareIp(rawValue)).toBeNull();
      const rawReq = rawReqWithHeaders({ "x-real-ip": rawValue });
      expect(extractTrustedAuditIp(rawReq, vercelEnv)).toBeNull();
      expect(extractRateLimitIpBucket(rawReq, vercelEnv)).toBeNull();
    }

    // Even if another header is valid bare IP, one invalid Vercel header fails closed
    const mixedReq = rawReqWithHeaders({
      "x-real-ip": "198.51.100.10",
      "x-forwarded-for": "198.51.100.10:443",
    });
    expect(extractTrustedAuditIp(mixedReq, vercelEnv)).toBeNull();
    expect(extractRateLimitIpBucket(mixedReq, vercelEnv)).toBeNull();

    // General-purpose parseCanonicalIp preserves bracket/port parsing
    expect(parseCanonicalIp(" 198.51.100.10 ")).toBe("198.51.100.10");
    expect(parseCanonicalIp("198.51.100.10:8080")).toBe("198.51.100.10");
    expect(parseCanonicalIp("[2001:db8::1]:443")).toBe("2001:db8::1");
  });
});
