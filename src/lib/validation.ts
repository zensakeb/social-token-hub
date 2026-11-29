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

export const registerSchema = z.object({
  phone: bdPhoneSchema,
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
  role: z.enum(["USER", "BUYER"]).default("USER"),
  termsVersion: z
    .string()
    .refine(
      isCurrentTermsVersion,
      "Please review and accept the latest terms version"
    ),
  acceptTerms: z
    .boolean()
    .refine((val) => val === true, "You must accept the Platform Terms"),
  acknowledgeRisk: z
    .boolean()
    .refine((val) => val === true, "You must acknowledge the Risk Disclosure"),
});

export const loginSchema = z.object({
  phone: bdPhoneSchema,
  password: z.string().min(1, "Password is required"),
});

export const createCampaignSchema = z.object({
  actionType: z.enum(["FOLLOW", "LIKE", "COMMENT"]),
  targetUrl: z
    .string()
    .trim()
    .url("Must be a valid URL")
    .refine(
      (val) => val.startsWith("https://") || val.startsWith("http://"),
      "Target URL must use http:// or https://"
    ),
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
    .min(100, "Minimum withdrawal is 100 tokens")
    .max(1000000, "Maximum withdrawal is 1,000,000 tokens"),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
