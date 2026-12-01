import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { assertIsolatedTestDatabaseUrl } from "../setup";

const testDatabaseUrl = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL);
const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe("Baseline schema integration smoke test", () => {
  it("connects to isolated test PostgreSQL and verifies baseline tables exist", async () => {
    const ping = await testPrisma.$queryRaw<Array<{ ok: number }>>`SELECT 1 AS ok`;
    expect(ping[0]?.ok).toBe(1);

    const tables = await testPrisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `;
    const names = tables.map((t) => t.table_name);

    expect(names).toEqual(
      expect.arrayContaining([
        "_prisma_migrations",
        "User",
        "EmailOtpChallenge",
        "ConsentRecord",
        "Campaign",
        "TaskClaim",
        "DepositRequest",
        "LedgerEntry",
        "WithdrawalRequest",
      ])
    );
  });
});
