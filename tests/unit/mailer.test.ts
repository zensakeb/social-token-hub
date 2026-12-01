import { afterEach, describe, expect, it, vi } from "vitest";

const { sendMailMock, createTransportMock } = vi.hoisted(() => {
  const sendMail = vi.fn();
  const createTransport = vi.fn(() => ({
    sendMail,
  }));
  return { sendMailMock: sendMail, createTransportMock: createTransport };
});

vi.mock("nodemailer", () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

import {
  MailerConfigurationError,
  MailerDeliveryError,
  assertOtpMailerReady,
  isCertainPreDataSmtpFailure,
  sendOtpEmail,
} from "@/lib/mailer";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  sendMailMock.mockReset();
  createTransportMock.mockClear();
});

describe("OTP mailer production fail-closed & error sanitization (src/lib/mailer.ts)", () => {
  it("fails closed in production when SMTP credentials are missing and never logs OTPs", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://test.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-upstash-token");
    vi.stubEnv("SMTP_USER", "");
    vi.stubEnv("SMTP_PASS", "");
    const infoSpy = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);

    expect(() => assertOtpMailerReady()).toThrow(MailerConfigurationError);

    await expect(
      sendOtpEmail({
        to: "victim@example.test",
        code: "654321",
        purpose: "WITHDRAWAL",
      })
    ).rejects.toThrow(MailerConfigurationError);

    expect(infoSpy).not.toHaveBeenCalled();
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it("preserves dev/test console fallback when credentials are missing outside production", async () => {
    for (const mode of ["development", "test"] as const) {
      vi.stubEnv("NODE_ENV", mode);
      vi.stubEnv("SMTP_USER", "");
      vi.stubEnv("SMTP_PASS", "");
      const infoSpy = vi
        .spyOn(console, "info")
        .mockImplementation(() => undefined);

      expect(assertOtpMailerReady().mode).toBe("dev-console");
      await sendOtpEmail({
        to: "dev@example.test",
        code: "123456",
        purpose: "REGISTER",
      });

      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(createTransportMock).not.toHaveBeenCalled();
      infoSpy.mockRestore();
    }
  });

  it("classifies pre-DATA vs ambiguous SMTP errors with table-driven rules and sanitizes thrown errors", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMTP_USER", "hub-sender@gmail.com");
    vi.stubEnv("SMTP_PASS", "super-secret-app-password");

    const table: Array<{
      label: string;
      input: unknown;
      expected: boolean;
    }> = [
      // Recognized pre-DATA commands
      { label: "CONN command", input: { command: "CONN", code: "ECONNECTION" }, expected: true },
      { label: "EHLO command", input: { command: "EHLO" }, expected: true },
      { label: "HELO command", input: { command: "helo" }, expected: true },
      { label: "STARTTLS command", input: { command: "STARTTLS" }, expected: true },
      { label: "AUTH command", input: { command: "AUTH", code: "EAUTH" }, expected: true },
      { label: "AUTH LOGIN command", input: { command: "AUTH LOGIN", code: "EAUTH" }, expected: true },
      { label: "AUTH PLAIN command", input: { command: "AUTH PLAIN" }, expected: true },
      { label: "AUTH XOAUTH2 command", input: { command: "AUTH XOAUTH2" }, expected: true },
      { label: "MAIL FROM command", input: { command: "MAIL FROM", code: "EENVELOPE" }, expected: true },
      { label: "RCPT TO command", input: { command: "RCPT TO", code: "EENVELOPE" }, expected: true },
      { label: "API command", input: { command: "API", code: "EENVELOPE" }, expected: true },

      // DATA command must ALWAYS return false across every error-code category
      { label: "DATA + EAUTH", input: { command: "DATA", code: "EAUTH" }, expected: false },
      { label: "DATA + EENVELOPE", input: { command: "DATA", code: "EENVELOPE" }, expected: false },
      { label: "DATA + EMESSAGE", input: { command: "DATA", code: "EMESSAGE" }, expected: false },
      { label: "DATA + ETIMEDOUT", input: { command: "DATA", code: "ETIMEDOUT" }, expected: false },
      { label: "DATA + ECONNECTION", input: { command: "DATA", code: "ECONNECTION" }, expected: false },
      { label: "DATA + ESOCKET", input: { command: "DATA", code: "ESOCKET" }, expected: false },
      { label: "DATA + EPROTOCOL", input: { command: "DATA", code: "EPROTOCOL" }, expected: false },
      { label: "DATA + ESTREAM", input: { command: "DATA", code: "ESTREAM" }, expected: false },

      // Unknown non-empty commands paired with recognized pre-DATA error codes must NOT fall through
      { label: "Unknown BDAT + EAUTH", input: { command: "BDAT", code: "EAUTH" }, expected: false },
      { label: "Unknown QUIT + ECONNREFUSED", input: { command: "QUIT", code: "ECONNREFUSED" }, expected: false },
      { label: "Unknown XCUSTOM + ENOTFOUND", input: { command: "XCUSTOM", code: "ENOTFOUND" }, expected: false },
      { label: "Unknown RSET + EDNS", input: { command: "RSET", code: "EDNS" }, expected: false },

      // Known pre-DATA error codes WITHOUT command
      { label: "No command + EAUTH", input: { code: "EAUTH" }, expected: true },
      { label: "No command + ENOAUTH", input: { code: "ENOAUTH" }, expected: true },
      { label: "No command + EOAUTH2", input: { code: "EOAUTH2" }, expected: true },
      { label: "No command + EDNS", input: { code: "EDNS" }, expected: true },
      { label: "No command + ETLS", input: { code: "ETLS" }, expected: true },
      { label: "No command + EREQUIRETLS", input: { code: "EREQUIRETLS" }, expected: true },
      { label: "No command + ECONFIG", input: { code: "ECONFIG" }, expected: true },
      { label: "No command + ENOTFOUND", input: { code: "ENOTFOUND" }, expected: true },
      { label: "No command + EAI_AGAIN", input: { code: "EAI_AGAIN" }, expected: true },
      { label: "No command + ECONNREFUSED", input: { code: "ECONNREFUSED" }, expected: true },

      // Generic socket/timeout/protocol/stream/connection errors & unknown errors -> false
      { label: "No command + ETIMEDOUT", input: { code: "ETIMEDOUT" }, expected: false },
      { label: "No command + ESOCKET", input: { code: "ESOCKET" }, expected: false },
      { label: "No command + ECONNECTION", input: { code: "ECONNECTION" }, expected: false },
      { label: "No command + EPROTOCOL", input: { code: "EPROTOCOL" }, expected: false },
      { label: "No command + ESTREAM", input: { code: "ESTREAM" }, expected: false },
      { label: "Unknown code", input: { code: "E_SOME_OTHER" }, expected: false },
      { label: "Generic Error", input: new Error("ambiguous timeout"), expected: false },
      { label: "Null input", input: null, expected: false },
    ];

    for (const row of table) {
      expect(isCertainPreDataSmtpFailure(row.input), row.label).toBe(row.expected);
    }

    // Pre-DATA rejection from nodemailer
    sendMailMock.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "535 Invalid credentials super-secret-app-password for recipient@example.test"
        ),
        { code: "EAUTH", command: "AUTH LOGIN" }
      )
    );

    let thrownPreData: unknown;
    try {
      await sendOtpEmail({
        to: "recipient@example.test",
        code: "777888",
        purpose: "DEPOSIT",
      });
    } catch (err) {
      thrownPreData = err;
    }

    expect(thrownPreData).toBeInstanceOf(MailerDeliveryError);
    const preDataErr = thrownPreData as MailerDeliveryError;
    expect(preDataErr.code).toBe("EAUTH");
    expect(preDataErr.certainNonDelivery).toBe(true);
    expect(preDataErr.message).not.toContain("super-secret-app-password");
    expect(preDataErr.message).not.toContain("recipient@example.test");
    expect(preDataErr.message).not.toContain("777888");

    // Ambiguous DATA timeout
    sendMailMock.mockRejectedValueOnce(
      Object.assign(new Error("Socket closed during DATA for recipient@example.test"), {
        code: "ETIMEDOUT",
        command: "DATA",
      })
    );

    let thrownAmbiguous: unknown;
    try {
      await sendOtpEmail({
        to: "recipient@example.test",
        code: "999000",
        purpose: "WITHDRAWAL",
      });
    } catch (err) {
      thrownAmbiguous = err;
    }

    expect(thrownAmbiguous).toBeInstanceOf(MailerDeliveryError);
    const ambiguousErr = thrownAmbiguous as MailerDeliveryError;
    expect(ambiguousErr.code).toBe("ETIMEDOUT");
    expect(ambiguousErr.certainNonDelivery).toBe(false);
    expect(ambiguousErr.message).not.toContain("recipient@example.test");
    expect(ambiguousErr.message).not.toContain("999000");
  });
});
