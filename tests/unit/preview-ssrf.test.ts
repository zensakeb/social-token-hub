import crypto from "node:crypto";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import {
  PreviewContentError,
  PreviewDnsError,
  PreviewRedirectError,
  PreviewTimeoutError,
  PreviewTransportError,
  UnsafePreviewUrlError,
  assertPublicHttpsUrl,
  fetchLinkPreview,
  fetchPreviewWithOptions,
  isPublicRoutableIp,
} from "@/lib/preview";

function derLen(len: number): Buffer {
  if (len < 128) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

function derOid(bytes: number[]): Buffer {
  return tlv(0x06, Buffer.from(bytes));
}

function derInt(buf: Buffer): Buffer {
  const positive = buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf;
  return tlv(0x02, positive);
}

function derUtf8(s: string): Buffer {
  return tlv(0x0c, Buffer.from(s, "utf8"));
}

function createSelfSignedSanCert(dnsNames: string[]): {
  keyPem: string;
  certPem: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const sha256WithRsa = tlv(
    0x30,
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    Buffer.from([0x05, 0x00])
  );
  const subject = tlv(
    0x30,
    tlv(0x31, tlv(0x30, derOid([0x55, 0x04, 0x03]), derUtf8(dnsNames[0])))
  );
  const validity = tlv(
    0x30,
    tlv(0x17, Buffer.from("250101000000Z")),
    tlv(0x17, Buffer.from("350101000000Z"))
  );
  const sanSeq = tlv(
    0x30,
    ...dnsNames.map((dns) => tlv(0x82, Buffer.from(dns, "ascii")))
  );
  const sanExt = tlv(0x30, derOid([0x55, 0x1d, 0x11]), tlv(0x04, sanSeq));
  const basicConstraintsExt = tlv(
    0x30,
    derOid([0x55, 0x1d, 0x13]),
    Buffer.from([0x01, 0x01, 0xff]),
    tlv(0x04, tlv(0x30, Buffer.from([0x01, 0x01, 0xff])))
  );
  const extensions = tlv(0xa3, tlv(0x30, basicConstraintsExt, sanExt));
  const serial = derInt(crypto.randomBytes(8));

  const tbsCertificate = tlv(
    0x30,
    tlv(0xa0, Buffer.from([0x02, 0x01, 0x02])),
    serial,
    sha256WithRsa,
    subject,
    validity,
    subject,
    spki,
    extensions
  );
  const signature = crypto.sign("sha256", tbsCertificate, privateKey);
  const certDer = tlv(
    0x30,
    tbsCertificate,
    sha256WithRsa,
    tlv(0x03, Buffer.concat([Buffer.from([0]), signature]))
  );
  const b64 = certDer.toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  return {
    keyPem,
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  };
}

interface StartedTlsFixture {
  server: https.Server;
  port: number;
  host: string;
  certPem: string;
  connections: Array<{
    hostHeader: string | undefined;
    sniServername: string | false | null | undefined;
    localAddress: string | undefined;
    url: string | undefined;
  }>;
}

const openServers: https.Server[] = [];

async function startTlsServer(
  host: string,
  certDnsNames: string[],
  handler: (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse
  ) => void,
  listenPort = 0
): Promise<StartedTlsFixture> {
  const { keyPem, certPem } = createSelfSignedSanCert(certDnsNames);
  const connections: StartedTlsFixture["connections"] = [];

  const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    const tlsSocket = req.socket as import("node:tls").TLSSocket;
    connections.push({
      hostHeader: req.headers.host,
      sniServername: tlsSocket.servername,
      localAddress: tlsSocket.localAddress,
      url: req.url,
    });
    handler(req, res);
  });

  openServers.push(server);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    server,
    port: addr.port,
    host,
    certPem,
    connections,
  };
}

afterAll(async () => {
  await Promise.all(
    openServers.map(
      (srv) =>
        new Promise<void>((resolve) => {
          srv.close(() => resolve());
        })
    )
  );
});

describe("preview SSRF defense: address classification", () => {
  it("allows globally routable public IPv4 and IPv6 addresses", () => {
    expect(isPublicRoutableIp("93.184.216.34")).toBe(true);
    expect(isPublicRoutableIp("1.1.1.1")).toBe(true);
    expect(isPublicRoutableIp("8.8.8.8")).toBe(true);
    expect(isPublicRoutableIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(true);
    expect(isPublicRoutableIp("2400:cb00:2048:1::c629:d7a2")).toBe(true);
  });

  it("blocks all private, loopback, link-local, shared, reserved, documentation, benchmarking, and multicast IPv4 ranges", () => {
    const blockedIpv4 = [
      "0.0.0.0",
      "0.10.20.30",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.0.0.2",
      "127.255.255.254",
      "169.254.169.254",
      "169.254.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.254",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
    ];
    for (const ip of blockedIpv4) {
      expect(isPublicRoutableIp(ip)).toBe(false);
    }
  });

  it("blocks non-global IPv6, expanded IPv6, and IPv4-mapped IPv6 variants without prefix shortcuts", () => {
    const blockedIpv6 = [
      "::",
      "0:0:0:0:0:0:0:0",
      "::1",
      "0:0:0:0:0:0:0:1",
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "::127.0.0.1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:127.0.0.1",
      "0000:0000:0000:0000:0000:ffff:c0a8:0101",
      "::ffff:93.184.216.34",
      "::ffff:0:127.0.0.1",
      "64:ff9b::127.0.0.1",
      "64:ff9b:1::1",
      "100::1",
      "2001::1",
      "2001:2::1",
      "2001:3::1",
      "2001:4:112::1",
      "2001:10::1",
      "2001:20::1",
      "2001:db8::1",
      "3fff::1",
      "2002:7f00:1::",
      "5f00::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fec0::1",
      "ff00::1",
      "ff02::1",
      "4000::1",
    ];
    for (const ip of blockedIpv6) {
      expect(isPublicRoutableIp(ip)).toBe(false);
    }
  });

  it("blocks malformed addresses, zone IDs, unsafe URL forms, trailing-dot internal hosts, and non-443 ports", async () => {
    const malformedIps = [
      "",
      "not-an-ip",
      "127.0.0.1:443",
      "fe80::1%eth0",
      "[::1%lo0]",
      " 93.184.216.34 ",
      "0177.0.0.1",
      "999.1.1.1",
    ];
    for (const bad of malformedIps) {
      expect(isPublicRoutableIp(bad)).toBe(false);
    }

    const badUrls = [
      "not-a-url",
      "http://example.com/post/1",
      "ftp://example.com/post/1",
      "https://user:pass@example.com/post/1",
      "https://example.com:8443/post/1",
      "https://localhost/post/1",
      "https://localhost./post/1",
      "https://sub.localhost/post/1",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://metadata.google.internal./computeMetadata/v1/",
      "https://api.internal/secret",
      "https://printer.local/status",
      "https://redis/keys",
      "https://example..com/post/1",
      "https://127.0.0.1/post/1",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/post/1",
      "https://[0:0:0:0:0:0:0:1]/post/1",
      "https://[0:0:0:0:0:ffff:127.0.0.1]/post/1",
      "https://[fe80::1%25eth0]/post/1",
    ];
    for (const badUrl of badUrls) {
      await expect(assertPublicHttpsUrl(badUrl)).rejects.toBeInstanceOf(
        UnsafePreviewUrlError
      );
      await expect(fetchLinkPreview(badUrl)).rejects.toBeInstanceOf(
        UnsafePreviewUrlError
      );
    }
  });
});

describe("preview SSRF defense: fail-closed DNS validation", () => {
  it("fails closed on DNS error, empty response, mixed public/private answers, and invalid resolver output without connecting", async () => {
    await expect(
      assertPublicHttpsUrl("https://failing.example.test/post/1", {
        resolveAddresses: async () => {
          throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
        },
      })
    ).rejects.toBeInstanceOf(PreviewDnsError);

    await expect(
      assertPublicHttpsUrl("https://empty.example.test/post/1", {
        resolveAddresses: async () => [],
      })
    ).rejects.toBeInstanceOf(PreviewDnsError);

    await expect(
      assertPublicHttpsUrl("https://mixed-v4.example.test/post/1", {
        resolveAddresses: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "169.254.169.254", family: 4 },
        ],
      })
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    await expect(
      assertPublicHttpsUrl("https://mixed-v6.example.test/post/1", {
        resolveAddresses: async () => [
          { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
          { address: "0:0:0:0:0:ffff:127.0.0.1", family: 6 },
        ],
      })
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    await expect(
      assertPublicHttpsUrl("https://corrupt-dns.example.test/post/1", {
        resolveAddresses: async () => [
          { address: "not-an-ip", family: 4 },
        ],
      })
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    // Ensure fetchPreviewWithOptions never triggers a socket connection when DNS rejects
    const blockedServer = await startTlsServer(
      "127.0.0.1",
      ["mixed.example.test"],
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<title>Should Never Connect</title>");
      }
    );

    await expect(
      fetchPreviewWithOptions(
        `https://mixed.example.test:${blockedServer.port}/post/1`,
        {
          allowNonStandardPort: true,
          ca: blockedServer.certPem,
          isIpAllowed: (ip) => ip === "93.184.216.34" || ip === "127.0.0.1",
          resolveAddresses: async () => [
            { address: "127.0.0.1", family: 4 },
            { address: "10.0.0.5", family: 4 },
          ],
        }
      )
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    expect(blockedServer.connections).toHaveLength(0);
  });

  it("public fetchLinkPreview fails closed safely on DNS errors without breaking campaign creation fallback", async () => {
    const result = await fetchLinkPreview(
      "https://nonexistent.invalid/watch?v=dQw4w9WgXcQ"
    );
    expect(result).toEqual({
      platform: "OTHER",
      previewImageUrl: null,
      previewTitle: null,
    });
  });
});

describe("preview SSRF defense: real IP-pinned HTTPS sockets, SNI, Host, cert verification, and DNS rebinding", () => {
  it("pins the outbound TCP/TLS socket to the single validated IP, preserves Host/SNI, enforces TLS cert SAN, and defeats DNS rebinding", async () => {
    const pinnedServer = await startTlsServer(
      "127.0.0.1",
      ["preview.example.test"],
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          '<html><head><meta property="og:title" content="Pinned Preview OK"><meta property="og:image" content="https://cdn.example.test/img.jpg"></head></html>'
        );
      }
    );

    const reboundTrapServer = await startTlsServer(
      "127.0.0.2",
      ["preview.example.test"],
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<title>REBOUND TRAP HIT</title>");
      },
      pinnedServer.port
    );

    // DNS simulates a rebinding attack: returns 127.0.0.1 on first call, then flips to 127.0.0.2
    let dnsCalls = 0;
    const rebindingResolver = async () => {
      dnsCalls += 1;
      if (dnsCalls === 1) {
        return [{ address: "127.0.0.1", family: 4 }];
      }
      return [{ address: "127.0.0.2", family: 4 }];
    };

    const outcome = await fetchPreviewWithOptions(
      `https://preview.example.test:${pinnedServer.port}/post/123`,
      {
        allowNonStandardPort: true,
        ca: pinnedServer.certPem,
        isIpAllowed: (ip) => ip === "127.0.0.1" || ip === "127.0.0.2",
        resolveAddresses: rebindingResolver,
      }
    );

    // DNS was resolved only ONCE for this hop, so rebinding had no second lookup to hijack
    expect(dnsCalls).toBe(1);
    expect(outcome.pinnedAddresses).toEqual(["127.0.0.1"]);
    expect(outcome.result.previewTitle).toBe("Pinned Preview OK");
    expect(outcome.result.previewImageUrl).toBe(
      "https://cdn.example.test/img.jpg"
    );

    // Actual socket landed on 127.0.0.1 with Host and SNI preserved; trap on 127.0.0.2 received 0 connections
    expect(pinnedServer.connections).toHaveLength(1);
    expect(pinnedServer.connections[0].localAddress).toBe("127.0.0.1");
    expect(pinnedServer.connections[0].hostHeader).toBe(
      `preview.example.test:${pinnedServer.port}`
    );
    expect(pinnedServer.connections[0].sniServername).toBe(
      "preview.example.test"
    );
    expect(reboundTrapServer.connections).toHaveLength(0);

    // TLS hostname mismatch MUST fail verification even when connected to valid CA cert on pinned IP
    await expect(
      fetchPreviewWithOptions(
        `https://wrong.example.test:${pinnedServer.port}/post/123`,
        {
          allowNonStandardPort: true,
          ca: pinnedServer.certPem,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: async () => [{ address: "127.0.0.1", family: 4 }],
        }
      )
    ).rejects.toBeInstanceOf(PreviewTransportError);
  });
});

describe("preview SSRF defense: manual redirects and resource limits", () => {
  it("follows validated multi-hop redirects (and relative locations) pinning each hop independently, while blocking unsafe redirects, loops, and excess hops", async () => {
    const hop2Target = await startTlsServer(
      "127.0.0.2",
      ["target.example.test"],
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<title>Final Hop Title</title>");
      }
    );

    const hop1Origin = await startTlsServer(
      "127.0.0.1",
      ["origin.example.test"],
      (req, res) => {
        if (req.url === "/step1") {
          res.writeHead(302, { Location: "/step2" });
          res.end();
          return;
        }
        if (req.url === "/step2") {
          res.writeHead(307, {
            Location: `https://target.example.test:${hop2Target.port}/final`,
          });
          res.end();
          return;
        }
        if (req.url === "/to-private-ip") {
          res.writeHead(302, { Location: "https://127.0.0.1/admin" });
          res.end();
          return;
        }
        if (req.url === "/to-prohibited-host") {
          res.writeHead(302, {
            Location: "https://metadata.google.internal/computeMetadata/v1/",
          });
          res.end();
          return;
        }
        if (req.url === "/to-http") {
          res.writeHead(302, { Location: "http://target.example.test/plain" });
          res.end();
          return;
        }
        if (req.url === "/loop-a") {
          res.writeHead(302, { Location: "/loop-b" });
          res.end();
          return;
        }
        if (req.url === "/loop-b") {
          res.writeHead(302, { Location: "/loop-a" });
          res.end();
          return;
        }
        res.writeHead(302, { Location: `${req.url}-next` });
        res.end();
      }
    );

    const resolvedHosts: string[] = [];
    const resolveHost = async (hostname: string) => {
      resolvedHosts.push(hostname);
      if (hostname === "origin.example.test") {
        return [{ address: "127.0.0.1", family: 4 }];
      }
      if (hostname === "target.example.test") {
        return [{ address: "127.0.0.2", family: 4 }];
      }
      throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    };

    const okRedirect = await fetchPreviewWithOptions(
      `https://origin.example.test:${hop1Origin.port}/step1`,
      {
        allowNonStandardPort: true,
        ca: [hop1Origin.certPem, hop2Target.certPem],
        isIpAllowed: (ip) => ip === "127.0.0.1" || ip === "127.0.0.2",
        resolveAddresses: resolveHost,
      }
    );

    expect(resolvedHosts).toEqual([
      "origin.example.test",
      "origin.example.test",
      "target.example.test",
    ]);
    expect(okRedirect.pinnedAddresses).toEqual([
      "127.0.0.1",
      "127.0.0.1",
      "127.0.0.2",
    ]);
    expect(okRedirect.result.previewTitle).toBe("Final Hop Title");
    expect(hop2Target.connections).toHaveLength(1);
    expect(hop2Target.connections[0].localAddress).toBe("127.0.0.2");

    // Redirect to private IP literal (using strict policy for destination check on localhost DNS only? use real isPublicRoutableIp for redirect-to-metadata & redirect-to-http!)
    await expect(
      fetchPreviewWithOptions(
        `https://origin.example.test:${hop1Origin.port}/to-prohibited-host`,
        {
          allowNonStandardPort: true,
          ca: hop1Origin.certPem,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: resolveHost,
        }
      )
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    // Redirect to HTTP downgrade
    await expect(
      fetchPreviewWithOptions(
        `https://origin.example.test:${hop1Origin.port}/to-http`,
        {
          allowNonStandardPort: true,
          ca: hop1Origin.certPem,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: resolveHost,
        }
      )
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    // Redirect to 10.0.0.1 private IP literal must never trigger a socket connection
    const privateRedirectOrigin = await startTlsServer(
      "127.0.0.1",
      ["origin2.example.test"],
      (_req, res) => {
        res.writeHead(302, { Location: "https://10.0.0.1/secret" });
        res.end();
      }
    );
    await expect(
      fetchPreviewWithOptions(
        `https://origin2.example.test:${privateRedirectOrigin.port}/`,
        {
          allowNonStandardPort: true,
          ca: privateRedirectOrigin.certPem,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: async () => [{ address: "127.0.0.1", family: 4 }],
        }
      )
    ).rejects.toBeInstanceOf(UnsafePreviewUrlError);

    // Redirect loop stops immediately with PreviewRedirectError
    const beforeLoopConns = hop1Origin.connections.length;
    await expect(
      fetchPreviewWithOptions(
        `https://origin.example.test:${hop1Origin.port}/loop-a`,
        {
          allowNonStandardPort: true,
          ca: hop1Origin.certPem,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: resolveHost,
        }
      )
    ).rejects.toBeInstanceOf(PreviewRedirectError);
    // Only 2 connections (/loop-a, /loop-b) made before detecting loop back to /loop-a
    expect(hop1Origin.connections.length - beforeLoopConns).toBe(2);

    // Excessive redirects (> maxRedirects=2 -> stops after 3rd redirect response)
    const beforeExcessConns = hop1Origin.connections.length;
    await expect(
      fetchPreviewWithOptions(
        `https://origin.example.test:${hop1Origin.port}/chain`,
        {
          allowNonStandardPort: true,
          maxRedirects: 2,
          ca: hop1Origin.certPem,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: resolveHost,
        }
      )
    ).rejects.toBeInstanceOf(PreviewRedirectError);
    expect(hop1Origin.connections.length - beforeExcessConns).toBe(3);
  });

  it("enforces timeout, strict Content-Type checks, and exact byte-budget chunk slicing", async () => {
    const resourceServer = await startTlsServer(
      "127.0.0.1",
      ["resources.example.test"],
      (req, res) => {
        if (req.url === "/slow") {
          // Intentionally never finishes headers before timeoutMs
          return;
        }
        if (req.url === "/no-ct") {
          res.writeHead(200);
          res.end("<title>No Content Type</title>");
          return;
        }
        if (req.url === "/json") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.url === "/oversized") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          const head = "<title>CutHere</title>";
          res.write(head);
          res.write("A".repeat(120));
          res.end();
          return;
        }
        if (req.url === "/exact") {
          const payload = "<title>ExactSize</title>";
          res.writeHead(200, { "Content-Type": "application/xhtml+xml" });
          res.end(payload);
          return;
        }
        res.writeHead(404);
        res.end();
      }
    );

    const commonOpts = {
      allowNonStandardPort: true,
      ca: resourceServer.certPem,
      isIpAllowed: (ip: string) => ip === "127.0.0.1",
      resolveAddresses: async () => [{ address: "127.0.0.1", family: 4 }],
    };

    await expect(
      fetchPreviewWithOptions(
        `https://resources.example.test:${resourceServer.port}/slow`,
        { ...commonOpts, timeoutMs: 120 }
      )
    ).rejects.toBeInstanceOf(PreviewTimeoutError);

    await expect(
      fetchPreviewWithOptions(
        `https://resources.example.test:${resourceServer.port}/no-ct`,
        commonOpts
      )
    ).rejects.toBeInstanceOf(PreviewContentError);

    await expect(
      fetchPreviewWithOptions(
        `https://resources.example.test:${resourceServer.port}/json`,
        commonOpts
      )
    ).rejects.toBeInstanceOf(PreviewContentError);

    // Oversized: second chunk (120 bytes) is sliced cleanly to exact remaining budget (maxHtmlBytes=32)
    const oversized = await fetchPreviewWithOptions(
      `https://resources.example.test:${resourceServer.port}/oversized`,
      { ...commonOpts, maxHtmlBytes: 32 }
    );
    expect(oversized.result.previewTitle).toBe("CutHere");

    // Exact boundary: maxHtmlBytes === payload.length reads complete HTML cleanly
    const exactPayload = "<title>ExactSize</title>";
    const exact = await fetchPreviewWithOptions(
      `https://resources.example.test:${resourceServer.port}/exact`,
      { ...commonOpts, maxHtmlBytes: Buffer.byteLength(exactPayload, "utf8") }
    );
    expect(exact.result.previewTitle).toBe("ExactSize");
  });

  it("bounds DNS resolution by end-to-end deadline, blocks post-timeout sockets, honors pre-aborted signals, and cleans up abort listeners", async () => {
    const server = await startTlsServer(
      "127.0.0.1",
      ["dns-deadline.example.test"],
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<title>DNS Completed In Time</title>");
      }
    );

    const trackListeners = (controller: AbortController) => {
      let active = 0;
      const origAdd = controller.signal.addEventListener.bind(controller.signal);
      const origRemove = controller.signal.removeEventListener.bind(
        controller.signal
      );
      controller.signal.addEventListener = ((
        type: string,
        listener: EventListenerOrEventListenerObject,
        opts?: boolean | AddEventListenerOptions
      ) => {
        active += 1;
        return origAdd(type, listener, opts);
      }) as typeof controller.signal.addEventListener;
      controller.signal.removeEventListener = ((
        type: string,
        listener: EventListenerOrEventListenerObject,
        opts?: boolean | EventListenerOptions
      ) => {
        active = Math.max(0, active - 1);
        return origRemove(type, listener, opts);
      }) as typeof controller.signal.removeEventListener;
      return () => active;
    };

    // 1. DNS completing before deadline proceeds normally & cleans up listener
    const okController = new AbortController();
    const getOkActive = trackListeners(okController);
    const fastOutcome = await fetchPreviewWithOptions(
      `https://dns-deadline.example.test:${server.port}/fast`,
      {
        allowNonStandardPort: true,
        ca: server.certPem,
        timeoutMs: 2_000,
        signal: okController.signal,
        isIpAllowed: (ip) => ip === "127.0.0.1",
        resolveAddresses: async () => {
          await new Promise((r) => setTimeout(r, 15));
          return [{ address: "127.0.0.1", family: 4 }];
        },
      }
    );
    expect(fastOutcome.result.previewTitle).toBe("DNS Completed In Time");
    expect(server.connections).toHaveLength(1);
    expect(getOkActive()).toBe(0);

    // Also verify assertPublicHttpsUrl cleans up external signal listener on DNS completion and failure
    const assertOkCtrl = new AbortController();
    const getAssertOkActive = trackListeners(assertOkCtrl);
    await expect(
      assertPublicHttpsUrl("https://dns-deadline.example.test/p", {
        signal: assertOkCtrl.signal,
        resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }],
      })
    ).resolves.toBeInstanceOf(URL);
    expect(getAssertOkActive()).toBe(0);

    const assertErrCtrl = new AbortController();
    const getAssertErrActive = trackListeners(assertErrCtrl);
    await expect(
      assertPublicHttpsUrl("https://dns-deadline.example.test/p", {
        signal: assertErrCtrl.signal,
        resolveAddresses: async () => {
          throw Object.assign(new Error("EAI_AGAIN"), { code: "EAI_AGAIN" });
        },
      })
    ).rejects.toBeInstanceOf(PreviewDnsError);
    expect(getAssertErrActive()).toBe(0);

    // 2. DNS pending past deadline rejects promptly with PreviewTimeoutError, and late settlement never connects
    const connsBeforeStall = server.connections.length;
    let resolveStalledDns!: (value: Array<{ address: string; family: number }>) => void;
    const stalledPromise = new Promise<Array<{ address: string; family: number }>>(
      (resolve) => {
        resolveStalledDns = resolve;
      }
    );

    const startedAt = Date.now();
    await expect(
      fetchPreviewWithOptions(
        `https://dns-deadline.example.test:${server.port}/stalled`,
        {
          allowNonStandardPort: true,
          ca: server.certPem,
          timeoutMs: 80,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: () => stalledPromise,
        }
      )
    ).rejects.toBeInstanceOf(PreviewTimeoutError);
    expect(Date.now() - startedAt).toBeLessThan(1_000);

    // Simulate late DNS answer arriving after timeout; must not trigger a socket connection
    resolveStalledDns([{ address: "127.0.0.1", family: 4 }]);
    await new Promise((r) => setTimeout(r, 40));
    expect(server.connections.length).toBe(connsBeforeStall);

    // 3. Stalled redirect-hop DNS also respects the remaining end-to-end deadline
    const redirectServer = await startTlsServer(
      "127.0.0.1",
      ["redir-dns.example.test"],
      (_req, res) => {
        res.writeHead(302, {
          Location: `https://slow-hop2.example.test:${server.port}/final`,
        });
        res.end();
      }
    );
    await expect(
      fetchPreviewWithOptions(
        `https://redir-dns.example.test:${redirectServer.port}/start`,
        {
          allowNonStandardPort: true,
          ca: [redirectServer.certPem, server.certPem],
          timeoutMs: 120,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: async (host) => {
            if (host === "redir-dns.example.test") {
              return [{ address: "127.0.0.1", family: 4 }];
            }
            return new Promise(() => {
              // Never settles within deadline
            });
          },
        }
      )
    ).rejects.toBeInstanceOf(PreviewTimeoutError);

    // 4. Pre-aborted signal prevents DNS lookup and any socket attempt
    const preAborted = new AbortController();
    preAborted.abort();
    const getPreActive = trackListeners(preAborted);
    let dnsInvocations = 0;

    await expect(
      assertPublicHttpsUrl("https://dns-deadline.example.test/preaborted", {
        signal: preAborted.signal,
        resolveAddresses: async () => {
          dnsInvocations += 1;
          return [{ address: "93.184.216.34", family: 4 }];
        },
      })
    ).rejects.toBeInstanceOf(PreviewTimeoutError);

    await expect(
      fetchPreviewWithOptions(
        `https://dns-deadline.example.test:${server.port}/preaborted`,
        {
          allowNonStandardPort: true,
          ca: server.certPem,
          signal: preAborted.signal,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: async () => {
            dnsInvocations += 1;
            return [{ address: "127.0.0.1", family: 4 }];
          },
        }
      )
    ).rejects.toBeInstanceOf(PreviewTimeoutError);

    expect(dnsInvocations).toBe(0);
    expect(server.connections.length).toBe(connsBeforeStall);
    expect(getPreActive()).toBe(0);

    // 5. Synchronous abort inside resolveAddresses() with a never-settling promise rejects promptly without sockets or leaked listeners
    const connsBeforeSyncAbort = server.connections.length;
    const syncAbortCtrl = new AbortController();
    const getSyncActive = trackListeners(syncAbortCtrl);

    const syncStartedAt = Date.now();
    await expect(
      assertPublicHttpsUrl("https://dns-deadline.example.test/sync-abort", {
        signal: syncAbortCtrl.signal,
        resolveAddresses: () => {
          syncAbortCtrl.abort();
          return new Promise(() => {
            // Never settles
          });
        },
      })
    ).rejects.toBeInstanceOf(PreviewTimeoutError);
    expect(Date.now() - syncStartedAt).toBeLessThan(500);
    expect(getSyncActive()).toBe(0);

    const syncFetchCtrl = new AbortController();
    const getSyncFetchActive = trackListeners(syncFetchCtrl);
    await expect(
      fetchPreviewWithOptions(
        `https://dns-deadline.example.test:${server.port}/sync-abort`,
        {
          allowNonStandardPort: true,
          ca: server.certPem,
          signal: syncFetchCtrl.signal,
          isIpAllowed: (ip) => ip === "127.0.0.1",
          resolveAddresses: () => {
            syncFetchCtrl.abort();
            return new Promise(() => {
              // Never settles
            });
          },
        }
      )
    ).rejects.toBeInstanceOf(PreviewTimeoutError);
    expect(server.connections.length).toBe(connsBeforeSyncAbort);
    expect(getSyncFetchActive()).toBe(0);

    // 6. Resolver that does not abort synchronously succeeds normally and cleans up listeners
    const normalCtrl = new AbortController();
    const getNormalActive = trackListeners(normalCtrl);
    const normalOutcome = await fetchPreviewWithOptions(
      `https://dns-deadline.example.test:${server.port}/sync-ok`,
      {
        allowNonStandardPort: true,
        ca: server.certPem,
        signal: normalCtrl.signal,
        isIpAllowed: (ip) => ip === "127.0.0.1",
        resolveAddresses: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
      }
    );
    expect(normalOutcome.result.previewTitle).toBe("DNS Completed In Time");
    expect(server.connections.length).toBe(connsBeforeSyncAbort + 1);
    expect(getNormalActive()).toBe(0);
  });
});
