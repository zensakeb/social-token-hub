export const CAMPAIGN_FEE_PERCENT = 10;
export const CAMPAIGN_FEE_CAP_TOKENS = 1000;
export const MIN_WITHDRAWAL_TOKENS = 2000;
export const WITHDRAWAL_FLAT_FEE_TOKENS = 50;

export interface CampaignFeeBreakdown {
  rewardPool: number;
  rawFee: number;
  platformFee: number;
  totalLocked: number;
  isCapped: boolean;
}

/**
 * Calculates the 10% campaign platform fee (capped at 1,000 tokens per post)
 * and total upfront token lock required for a promotion campaign.
 */
export function calculateCampaignFee(rewardPool: number): CampaignFeeBreakdown {
  const safePool = Math.max(0, Math.trunc(rewardPool));
  if (safePool === 0) {
    return {
      rewardPool: 0,
      rawFee: 0,
      platformFee: 0,
      totalLocked: 0,
      isCapped: false,
    };
  }

  const rawFee = Math.ceil(safePool * (CAMPAIGN_FEE_PERCENT / 100));
  const platformFee = Math.min(rawFee, CAMPAIGN_FEE_CAP_TOKENS);
  const totalLocked = safePool + platformFee;

  return {
    rewardPool: safePool,
    rawFee,
    platformFee,
    totalLocked,
    isCapped: safePool >= 10000 || rawFee > CAMPAIGN_FEE_CAP_TOKENS,
  };
}

export interface WithdrawalBreakdown {
  tokensRequested: number;
  feeTokens: number;
  netTokens: number;
  bdtAmount: string;
  meetsMinimum: boolean;
}

/**
 * Calculates the flat 50-token withdrawal fee, net payout tokens, and exact BDT
 * payout amount from the gross tokens requested (minimum 2,000 tokens).
 */
export function calculateWithdrawalBreakdown(
  tokensRequested: number,
  tokenToBdtRate: number
): WithdrawalBreakdown {
  const safeRequested = Math.max(0, Math.trunc(tokensRequested));
  const feeTokens = safeRequested > 0 ? WITHDRAWAL_FLAT_FEE_TOKENS : 0;
  const netTokens = Math.max(0, safeRequested - feeTokens);
  const bdtAmount = (netTokens * tokenToBdtRate).toFixed(2);

  return {
    tokensRequested: safeRequested,
    feeTokens,
    netTokens,
    bdtAmount,
    meetsMinimum: safeRequested >= MIN_WITHDRAWAL_TOKENS,
  };
}
