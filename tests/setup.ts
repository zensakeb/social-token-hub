export const DEFAULT_TEST_DATABASE_URL =
  "postgresql://social_token_test:social_token_test_pass@127.0.0.1:5433/social_token_hub_test?schema=public";

/**
 * Guards test execution against accidentally targeting a production, Neon,
 * or non-isolated local development database.
 */
export function assertIsolatedTestDatabaseUrl(
  rawUrl: string | undefined
): string {
  if (!rawUrl || !rawUrl.trim()) {
    throw new Error(
      "TEST DB GUARD: DATABASE_URL is empty. Tests require an isolated test Postgres instance on port 5433."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("TEST DB GUARD: DATABASE_URL is not a valid URL.");
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `TEST DB GUARD: Unsupported database protocol "${parsed.protocol}".`
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(
      `TEST DB GUARD: Refusing to run tests against non-local host "${host}".`
    );
  }

  if (parsed.port !== "5433") {
    throw new Error(
      `TEST DB GUARD: Refusing to run tests on port "${parsed.port || "(default)"}". Isolated test Postgres must run on port 5433.`
    );
  }

  const dbName = parsed.pathname.replace(/^\/+/, "").toLowerCase();
  if (!dbName.includes("test")) {
    throw new Error(
      `TEST DB GUARD: Database name "${dbName}" must contain "test" to ensure isolation.`
    );
  }

  return rawUrl.trim();
}

export function assertIsolatedTestRedisUrl(
  rawUrl: string | undefined
): string | undefined {
  if (!rawUrl || !rawUrl.trim()) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(
      "TEST REDIS GUARD: UPSTASH_REDIS_REST_URL is not a valid URL."
    );
  }

  if (parsed.protocol !== "http:") {
    throw new Error(
      `TEST REDIS GUARD: Refusing non-http Redis URL protocol "${parsed.protocol}" in tests.`
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(
      `TEST REDIS GUARD: Refusing non-loopback Redis host "${host}". Production Upstash access is strictly forbidden in tests.`
    );
  }

  return rawUrl.trim();
}

function initializeTestEnv(): void {
  if (process.env.DATABASE_URL) {
    assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
  } else {
    process.env.DATABASE_URL = DEFAULT_TEST_DATABASE_URL;
  }

  assertIsolatedTestRedisUrl(process.env.UPSTASH_REDIS_REST_URL);

  process.env.JWT_SECRET ??=
    "test-only-jwt-secret-key-minimum-32-characters";
  process.env.RATE_LIMIT_KEY_PEPPER ??=
    "test-only-rate-limit-pepper-minimum-32-chars";
  process.env.GOOGLE_CLIENT_ID ??=
    "test-google-client-id.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET ??= "test-google-client-secret";
  process.env.NEXT_PUBLIC_APP_URL ??= "http://127.0.0.1:3000";
  process.env.COOKIE_SECURE ??= "false";
  process.env.SMTP_USER ??= "";
  process.env.SMTP_PASS ??= "";
}

initializeTestEnv();
