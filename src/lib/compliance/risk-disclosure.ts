export const CURRENT_TERMS_VERSION = "2026-11-v1" as const;

export interface RiskSection {
  id: string;
  title: string;
  summary: string;
  details: string[];
}

export interface RiskDisclosureDocument {
  version: string;
  effectiveDate: string;
  title: string;
  subtitle: string;
  checkboxes: {
    acceptTermsLabel: string;
    acknowledgeRiskLabel: string;
  };
  sections: RiskSection[];
}

export const RISK_DISCLOSURE: RiskDisclosureDocument = {
  version: CURRENT_TERMS_VERSION,
  effectiveDate: "2026-11-29",
  title: "Platform Terms & Risk Disclosure",
  subtitle:
    "Please review these disclosures carefully before registering or transacting on Social Token Hub.",
  checkboxes: {
    acceptTermsLabel:
      "I have read and agree to the Platform Terms of Service (v2026-11-v1).",
    acknowledgeRiskLabel:
      "I understand the non-custodial utility token, campaign lock, third-party social platform, and bKash payout risks.",
  },
  sections: [
    {
      id: "utility-tokens",
      title: "1. Utility Tokens Are Not Bank Deposits or Securities",
      summary:
        "Platform tokens are closed-loop internal accounting credits, not legal tender, e-money, or investment securities.",
      details: [
        "Token balances represent internal platform credits tracked in an append-only ledger and earn no interest or yield.",
        "Conversion rates between tokens and Bangladeshi Taka (BDT) for payouts are platform-set and may be updated prospectively.",
      ],
    },
    {
      id: "third-party-platforms",
      title: "2. Third-Party Social Platform Policy Risks",
      summary:
        "External social networks operate independently and may modify APIs, remove actions, or restrict accounts.",
      details: [
        "LIKE, COMMENT, SHARE, and FOLLOW actions are subject to the terms and enforcement policies of the target third-party platform.",
        "Social Token Hub cannot guarantee permanent retention of third-party engagement metrics after task verification.",
      ],
    },
    {
      id: "campaign-escrow-fees",
      title: "3. Campaign Token Locking & 10% Capped Platform Fee",
      summary:
        "Creating a campaign atomically locks the reward pool plus a 10% platform fee (capped at 1,000 tokens max per post).",
      details: [
        "Campaign reward pool (rewardTokens * totalTasks) plus a 10% platform fee capped at 1,000 tokens maximum per post (min(ceil(rewardPool * 0.10), 1000)) is locked upfront via row-locked database transactions.",
        "The reward pool funds worker task escrow, and completed task payouts and platform fees are irreversible once settled in the ledger.",
      ],
    },
    {
      id: "bkash-withdrawals",
      title: "4. bKash Withdrawal Rules (2,000 Minimum & 50-Token Fee)",
      summary:
        "Withdrawals require at least 2,000 tokens, deduct a flat 50-token processing fee, and undergo recipient and compliance checks.",
      details: [
        "The minimum withdrawal request is 2,000 tokens. A flat 50-token processing fee applies per request, and the remaining net tokens (tokensRequested - 50) convert to BDT for bKash settlement.",
        "You are solely responsible for providing an active, accurate bKash personal wallet number (01XXXXXXXXX).",
        "Requests enter PENDING status with net payout and fee tokens debited immediately; if rejected by an admin, the full requested amount (net tokens plus the 50-token fee) is refunded to your balance.",
      ],
    },
  ],
};

export function isCurrentTermsVersion(version: string): boolean {
  return version === CURRENT_TERMS_VERSION;
}
