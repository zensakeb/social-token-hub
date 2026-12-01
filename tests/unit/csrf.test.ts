import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as envModule from "@/lib/env";
import { validateTrustedOrigin } from "@/lib/csrf";
import { config as proxyConfig, proxy } from "@/proxy";

function makeApiRequest(
  path: string,
  method: string,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(`http://127.0.0.1:3000${path}`, {
    method,
    headers,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("CSRF & Trusted-Origin protection (src/lib/csrf.ts + src/proxy.ts)", () => {
  it("configures Next.js 16 proxy matcher strictly on /api/:path*", () => {
    expect(proxyConfig).toEqual({
      matcher: ["/api/:path*"],
    });
  });

  it("allows GET, HEAD, and OPTIONS requests including cross-site Google OAuth callback", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const req = makeApiRequest("/api/auth/google/callback?code=123", method, {
        "sec-fetch-site": "cross-site",
        referer: "https://accounts.google.com/",
      });
      const res = proxy(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("allows POST, PUT, PATCH, DELETE from exact trusted origin without altering response", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const req = makeApiRequest("/api/auth/logout", method, {
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "same-origin",
      });
      const res = proxy(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("rejects cross-origin, prefix-spoofed, null, credentialed, path-bearing, and malformed Origin headers with 403", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const maliciousOrigins = [
      "https://evil.com",
      "http://127.0.0.1:3000.evil.com",
      "null",
      "NULL",
      "not-a-url",
      "ftp://127.0.0.1:3000",
      "http://127.0.0.1:3000/evil",
      "http://127.0.0.1:3000/",
      "http://127.0.0.1:3000?next=/admin",
      "http://127.0.0.1:3000#fragment",
      "http://user:pass@127.0.0.1:3000",
      "http://user@127.0.0.1:3000",
    ];

    for (const badOrigin of maliciousOrigins) {
      const req = makeApiRequest("/api/auth/logout", "POST", {
        origin: badOrigin,
      });
      const res = proxy(req);
      expect(res.status).toBe(403);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(await res.json()).toEqual({ error: "Cross-origin request rejected" });
    }

    expect(warnSpy).toHaveBeenCalledTimes(maliciousOrigins.length);
  });

  it("enforces exact canonical origin in production and rejects Host/X-Forwarded-Host, aliases, and preview domains", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Exact canonical production origin passes
    const okRes = proxy(
      makeApiRequest("/api/deposits", "POST", {
        origin: "https://app.example.com",
        "sec-fetch-site": "same-origin",
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("x-middleware-next")).toBe("1");

    // Production aliases, preview domains, and spoofed Host / X-Forwarded-Host must fail
    const rejectedCases: Array<Record<string, string>> = [
      {
        origin: "https://www.app.example.com",
        host: "www.app.example.com",
      },
      {
        origin: "https://backstage-git-feat.vercel.app",
        "x-forwarded-host": "backstage-git-feat.vercel.app",
      },
      {
        origin: "http://app.example.com",
        host: "app.example.com",
      },
      {
        origin: "https://app.example.com:8443",
        host: "app.example.com:8443",
      },
      {
        origin: "https://app.example.com.evil.com",
        "x-forwarded-host": "app.example.com.evil.com",
      },
      {
        origin: "http://localhost:3000",
        host: "localhost:3000",
      },
    ];

    for (const headers of rejectedCases) {
      const res = proxy(makeApiRequest("/api/auth/login", "POST", headers));
      expect(res.status).toBe(403);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("supports development loopback equivalence strictly preserving exact scheme and port", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://127.0.0.1:3000");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Exact sibling loopback passes (same http scheme + :3000 port)
    expect(
      proxy(
        makeApiRequest("/api/auth/ping", "POST", {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
        })
      ).status
    ).toBe(200);

    // Differing scheme or port fails
    for (const badLoopback of [
      "https://localhost:3000",
      "https://127.0.0.1:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3001",
      "http://localhost",
      "http://[::1]:3000",
    ]) {
      const res = proxy(
        makeApiRequest("/api/auth/ping", "POST", { origin: badLoopback })
      );
      expect(res.status).toBe(403);
    }
  });

  it("rejects trusted Origin when Sec-Fetch-Site is cross-site, same-site, or none", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    for (const badFetchSite of ["cross-site", "same-site", "none", ""]) {
      const res = proxy(
        makeApiRequest("/api/withdrawals", "POST", {
          origin: "http://127.0.0.1:3000",
          "sec-fetch-site": badFetchSite,
        })
      );
      expect(res.status).toBe(403);
    }
  });

  it("validates Referer parsed origin when Origin is absent and requires Sec-Fetch-Site when both are missing", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Legitimate Referer with path & query passes when Origin is absent
    const validRefRes = proxy(
      makeApiRequest("/api/admin/deposits", "PATCH", {
        referer: "http://127.0.0.1:3000/admin?tab=deposits",
        "sec-fetch-site": "same-origin",
      })
    );
    expect(validRefRes.status).toBe(200);

    // Untrusted / malformed / credentialed Referer fails
    for (const badRef of [
      "https://evil.com/phish",
      "not-a-valid-url",
      "http://user:pass@127.0.0.1:3000/admin",
    ]) {
      expect(
        proxy(
          makeApiRequest("/api/admin/deposits", "PATCH", { referer: badRef })
        ).status
      ).toBe(403);
    }

    // Both Origin & Referer absent: Sec-Fetch-Site: same-origin passes
    expect(
      proxy(
        makeApiRequest("/api/auth/ping", "POST", {
          "sec-fetch-site": "same-origin",
        })
      ).status
    ).toBe(200);

    // All three absent: rejected
    expect(proxy(makeApiRequest("/api/auth/logout", "POST")).status).toBe(403);

    // Explicit helper unit check confirms Host header never influences validation
    const check = validateTrustedOrigin(
      new NextRequest("https://attacker.com/api/auth/logout", {
        method: "POST",
        headers: {
          host: "attacker.com",
          "x-forwarded-host": "attacker.com",
          origin: "https://attacker.com",
        },
      }),
      { appUrl: "https://app.example.com", nodeEnv: "production" }
    );
    expect(check).toEqual({ ok: false, reason: "UNTRUSTED_ORIGIN" });
  });

  it("rejects leading and trailing whitespace around an otherwise trusted Origin", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    for (const paddedOrigin of [
      " http://127.0.0.1:3000",
      "http://127.0.0.1:3000 ",
      "\thttp://127.0.0.1:3000",
    ]) {
      // Direct raw-header check (bypasses Fetch Headers OWS trimming)
      const directResult = validateTrustedOrigin({
        method: "POST",
        headers: {
          get(name: string) {
            return name.toLowerCase() === "origin" ? paddedOrigin : null;
          },
        } as Headers,
      });
      expect(directResult).toEqual({ ok: false, reason: "MALFORMED_ORIGIN" });

      // Actual proxy() execution with unstripped Origin header value
      const req = makeApiRequest("/api/auth/logout", "POST");
      vi.spyOn(req.headers, "get").mockImplementation((name: string) =>
        name.toLowerCase() === "origin" ? paddedOrigin : null
      );
      const res = proxy(req);
      expect(res.status).toBe(403);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(await res.json()).toEqual({ error: "Cross-origin request rejected" });
    }
  });

  it("fails closed with structured 403 when environment configuration throws or NEXT_PUBLIC_APP_URL is invalid", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(envModule, "getEnv").mockImplementation(() => {
      throw new Error("Invalid environment configuration: secret JWT_SECRET missing");
    });

    const req = makeApiRequest("/api/auth/login", "POST", {
      origin: "http://127.0.0.1:3000",
      "sec-fetch-site": "same-origin",
    });

    const res = proxy(req);
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({ error: "Cross-origin request rejected" });
    expect(JSON.stringify(body)).not.toContain("JWT_SECRET");
    expect(warnSpy).toHaveBeenCalledWith(
      "CSRF_ORIGIN_REJECTED",
      expect.objectContaining({
        method: "POST",
        pathname: "/api/auth/login",
        reason: "INVALID_APP_URL_CONFIG",
      })
    );
  });
});
