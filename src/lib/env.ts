import { z } from "zod";

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    VERCEL: z
      .string()
      .trim()
      .optional()
      .transform((val) => (val === "" ? undefined : val)),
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
    UPSTASH_REDIS_REST_URL: z
      .string()
      .trim()
      .optional()
      .transform((val) => (val === "" || val === undefined ? undefined : val.replace(/\/+$/, ""))),
    UPSTASH_REDIS_REST_TOKEN: z
      .string()
      .trim()
      .optional()
      .transform((val) => (val === "" ? undefined : val)),
    RATE_LIMIT_KEY_PEPPER: z
      .string()
      .optional()
      .transform((val) => (val && val.trim() === "" ? undefined : val)),
    RATE_LIMIT_TRUSTED_PROXY: z
      .enum(["auto", "vercel", "dev-headers"])
      .default("auto"),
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
  })
  .superRefine((data, ctx) => {
    const isProd = data.NODE_ENV === "production";

    if (data.UPSTASH_REDIS_REST_URL !== undefined) {
      let parsedUrl: URL | null = null;
      try {
        parsedUrl = new URL(data.UPSTASH_REDIS_REST_URL);
      } catch {
        ctx.addIssue({
          code: "custom",
          path: ["UPSTASH_REDIS_REST_URL"],
          message: "UPSTASH_REDIS_REST_URL must be a valid URL",
        });
      }

      if (parsedUrl) {
        if (isProd) {
          if (parsedUrl.protocol !== "https:") {
            ctx.addIssue({
              code: "custom",
              path: ["UPSTASH_REDIS_REST_URL"],
              message:
                "UPSTASH_REDIS_REST_URL must use https:// in production",
            });
          }
        } else {
          const host = parsedUrl.hostname.toLowerCase();
          const isLoopbackHttp =
            parsedUrl.protocol === "http:" &&
            (host === "127.0.0.1" || host === "localhost");
          if (parsedUrl.protocol !== "https:" && !isLoopbackHttp) {
            ctx.addIssue({
              code: "custom",
              path: ["UPSTASH_REDIS_REST_URL"],
              message:
                "UPSTASH_REDIS_REST_URL must use https:// (or http:// on localhost/127.0.0.1 in dev/test)",
            });
          }
        }
      }

      if (!data.UPSTASH_REDIS_REST_TOKEN) {
        ctx.addIssue({
          code: "custom",
          path: ["UPSTASH_REDIS_REST_TOKEN"],
          message:
            "UPSTASH_REDIS_REST_TOKEN is required when UPSTASH_REDIS_REST_URL is configured",
        });
      }
    }

    if (isProd) {
      if (!data.UPSTASH_REDIS_REST_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["UPSTASH_REDIS_REST_URL"],
          message: "UPSTASH_REDIS_REST_URL is required in production",
        });
      }
      if (!data.UPSTASH_REDIS_REST_TOKEN) {
        ctx.addIssue({
          code: "custom",
          path: ["UPSTASH_REDIS_REST_TOKEN"],
          message: "UPSTASH_REDIS_REST_TOKEN is required in production",
        });
      }
      if (!data.RATE_LIMIT_KEY_PEPPER || data.RATE_LIMIT_KEY_PEPPER.length < 32) {
        ctx.addIssue({
          code: "custom",
          path: ["RATE_LIMIT_KEY_PEPPER"],
          message:
            "RATE_LIMIT_KEY_PEPPER must be at least 32 characters in production",
        });
      } else if (data.RATE_LIMIT_KEY_PEPPER === data.JWT_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["RATE_LIMIT_KEY_PEPPER"],
          message:
            "RATE_LIMIT_KEY_PEPPER must be distinct from JWT_SECRET in production",
        });
      }

      if (data.RATE_LIMIT_TRUSTED_PROXY === "dev-headers") {
        ctx.addIssue({
          code: "custom",
          path: ["RATE_LIMIT_TRUSTED_PROXY"],
          message:
            'RATE_LIMIT_TRUSTED_PROXY="dev-headers" is forbidden in production',
        });
      } else if (data.VERCEL !== "1") {
        ctx.addIssue({
          code: "custom",
          path: ["RATE_LIMIT_TRUSTED_PROXY"],
          message:
            'Production requires verified Vercel edge runtime (VERCEL="1"); external/unverified proxy configurations are rejected',
        });
      }
    } else if (
      data.RATE_LIMIT_TRUSTED_PROXY === "vercel" &&
      data.VERCEL !== "1"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["RATE_LIMIT_TRUSTED_PROXY"],
        message:
          'RATE_LIMIT_TRUSTED_PROXY="vercel" requires VERCEL="1"',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function parseEnv(
  rawEnv: Record<string, string | undefined>
): AppEnv {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

export function validateEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  cachedEnv = parseEnv(process.env);
  return cachedEnv;
}

export function getEnv(): AppEnv {
  return validateEnv();
}
