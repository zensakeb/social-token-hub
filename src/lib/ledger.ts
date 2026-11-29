import { LedgerEntryType, Prisma, type LedgerEntry } from "@prisma/client";
import { prisma } from "@/lib/db";

export class InsufficientBalanceError extends Error {
  readonly available: number;
  readonly required: number;

  constructor(available: number, required: number) {
    super(
      `Insufficient token balance: available ${available}, required ${required}`
    );
    this.name = "InsufficientBalanceError";
    this.available = available;
    this.required = required;
  }
}

export class LedgerAccountNotFoundError extends Error {
  constructor(userId: string) {
    super(`User ledger account not found: ${userId}`);
    this.name = "LedgerAccountNotFoundError";
  }
}

export class InvalidLedgerAmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidLedgerAmountError";
  }
}

export class IdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key conflict: ${idempotencyKey}`);
    this.name = "IdempotencyConflictError";
  }
}

export interface LedgerMutationInput {
  userId: string;
  type: LedgerEntryType;
  amountTokens: number;
  idempotencyKey: string;
  referenceType?: string;
  referenceId?: string;
  metadata?: Prisma.InputJsonValue;
  allowNegativeBalance?: boolean;
}

export interface LedgerMutationResult {
  entry: LedgerEntry;
  availableTokens: number;
  deduplicated: boolean;
}

/**
 * Executes an append-only ledger mutation inside an active Prisma transaction,
 * acquiring a PostgreSQL row-level `SELECT ... FOR UPDATE` lock on the User row
 * to prevent race conditions and double-spends.
 */
export async function executeLedgerEntry(
  tx: Prisma.TransactionClient,
  input: LedgerMutationInput
): Promise<LedgerMutationResult> {
  if (!Number.isInteger(input.amountTokens) || input.amountTokens === 0) {
    throw new InvalidLedgerAmountError(
      "amountTokens must be a non-zero integer"
    );
  }

  if (!input.idempotencyKey.trim()) {
    throw new InvalidLedgerAmountError("idempotencyKey must be non-empty");
  }

  const existing = await tx.ledgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });

  if (existing) {
    if (existing.userId !== input.userId) {
      throw new IdempotencyConflictError(input.idempotencyKey);
    }
    return {
      entry: existing,
      availableTokens: existing.balanceAfter,
      deduplicated: true,
    };
  }

  const lockedRows = await tx.$queryRaw<
    Array<{ id: string; availableTokens: number }>
  >`SELECT id, "availableTokens" FROM "User" WHERE id = ${input.userId} FOR UPDATE`;

  const lockedUser = lockedRows[0];
  if (!lockedUser) {
    throw new LedgerAccountNotFoundError(input.userId);
  }

  const nextBalance = lockedUser.availableTokens + input.amountTokens;
  if (!input.allowNegativeBalance && nextBalance < 0) {
    throw new InsufficientBalanceError(
      lockedUser.availableTokens,
      Math.abs(input.amountTokens)
    );
  }

  await tx.user.update({
    where: { id: input.userId },
    data: { availableTokens: nextBalance },
  });

  const entry = await tx.ledgerEntry.create({
    data: {
      userId: input.userId,
      type: input.type,
      amountTokens: input.amountTokens,
      balanceAfter: nextBalance,
      idempotencyKey: input.idempotencyKey,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      metadata: input.metadata,
    },
  });

  return {
    entry,
    availableTokens: nextBalance,
    deduplicated: false,
  };
}

/**
 * Runs an atomic balance mutation in a standalone PostgreSQL transaction
 * using `SELECT ... FOR UPDATE`.
 */
export async function applyLedgerTransaction(
  input: LedgerMutationInput
): Promise<LedgerMutationResult> {
  return prisma.$transaction(
    async (tx) => executeLedgerEntry(tx, input),
    {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    }
  );
}
