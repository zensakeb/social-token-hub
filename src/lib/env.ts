import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required")
    .refine(
      (val) =>
        val.startsWith("postgres://") || val.startsWith("postgresql://"),
      "DATABASE_URL must be a PostgreSQL connection string"
    ),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters for HS256 signing"),
  GOOGLE_CLIENT_ID: z.string().trim().min(1, "GOOGLE_CLIENT_ID is required"),
  GOOGLE_CLIENT_SECRET: z
    .string()
    .trim()
    .min(1, "GOOGLE_CLIENT_SECRET is required"),
  NEXT_PUBLIC_APP_URL: z
    .string()
    .trim()
    .url("NEXT_PUBLIC_APP_URL must be a valid URL")
    .transform((val) => val.replace(/\/+$/, "")),
  SMTP_USER: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val === "" ? undefined : val)),
  SMTP_PASS: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val === "" ? undefined : val)),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((val) => (val === undefined ? undefined : val === "true")),
  TOKEN_TO_BDT_RATE: z.coerce
    .number()
    .positive("TOKEN_TO_BDT_RATE must be positive")
    .default(0.1),
  PLATFORM_FEE_PERCENT: z.coerce
    .number()
    .min(0)
    .max(50, "PLATFORM_FEE_PERCENT must be between 0 and 50")
    .default(10),
  SIGNUP_BONUS_TOKENS: z.coerce.number().int().min(0).default(500),
  MIN_WITHDRAWAL_TOKENS: z.coerce.number().int().min(1).default(2000),
  BKASH_MERCHANT_NUMBER: z.string().trim().min(1).default("01XXXXXXXXX"),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function validateEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function getEnv(): AppEnv {
  return validateEnv();
}
