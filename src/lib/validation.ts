import { z } from "zod";
import { isCurrentTermsVersion } from "@/lib/compliance/risk-disclosure";

const BD_PHONE_REGEX = /^(?:\+?88)?(01[3-9]\d{8})$/;

export function normalizeBdPhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s-]/g, "");
  const match = cleaned.match(BD_PHONE_REGEX);
  if (!match) {
    return cleaned;
  }
  return match[1];
}

export const bdPhoneSchema = z
  .string()
  .trim()
  .transform(normalizeBdPhone)
  .refine(
    (val) => /^01[3-9]\d{8}$/.test(val),
    "Must be a valid Bangladeshi mobile number (e.g., 017XXXXXXXX)"
  );

export const httpUrlSchema = z
  .string()
  .trim()
  .url("Must be a valid URL")
  .refine(
    (val) => val.startsWith("https://") || val.startsWith("http://"),
    "URL must use http:// or https://"
  );

export const otpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "OTP code must be 6 digits");

export const sendOtpSchema = z.object({
  purpose: z.enum(["REGISTER", "DEPOSIT", "WITHDRAWAL"]),
});

export const registrationConsentSchema = z.object({
  termsVersion: z
    .string()
    .refine(
      isCurrentTermsVersion,
      "Please review and accept the latest terms version"
    ),
  acknowledgePlatformRisk: z
    .boolean()
    .refine((val) => val === true, "You must acknowledge the Platform Risk Disclosure"),
  acknowledgeTokenRules: z
    .boolean()
    .refine((val) => val === true, "You must agree to the Platform Terms & Token Rules"),
  otpCode: otpCodeSchema,
});

export const loginSchema = z.object({
  phone: bdPhoneSchema,
  password: z.string().min(1, "Password is required"),
});

export const createCampaignSchema = z.object({
  actionType: z.enum(["FOLLOW", "LIKE", "COMMENT"]),
  targetUrl: httpUrlSchema,
  rewardTokens: z.coerce
    .number()
    .int("Reward tokens must be a whole number")
    .min(1, "Reward per task must be at least 1 token")
    .max(100000, "Reward per task cannot exceed 100,000 tokens"),
  totalTasks: z.coerce
    .number()
    .int("Total tasks must be a whole number")
    .min(1, "Total tasks must be at least 1")
    .max(100000, "Total tasks cannot exceed 100,000"),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const createWithdrawalSchema = z.object({
  bkashPhone: bdPhoneSchema,
  tokensAmount: z.coerce
    .number()
    .int("Withdrawal amount must be a whole number of tokens")
    .min(1, "Withdrawal amount must be positive")
    .max(1000000, "Maximum withdrawal is 1,000,000 tokens"),
  otpCode: otpCodeSchema,
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const completeTaskSchema = z.object({
  campaignId: z.string().trim().min(1, "campaignId is required"),
  socialHandle: z
    .string()
    .trim()
    .min(2, "Social handle must be at least 2 characters")
    .max(100, "Social handle must be at most 100 characters"),
  proofUrl: httpUrlSchema,
});

export const createDepositSchema = z.object({
  senderBkash: bdPhoneSchema,
  bkashTrxId: z
    .string()
    .trim()
    .transform((val) => val.toUpperCase())
    .refine(
      (val) => /^[A-Z0-9]{6,20}$/.test(val),
      "bKash TrxID must be 6-20 alphanumeric characters"
    ),
  bdtAmount: z.coerce
    .number()
    .int("BDT amount must be a whole number")
    .min(50, "Minimum deposit is 50 BDT")
    .max(50000, "Maximum deposit is 50,000 BDT"),
  otpCode: otpCodeSchema,
});

export const adminDepositActionSchema = z.object({
  depositId: z.string().trim().min(1, "depositId is required"),
  action: z.enum(["APPROVE", "REJECT"]),
  adminNote: z.string().trim().max(500).optional(),
});

export const adminWithdrawalActionSchema = z
  .object({
    withdrawalId: z.string().trim().min(1, "withdrawalId is required"),
    action: z.enum(["MARK_PAID", "REJECT"]),
    bkashTrxId: z
      .string()
      .trim()
      .transform((val) => (val ? val.toUpperCase() : undefined))
      .optional(),
  })
  .refine(
    (data) =>
      data.action !== "MARK_PAID" ||
      (typeof data.bkashTrxId === "string" &&
        /^[A-Z0-9]{6,20}$/.test(data.bkashTrxId)),
    {
      message:
        "Valid 6-20 character alphanumeric bKash TrxID is required when marking PAID",
      path: ["bkashTrxId"],
    }
  );

export const adminClawbackSchema = z.object({
  claimId: z.string().trim().min(1, "claimId is required"),
  reason: z
    .string()
    .trim()
    .min(3, "Clawback reason must be at least 3 characters")
    .max(500, "Clawback reason must be at most 500 characters"),
});
