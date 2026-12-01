import { z } from "zod";
import { isCurrentTermsVersion } from "@/lib/compliance/risk-disclosure";
import { MIN_WITHDRAWAL_TOKENS } from "@/lib/economics";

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

export const directPostUrlSchema = z
  .string()
  .trim()
  .url("Must be a valid URL")
  .refine((val) => {
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "https:") return false;
      const hasPath = parsed.pathname.replace(/\/+$/, "").length > 0;
      const hasQuery = parsed.search.length > 1;
      return hasPath || hasQuery;
    } catch {
      return false;
    }
  }, "Must be a direct https:// post URL (not a bare homepage)");

export type DetectedPlatform =
  | "FACEBOOK"
  | "INSTAGRAM"
  | "X"
  | "YOUTUBE"
  | "TIKTOK"
  | "OTHER";

export function detectPlatformFromUrl(rawUrl: string): DetectedPlatform {
  try {
    const { hostname } = new URL(rawUrl.trim());
    const host = hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
    if (
      host === "facebook.com" ||
      host.endsWith(".facebook.com") ||
      host === "fb.watch" ||
      host === "fb.com"
    ) {
      return "FACEBOOK";
    }
    if (host === "instagram.com" || host.endsWith(".instagram.com")) {
      return "INSTAGRAM";
    }
    if (
      host === "x.com" ||
      host.endsWith(".x.com") ||
      host === "twitter.com" ||
      host.endsWith(".twitter.com")
    ) {
      return "X";
    }
    if (
      host === "youtube.com" ||
      host.endsWith(".youtube.com") ||
      host === "youtu.be"
    ) {
      return "YOUTUBE";
    }
    if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
      return "TIKTOK";
    }
    return "OTHER";
  } catch {
    return "OTHER";
  }
}

export const optionalHttpsUrlSchema = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val === "" ? undefined : val))
  .refine(
    (val) =>
      val === undefined ||
      (val.startsWith("https://") && z.string().url().safeParse(val).success),
    "Must be a valid https:// URL"
  );

const MAX_DATA_IMAGE_LENGTH = 350 * 1024;
const DATA_IMAGE_REGEX =
  /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export const optionalCampaignPreviewImageSchema = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val === "" ? undefined : val))
  .refine((val) => {
    if (val === undefined) return true;
    if (val.startsWith("data:image/")) {
      return (
        val.length <= MAX_DATA_IMAGE_LENGTH && DATA_IMAGE_REGEX.test(val)
      );
    }
    return (
      val.length <= 1500 &&
      val.startsWith("https://") &&
      z.string().url().safeParse(val).success
    );
  }, "Preview image must be a valid https:// URL or compressed PNG/JPEG/WEBP data image under 350KB");

const socialHandleFieldSchema = z
  .string()
  .trim()
  .max(120, "Social handle must be at most 120 characters")
  .optional()
  .transform((val) => (val === "" ? undefined : val));

export const socialHandlesSchema = z
  .object({
    instagram: socialHandleFieldSchema,
    facebook: socialHandleFieldSchema,
    x: socialHandleFieldSchema,
    youtube: socialHandleFieldSchema,
    tiktok: socialHandleFieldSchema,
  })
  .refine(
    (handles) => Object.values(handles).some((val) => Boolean(val)),
    "Please provide at least one social media handle"
  );

export const otpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "OTP code must be 6 digits");

export const optionalOnboardingOtpCodeSchema = z
  .union([otpCodeSchema, z.literal("")])
  .optional()
  .transform((val) => (val === "" ? undefined : val));

export const profileOnboardingSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, "Display name must be at least 2 characters")
    .max(40, "Display name must be at most 40 characters"),
  avatarUrl: optionalHttpsUrlSchema,
  phone: bdPhoneSchema,
  bkashNumber: bdPhoneSchema,
  socialHandles: socialHandlesSchema,
  termsVersion: z
    .string()
    .refine(
      isCurrentTermsVersion,
      "Please review and accept the latest terms version"
    ),
  acknowledgePlatformRisk: z
    .boolean()
    .refine(
      (val) => val === true,
      "You must acknowledge the Platform Risk Disclosure"
    ),
  acknowledgeTokenRules: z
    .boolean()
    .refine(
      (val) => val === true,
      "You must agree to the Platform Terms & Token Rules"
    ),
  otpCode: optionalOnboardingOtpCodeSchema,
});

export const profileUpdateSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, "Display name must be at least 2 characters")
    .max(40, "Display name must be at most 40 characters"),
  avatarUrl: optionalHttpsUrlSchema,
  bkashNumber: bdPhoneSchema,
  socialHandles: socialHandlesSchema,
});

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

const rawCreateCampaignSchema = z.object({
  creatorHandle: z
    .string()
    .trim()
    .min(2, "Creator handle must be at least 2 characters")
    .max(60, "Creator handle must be at most 60 characters"),
  actionType: z.enum(["LIKE", "COMMENT", "SHARE", "FOLLOW"]),
  targetUrl: directPostUrlSchema,
  description: z
    .string()
    .trim()
    .min(10, "Task instructions must be at least 10 characters")
    .max(300, "Task instructions must be at most 300 characters"),
  previewImageUrl: optionalCampaignPreviewImageSchema,
  previewTitle: z
    .string()
    .trim()
    .max(200, "Preview title must be at most 200 characters")
    .optional()
    .transform((val) => (val === "" ? undefined : val)),
  platform: z
    .enum(["FACEBOOK", "INSTAGRAM", "X", "YOUTUBE", "TIKTOK", "OTHER"])
    .optional(),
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

export const createCampaignSchema = z.preprocess((input) => {
  if (!input || typeof input !== "object") return input;
  const obj = input as Record<string, unknown>;
  return {
    ...obj,
    targetUrl: obj.targetUrl ?? obj.postUrl,
    actionType: obj.actionType ?? obj.engagementType,
  };
}, rawCreateCampaignSchema);

export const previewCampaignUrlSchema = z.object({
  url: directPostUrlSchema,
});

const rawCreateWithdrawalSchema = z.object({
  bkashPhone: bdPhoneSchema,
  tokensRequested: z.coerce
    .number()
    .int("Withdrawal amount must be a whole number of tokens")
    .min(MIN_WITHDRAWAL_TOKENS, "Minimum withdrawal is 2,000 tokens.")
    .max(1000000, "Maximum withdrawal is 1,000,000 tokens"),
  otpCode: otpCodeSchema,
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const createWithdrawalSchema = z.preprocess((input) => {
  if (!input || typeof input !== "object") return input;
  const obj = input as Record<string, unknown>;
  return {
    ...obj,
    tokensRequested: obj.tokensRequested ?? obj.tokensAmount,
  };
}, rawCreateWithdrawalSchema);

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
