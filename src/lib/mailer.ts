import nodemailer from "nodemailer";
import type { OtpPurpose } from "@prisma/client";
import { getEnv } from "@/lib/env";

interface SendOtpEmailParams {
  to: string;
  code: string;
  purpose: OtpPurpose;
}

const PURPOSE_LABELS: Record<OtpPurpose, string> = {
  REGISTER: "Account Activation",
  DEPOSIT: "bKash Token Deposit",
  WITHDRAWAL: "bKash Withdrawal",
};

const PRE_DATA_SMTP_COMMANDS: ReadonlySet<string> = new Set([
  "CONN",
  "EHLO",
  "HELO",
  "STARTTLS",
  "AUTH",
  "AUTH PLAIN",
  "AUTH LOGIN",
  "AUTH XOAUTH2",
  "AUTH CRAM-MD5",
  "MAIL FROM",
  "RCPT TO",
  "API",
]);

const PRE_DATA_ERROR_CODES: ReadonlySet<string> = new Set([
  "EAUTH",
  "ENOAUTH",
  "EOAUTH2",
  "EDNS",
  "ETLS",
  "EREQUIRETLS",
  "ECONFIG",
]);

export class MailerConfigurationError extends Error {
  readonly code = "MAILER_NOT_CONFIGURED";

  constructor() {
    super("Email verification service is temporarily unavailable");
    this.name = "MailerConfigurationError";
  }
}

export class MailerDeliveryError extends Error {
  readonly code: string;
  readonly certainNonDelivery: boolean;

  constructor(code: string, certainNonDelivery: boolean) {
    super("Failed to deliver verification email");
    this.name = "MailerDeliveryError";
    this.code = code;
    this.certainNonDelivery = certainNonDelivery;
  }
}

function getRuntimeSmtpState(): {
  isProduction: boolean;
  smtpUser: string | undefined;
  smtpPass: string | undefined;
} {
  const env = getEnv();
  const nodeEnv = process.env.NODE_ENV ?? env.NODE_ENV;
  const rawUser =
    process.env.SMTP_USER !== undefined ? process.env.SMTP_USER : env.SMTP_USER;
  const rawPass =
    process.env.SMTP_PASS !== undefined ? process.env.SMTP_PASS : env.SMTP_PASS;

  const smtpUser = rawUser?.trim() || undefined;
  const smtpPass = rawPass?.trim() || undefined;

  return {
    isProduction: nodeEnv === "production",
    smtpUser,
    smtpPass,
  };
}

/**
 * Conservatively determines whether an SMTP transport error definitely occurred
 * before message DATA was transmitted (never treating ambiguous socket/timeout
 * or DATA-stage failures as guaranteed non-delivery).
 */
export function isCertainPreDataSmtpFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const record = error as {
    code?: unknown;
    command?: unknown;
  };
  const command =
    typeof record.command === "string"
      ? record.command.trim().toUpperCase()
      : "";
  const code =
    typeof record.code === "string" ? record.code.trim().toUpperCase() : "";

  if (command === "DATA") {
    return false;
  }

  if (command) {
    return PRE_DATA_SMTP_COMMANDS.has(command);
  }

  return (
    PRE_DATA_ERROR_CODES.has(code) ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "ECONNREFUSED"
  );
}

function extractSafeMailerErrorCode(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "SMTP_DELIVERY_FAILED";
  }
  const rawCode = (error as { code?: unknown }).code;
  if (typeof rawCode === "string" && /^[A-Za-z0-9_]{2,32}$/.test(rawCode)) {
    return rawCode.toUpperCase();
  }
  return "SMTP_DELIVERY_FAILED";
}

/**
 * Ensures production deployments fail closed when SMTP credentials are absent,
 * while keeping development/test console fallback behavior intact.
 */
export function assertOtpMailerReady(): {
  mode: "smtp" | "dev-console";
  smtpUser?: string;
  smtpPass?: string;
} {
  const { isProduction, smtpUser, smtpPass } = getRuntimeSmtpState();

  if (!smtpUser || !smtpPass) {
    if (isProduction) {
      throw new MailerConfigurationError();
    }
    return { mode: "dev-console" };
  }

  return { mode: "smtp", smtpUser, smtpPass };
}

export async function sendOtpEmail({
  to,
  code,
  purpose,
}: SendOtpEmailParams): Promise<void> {
  const ready = assertOtpMailerReady();
  const actionLabel = PURPOSE_LABELS[purpose];

  if (ready.mode === "dev-console") {
    console.info(
      `[DEV MAILER] OTP for ${to} (${actionLabel}): ${code} (expires in 5 minutes)`
    );
    return;
  }

  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: {
      user: ready.smtpUser,
      pass: ready.smtpPass,
    },
  });

  try {
    await transporter.sendMail({
      from: `"Social Token Hub" <${ready.smtpUser}>`,
      to,
      subject: `Your Social Token Hub ${actionLabel} OTP: ${code}`,
      text: `Your verification code for ${actionLabel} is: ${code}\n\nThis code expires in 5 minutes and can only be used once. If you did not request this, ignore this email.`,
      html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 10px;">
        <h2 style="margin: 0 0 12px; color: #0f172a;">Social Token Hub Verification</h2>
        <p style="margin: 0 0 16px; color: #334155;">Use this one-time verification code to authorize your <strong>${actionLabel}</strong>:</p>
        <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; padding: 14px 18px; background: #f1f5f9; border-radius: 8px; text-align: center; color: #059669;">
          ${code}
        </div>
        <p style="margin: 16px 0 0; font-size: 12px; color: #64748b;">This code expires in 5 minutes (maximum 3 attempts). Never share this code with anyone.</p>
      </div>
    `,
    });
  } catch (error) {
    throw new MailerDeliveryError(
      extractSafeMailerErrorCode(error),
      isCertainPreDataSmtpFailure(error)
    );
  }
}
