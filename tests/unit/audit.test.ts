import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  AUDIT_METADATA_ALLOWLIST,
  MAX_AUDIT_METADATA_BYTES,
  MAX_AUDIT_USER_AGENT_LENGTH,
  extractRequestIdFromHeaders,
  generateRequestId,
  resolveRequestId,
  sanitizeAuditMetadata,
  sanitizeIpAddress,
  sanitizeUserAgent,
  tryWriteAuditLog,
  writeAuditLog,
  type AuditClient,
} from "@/lib/audit";
import { prisma } from "@/lib/db";

describe("Audit utility (src/lib/audit.ts)", () => {
  it("strips unknown keys while preserving allowlisted keys", () => {
    const sanitized = sanitizeAuditMetadata({
      reason: "Invalid bKash TrxID",
      statusCode: 400,
      arbitraryDebugBlob: "should-be-dropped",
      userEmailPrivate: "victim@example.com",
      nestedUnknownContainer: { foo: "bar" },
    });

    expect(sanitized).toEqual({
      reason: "Invalid bKash TrxID",
      statusCode: 400,
    });
  });

  it("intersects custom allowlist with global allowlist", () => {
    const sanitized = sanitizeAuditMetadata(
      {
        reason: "Manual review",
        statusCode: 200,
        sessionId: "sess-123",
      },
      new Set(["reason", "unknownCustomKey"])
    );

    expect(sanitized).toEqual({ reason: "Manual review" });
  });

  it("removes nested sensitive keys and scrubs sensitive string values including inside arrays", () => {
    const fakeJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.sIgNaTuReVaLuE12345";

    const sanitized = sanitizeAuditMetadata({
      reason: `Rejected Bearer my-secret-oauth-token on ${fakeJwt}`,
      amountTokens: 500,
      details: [
        `cookie sth_session=abc123def456; postgres://admin:superpass@host:5432/db`,
        {
          status: "ya29.a0AfH6SMBxSomeGoogleAccessTokenValue123456",
          passwordHash: "$2b$12$abcdef",
          refresh_token: "1//0gSecretRefreshToken",
          role: "USER",
        },
      ],
    });

    expect(sanitized).toEqual({
      reason: "[REDACTED]",
      amountTokens: 500,
      details: [
        "[REDACTED]",
        {
          status: "[REDACTED]",
          role: "USER",
        },
      ],
    });
  });

  it("rejects string values in numeric token fields", () => {
    const sanitized = sanitizeAuditMetadata({
      amountTokens: "not-a-number-secret-token" as unknown,
      feeTokens: 50,
    });

    expect(sanitized).toEqual({ feeTokens: 50 });
  });

  it("detects and scrubs base64 image and file payloads", () => {
    const fakeBase64DataUri =
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";
    const hugeBase64Chunk = "A".repeat(300);

    const sanitized = sanitizeAuditMetadata({
      reason: fakeBase64DataUri,
      source: hugeBase64Chunk,
      hasImage: true,
    });

    expect(sanitized).toEqual({
      reason: "[REDACTED]",
      source: "[REDACTED]",
      hasImage: true,
    });
  });

  it("enforces nesting depth limits", () => {
    const deep = {
      details: [
        {
          details: [
            {
              details: [{ reason: "too-deep" }],
            },
          ],
        },
      ],
    };

    const sanitized = sanitizeAuditMetadata(deep);
    const serialized = JSON.stringify(sanitized);
    expect(serialized).toContain("[MAX_DEPTH_EXCEEDED]");
    expect(serialized).not.toContain("too-deep");
  });

  it("caps oversized metadata payloads below MAX_AUDIT_METADATA_BYTES", () => {
    const bigDetails = Array.from({ length: 20 }, (_, idx) => ({
      reason: `Entry ${idx}: ` + "x".repeat(450),
      status: "DENIED",
    }));

    const sanitized = sanitizeAuditMetadata({ details: bigDetails });
    expect(sanitized).toEqual({
      truncated: true,
      originalBytes: expect.any(Number),
    });
    expect(
      Buffer.byteLength(JSON.stringify(sanitized), "utf8")
    ).toBeLessThanOrEqual(MAX_AUDIT_METADATA_BYTES);
  });

  it("validates IP addresses and rejects malformed values", () => {
    expect(sanitizeIpAddress("203.0.113.10")).toBe("203.0.113.10");
    expect(sanitizeIpAddress("[2001:db8::1]")).toBe("2001:db8::1");
    expect(sanitizeIpAddress("::ffff:198.51.100.10")).toBe("198.51.100.10");
    expect(sanitizeIpAddress("::ffff:c633:640a")).toBe("198.51.100.10");
    expect(sanitizeIpAddress("2001:db8::1%eth0")).toBeNull();
    expect(sanitizeIpAddress("127.0.0.1; DROP TABLE users")).toBeNull();
    expect(sanitizeIpAddress("not-an-ip")).toBeNull();
    expect(sanitizeIpAddress("")).toBeNull();
    expect(sanitizeIpAddress(null)).toBeNull();
  });

  it("strips control chars and truncates long user-agent strings", () => {
    const longUa = "Mozilla/5.0\r\nEvilHeader\t" + "A".repeat(400);
    const sanitized = sanitizeUserAgent(longUa);

    expect(sanitized).not.toBeNull();
    expect(sanitized?.length).toBe(MAX_AUDIT_USER_AGENT_LENGTH);
    expect(sanitized).not.toContain("\r");
    expect(sanitized).not.toContain("\n");
    expect(sanitizeUserAgent("   ")).toBeNull();
  });

  it("generates CSPRNG UUID request IDs and validates supplied request IDs", () => {
    const generated = generateRequestId();
    expect(generated).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );

    expect(resolveRequestId("req_abc-12345.ok")).toBe("req_abc-12345.ok");
    expect(resolveRequestId("short")).not.toBe("short");
    expect(resolveRequestId("bad\ninjection")).not.toBe("bad\ninjection");
    expect(resolveRequestId("<script>alert(1)</script>")).not.toContain("<");

    const headers = new Headers({ "x-request-id": "trace-987654321" });
    expect(extractRequestIdFromHeaders(headers)).toBe("trace-987654321");
  });

  it("writes sanitized record via default Prisma client", async () => {
    const createSpy = vi
      .spyOn(prisma.auditLog, "create")
      .mockResolvedValueOnce({ id: "audit-1" } as never);

    try {
      const created = await writeAuditLog({
        actorUserId: "user-1",
        affectedUserId: "user-2",
        action: "ADMIN_DEPOSIT_REVIEWED",
        entityType: "DEPOSIT_REQUEST",
        entityId: "dep-1",
        outcome: "SUCCESS",
        requestId: "req-valid-1234",
        ipAddress: "invalid-ip",
        userAgent: "Agent/" + "Z".repeat(300),
        metadata: {
          decision: "APPROVE",
          otpCode: "123456",
          unknownProp: "ignored",
        },
      });

      expect(created).toEqual({ id: "audit-1" });
      expect(createSpy).toHaveBeenCalledTimes(1);
      const callArg = createSpy.mock.calls[0]?.[0];
      expect(callArg?.data).toEqual({
        actorUserId: "user-1",
        affectedUserId: "user-2",
        action: "ADMIN_DEPOSIT_REVIEWED",
        entityType: "DEPOSIT_REQUEST",
        entityId: "dep-1",
        outcome: "SUCCESS",
        requestId: "req-valid-1234",
        ipAddress: null,
        userAgent: ("Agent/" + "Z".repeat(300)).slice(
          0,
          MAX_AUDIT_USER_AGENT_LENGTH
        ),
        metadata: {
          decision: "APPROVE",
        },
      });
    } finally {
      createSpy.mockRestore();
    }
  });

  it("supports passing an active Prisma transaction client", async () => {
    const txCreateMock = vi.fn().mockResolvedValueOnce({ id: "audit-tx-1" });
    const mockTx = {
      auditLog: {
        create: txCreateMock,
      },
    } as unknown as Prisma.TransactionClient;

    const result = await writeAuditLog(
      {
        action: "ADMIN_CLAIM_CLAWED_BACK",
        entityType: "TASK_CLAIM",
        entityId: "claim-1",
        outcome: "SUCCESS",
      },
      mockTx
    );

    expect(result).toEqual({ id: "audit-tx-1" });
    expect(txCreateMock).toHaveBeenCalledTimes(1);
    const arg = txCreateMock.mock.calls[0]?.[0];
    expect(arg.data.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  it("propagates database errors from writeAuditLog while tryWriteAuditLog explicitly catches best-effort failures", async () => {
    const failingClient = {
      auditLog: {
        create: vi.fn().mockRejectedValue(new Error("DB connection lost")),
      },
    } as unknown as AuditClient;

    await expect(
      writeAuditLog(
        {
          action: "WITHDRAWAL_REQUESTED",
          entityType: "WITHDRAWAL_REQUEST",
          outcome: "SUCCESS",
        },
        failingClient
      )
    ).rejects.toThrow("DB connection lost");

    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const bestEffort = await tryWriteAuditLog(
        {
          action: "AUTH_LOGIN",
          entityType: "USER",
          outcome: "DENIED",
        },
        failingClient
      );
      expect(bestEffort).toEqual({ ok: false, errorCode: "Error" });
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    } finally {
      consoleSpy.mockRestore();
    }

    expect(AUDIT_METADATA_ALLOWLIST.has("password")).toBe(false);
    expect(AUDIT_METADATA_ALLOWLIST.has("otpCode")).toBe(false);
  });
});
