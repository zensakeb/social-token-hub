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
        "FOLLOW, LIKE, and COMMENT actions are subject to the terms and enforcement policies of the target third-party platform.",
        "Social Token Hub cannot guarantee permanent retention of third-party engagement metrics after task verification.",
      ],
    },
    {
      id: "campaign-escrow-fees",
      title: "3. Campaign Token Locking & Non-Refundable Platform Fees",
      summary:
        "Creating a campaign atomically locks reward tokens plus platform fees from your available balance.",
      details: [
        "Full campaign budget (rewardTokens * totalTasks + feeTokens) is locked upfront via row-locked database transactions.",
        "Completed task payouts and accrued platform fees are irreversible once settled in the ledger.",
      ],
    },
    {
      id: "bkash-withdrawals",
      title: "4. bKash Withdrawal Processing & Compliance Holds",
      summary:
        "Withdrawals are subject to recipient verification, automated fraud checks, and manual compliance review.",
      details: [
        "You are solely responsible for providing an active, accurate bKash personal wallet number (01XXXXXXXXX).",
        "Requests enter PENDING status with tokens held immediately; suspicious or mismatched activity may delay or reject settlement.",
      ],
    },
  ],
};

export function isCurrentTermsVersion(version: string): boolean {
  return version === CURRENT_TERMS_VERSION;
}
