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

export async function sendOtpEmail({
  to,
  code,
  purpose,
}: SendOtpEmailParams): Promise<void> {
  const env = getEnv();
  const actionLabel = PURPOSE_LABELS[purpose];

  if (!env.SMTP_USER || !env.SMTP_PASS) {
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
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  });

  await transporter.sendMail({
    from: `"Social Token Hub" <${env.SMTP_USER}>`,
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
}
