"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { RiskDisclosureDocument } from "@/lib/compliance/risk-disclosure";

type UserRole = "USER" | "BUYER" | "ADMIN";
type ActionType = "FOLLOW" | "LIKE" | "COMMENT";
type OtpPurpose = "REGISTER" | "DEPOSIT" | "WITHDRAWAL";
type WorkspaceTab = "earn" | "promote" | "wallet";
type HistoryTab = "deposits" | "withdrawals";

interface UserInfo {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  role: UserRole;
  availableTokens: number;
  hasAcceptedLatestTerms: boolean;
  isSuspended?: boolean;
  createdAt: string;
}

interface CampaignItem {
  id: string;
  actionType: ActionType;
  targetUrl: string;
  rewardTokens: number;
  feeTokens: number;
  totalTasks: number;
  completedTasks: number;
  lockedTokens: number;
  status: string;
  createdAt: string;
  buyerPhoneMasked: string;
  isOwner: boolean;
  hasClaimed?: boolean;
}

interface DepositItem {
  id: string;
  senderBkash: string;
  bkashTrxId: string;
  bdtAmount: number;
  tokensRequested: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  adminNote: string | null;
  createdAt: string;
}

interface WithdrawalItem {
  id: string;
  bkashPhone: string;
  tokensAmount: number;
  bdtAmount: string;
  status: string;
  bkashTrxId: string | null;
  createdAt: string;
}

interface HubConfig {
  tokenToBdtRate: number;
  platformFeePercent: number;
  signupBonusTokens: number;
  minWithdrawalTokens: number;
  bkashMerchantNumber: string;
}

interface HubDashboardProps {
  riskDisclosure: RiskDisclosureDocument;
}

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  google_oauth_failed:
    "Google sign-in was cancelled or failed. Please try again.",
  invalid_oauth_state: "Invalid OAuth state. Please start Google sign-in again.",
  token_exchange_failed: "Could not complete Google token exchange.",
  missing_access_token: "Google did not return an access token.",
  userinfo_failed: "Could not retrieve your Google profile.",
  email_not_verified: "Your Google account email must be verified to register.",
  account_suspended:
    "Your account is suspended due to policy or clawback review.",
  google_callback_error:
    "An unexpected error occurred during Google sign-in.",
};

const ACTION_BADGE_STYLES: Record<ActionType, string> = {
  FOLLOW: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  LIKE: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  COMMENT: "bg-amber-50 text-amber-700 ring-amber-600/20",
};

export function HubDashboard({ riskDisclosure }: HubDashboardProps) {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [config, setConfig] = useState<HubConfig>({
    tokenToBdtRate: 0.1,
    platformFeePercent: 15,
    signupBonusTokens: 500,
    minWithdrawalTokens: 200,
    bkashMerchantNumber: "01XXXXXXXXX",
  });
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [deposits, setDeposits] = useState<DepositItem[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Navigation & UI state
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("earn");
  const [historyTab, setHistoryTab] = useState<HistoryTab>("deposits");
  const [openClaimId, setOpenClaimId] = useState<string | null>(null);
  const [copiedMerchant, setCopiedMerchant] = useState(false);

  // Mandatory Risk Disclosure Gate state
  const [acknowledgePlatformRisk, setAcknowledgePlatformRisk] = useState(false);
  const [acknowledgeTokenRules, setAcknowledgeTokenRules] = useState(false);
  const [registerOtpCode, setRegisterOtpCode] = useState("");
  const [registerOtpCooldown, setRegisterOtpCooldown] = useState(0);

  // Campaign form state
  const [actionType, setActionType] = useState<ActionType>("FOLLOW");
  const [targetUrl, setTargetUrl] = useState("");
  const [rewardTokens, setRewardTokens] = useState(10);
  const [totalTasks, setTotalTasks] = useState(10);

  // Deposit form state
  const [senderBkash, setSenderBkash] = useState("");
  const [depositTrxId, setDepositTrxId] = useState("");
  const [depositBdt, setDepositBdt] = useState(100);
  const [depositOtpCode, setDepositOtpCode] = useState("");
  const [depositOtpCooldown, setDepositOtpCooldown] = useState(0);

  // Withdrawal form state
  const [bkashPhone, setBkashPhone] = useState("");
  const [withdrawTokens, setWithdrawTokens] = useState(200);
  const [withdrawOtpCode, setWithdrawOtpCode] = useState("");
  const [withdrawOtpCooldown, setWithdrawOtpCooldown] = useState(0);

  // Per-campaign inline claim form state
  const [claimInputs, setClaimInputs] = useState<
    Record<string, { socialHandle: string; proofUrl: string }>
  >({});

  const [submitting, setSubmitting] = useState<string | null>(null);

  const fetchDashboardState = useCallback(async () => {
    const [meRes, campRes] = await Promise.all([
      fetch("/api/auth/me", { cache: "no-store" }),
      fetch("/api/campaigns", { cache: "no-store" }),
    ]);

    let nextUser: UserInfo | null = null;
    let nextConfig: HubConfig | null = null;
    let nextDeposits: DepositItem[] = [];
    let nextWithdrawals: WithdrawalItem[] = [];
    let nextCampaigns: CampaignItem[] = [];

    if (meRes.ok) {
      const meData = await meRes.json();
      nextUser = meData.user ?? null;
      nextConfig = meData.config ?? null;

      if (nextUser && !nextUser.isSuspended) {
        const [wdRes, depRes] = await Promise.all([
          fetch("/api/withdrawals", { cache: "no-store" }),
          fetch("/api/deposits", { cache: "no-store" }),
        ]);
        if (wdRes.ok) {
          const wdData = await wdRes.json();
          nextWithdrawals = wdData.withdrawals ?? [];
        }
        if (depRes.ok) {
          const depData = await depRes.json();
          nextDeposits = depData.deposits ?? [];
        }
      }
    }

    if (campRes.ok) {
      const campData = await campRes.json();
      nextCampaigns = campData.campaigns ?? [];
    }

    return {
      nextUser,
      nextConfig,
      nextDeposits,
      nextWithdrawals,
      nextCampaigns,
    };
  }, []);

  const loadData = useCallback(async () => {
    try {
      const {
        nextUser,
        nextConfig,
        nextDeposits,
        nextWithdrawals,
        nextCampaigns,
      } = await fetchDashboardState();
      setUser(nextUser);
      if (nextConfig) {
        setConfig(nextConfig);
      }
      setDeposits(nextDeposits);
      setWithdrawals(nextWithdrawals);
      setCampaigns(nextCampaigns);
    } catch {
      setBanner({
        type: "error",
        text: "Could not reach backend API. Verify database connectivity.",
      });
    } finally {
      setLoading(false);
    }
  }, [fetchDashboardState]);

  useEffect(() => {
    let active = true;
    const authErrCode =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("authError")
        : null;

    fetchDashboardState()
      .then(
        ({
          nextUser,
          nextConfig,
          nextDeposits,
          nextWithdrawals,
          nextCampaigns,
        }) => {
          if (!active) return;
          setUser(nextUser);
          if (nextConfig) {
            setConfig(nextConfig);
          }
          setDeposits(nextDeposits);
          setWithdrawals(nextWithdrawals);
          setCampaigns(nextCampaigns);
          if (authErrCode) {
            setBanner({
              type: "error",
              text:
                AUTH_ERROR_MESSAGES[authErrCode] ??
                "Google authentication failed.",
            });
          }
        }
      )
      .catch(() => {
        if (!active) return;
        setBanner({
          type: "error",
          text: "Could not reach backend API. Verify database connectivity.",
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [fetchDashboardState]);

  useEffect(() => {
    if (
      registerOtpCooldown <= 0 &&
      depositOtpCooldown <= 0 &&
      withdrawOtpCooldown <= 0
    ) {
      return;
    }
    const timer = setInterval(() => {
      setRegisterOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      setDepositOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      setWithdrawOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [registerOtpCooldown, depositOtpCooldown, withdrawOtpCooldown]);

  const safeReward = Math.max(0, rewardTokens);
  const safeTasks = Math.max(0, totalTasks);
  const basePool = safeReward * safeTasks;
  const perTaskFee = Math.ceil((safeReward * config.platformFeePercent) / 100);
  const estimatedFee = perTaskFee * safeTasks;
  const estimatedLock = basePool + estimatedFee;
  const remainingAfterLock = (user?.availableTokens ?? 0) - estimatedLock;
  const availableBdt = (
    (user?.availableTokens ?? 0) * config.tokenToBdtRate
  ).toFixed(2);
  const estimatedBdt = (
    Math.max(0, withdrawTokens) * config.tokenToBdtRate
  ).toFixed(2);
  const estimatedDepositTokens = Math.round(
    Math.max(0, depositBdt) / config.tokenToBdtRate
  );

  async function handleCopyMerchant() {
    try {
      await navigator.clipboard.writeText(config.bkashMerchantNumber);
      setCopiedMerchant(true);
      setTimeout(() => setCopiedMerchant(false), 2000);
    } catch {
      setBanner({
        type: "error",
        text: "Clipboard access denied. Copy the number manually.",
      });
    }
  }

  async function handleAcceptTerms(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("accept-terms");
    try {
      const res = await fetch("/api/auth/accept-terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          termsVersion: riskDisclosure.version,
          acknowledgePlatformRisk,
          acknowledgeTokenRules,
          otpCode: registerOtpCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Could not record consent",
        });
        return;
      }
      setRegisterOtpCode("");
      setUser(data.user);
      setBanner({
        type: "success",
        text: `Account activated! Risk disclosure (${riskDisclosure.version}) recorded.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleLogout() {
    setBanner(null);
    setSubmitting("logout");
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      setUser(null);
      setDeposits([]);
      setWithdrawals([]);
      setOpenClaimId(null);
      setBanner({ type: "success", text: "Signed out." });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleSendOtp(purpose: OtpPurpose) {
    setBanner(null);
    setSubmitting(`otp:${purpose}`);
    try {
      const res = await fetch("/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purpose }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (typeof data.retryAfterSeconds === "number") {
          if (purpose === "REGISTER") {
            setRegisterOtpCooldown(data.retryAfterSeconds);
          } else if (purpose === "DEPOSIT") {
            setDepositOtpCooldown(data.retryAfterSeconds);
          } else {
            setWithdrawOtpCooldown(data.retryAfterSeconds);
          }
        }
        setBanner({
          type: "error",
          text: data.error || "Failed to send OTP",
        });
        return;
      }

      const cooldown = Number(data.cooldownSeconds ?? 60);
      if (purpose === "REGISTER") {
        setRegisterOtpCooldown(cooldown);
      } else if (purpose === "DEPOSIT") {
        setDepositOtpCooldown(cooldown);
      } else {
        setWithdrawOtpCooldown(cooldown);
      }

      setBanner({
        type: "success",
        text: `6-digit OTP sent to ${data.email}. Valid for 5 minutes.`,
      });
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCreateCampaign(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("campaign");
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          actionType,
          targetUrl,
          rewardTokens,
          totalTasks,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Campaign creation failed",
        });
        return;
      }
      setTargetUrl("");
      setBanner({
        type: "success",
        text: `Campaign created (${data.campaign.actionType}). Locked ${data.campaign.lockedTokens} tokens.`,
      });
      await loadData();
      setActiveTab("earn");
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCreateDeposit(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("deposit");
    try {
      const res = await fetch("/api/deposits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          senderBkash,
          bkashTrxId: depositTrxId,
          bdtAmount: depositBdt,
          otpCode: depositOtpCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Deposit submission failed",
        });
        return;
      }
      setDepositTrxId("");
      setDepositOtpCode("");
      setHistoryTab("deposits");
      setBanner({
        type: "success",
        text: `Deposit request submitted (TrxID ${data.deposit.bkashTrxId}) for ${data.deposit.tokensRequested} tokens.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCreateWithdrawal(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("withdrawal");
    try {
      const res = await fetch("/api/withdrawals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          bkashPhone,
          tokensAmount: withdrawTokens,
          otpCode: withdrawOtpCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Withdrawal request failed",
        });
        return;
      }
      setWithdrawOtpCode("");
      setHistoryTab("withdrawals");
      setBanner({
        type: "success",
        text: `bKash withdrawal queued (${data.withdrawal.bdtAmount} BDT to ${data.withdrawal.bkashPhone}).`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCompleteTask(e: FormEvent, campaignId: string) {
    e.preventDefault();
    setBanner(null);
    const inputs = claimInputs[campaignId] ?? {
      socialHandle: "",
      proofUrl: "",
    };
    setSubmitting(`claim:${campaignId}`);
    try {
      const res = await fetch("/api/tasks/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId,
          socialHandle: inputs.socialHandle,
          proofUrl: inputs.proofUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({
          type: "error",
          text: detail || "Task claim failed",
        });
        return;
      }
      setClaimInputs((prev) => {
        const copy = { ...prev };
        delete copy[campaignId];
        return copy;
      });
      setOpenClaimId(null);
      setBanner({
        type: "success",
        text: `Task verified! New balance: ${data.availableTokens.toLocaleString()} tokens.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  const isActivated = Boolean(user?.hasAcceptedLatestTerms);
  const activeTaskCount = campaigns.filter(
    (c) => c.status === "ACTIVE" && c.completedTasks < c.totalTasks
  ).length;
  const userInitial = (user?.name || user?.email || "U")
    .slice(0, 1)
    .toUpperCase();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Navigation Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-xs font-bold text-white shadow-xs">
              ST
            </div>
            <div>
              <span className="block text-sm font-bold tracking-tight text-slate-900">
                Social Token Hub
              </span>
              <span className="hidden text-[11px] text-slate-500 sm:block">
                Creator Engagement &amp; bKash Settlement
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/terms"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              Terms ({riskDisclosure.version})
            </Link>

            {user?.role === "ADMIN" && (
              <Link
                href="/admin"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
              >
                Admin Panel
              </Link>
            )}

            {user ? (
              <>
                <div className="flex items-center gap-2 rounded-full border border-slate-200/80 bg-slate-50 py-1 pl-1.5 pr-3 text-xs">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">
                    {userInitial}
                  </span>
                  <span className="hidden max-w-[160px] truncate font-medium text-slate-700 sm:inline">
                    {user.email}
                  </span>
                  {user.isSuspended && (
                    <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                      Suspended
                    </span>
                  )}
                </div>

                <div className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700">
                  {user.availableTokens.toLocaleString()} tokens
                  <span className="mx-1.5 text-emerald-300">·</span>
                  <span>৳{availableBdt}</span>
                </div>

                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={submitting === "logout"}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  Sign Out
                </button>
              </>
            ) : (
              !loading && (
                <a
                  href="/api/auth/google"
                  className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
                >
                  Sign In
                </a>
              )
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
        {banner && (
          <div
            role="status"
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-xs ${
              banner.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-xs font-semibold opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Loading Skeleton */}
        {loading && (
          <div className="space-y-6">
            <div className="h-12 w-full max-w-md animate-pulse rounded-xl bg-slate-200/70" />
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="h-52 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
              <div className="h-52 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
            </div>
          </div>
        )}

        {/* Unauthenticated Landing Hero Card */}
        {!user && !loading && (
          <section className="mx-auto mt-6 max-w-xl rounded-2xl border border-slate-200/80 bg-white p-6 text-center shadow-xs sm:mt-16 sm:p-10">
            <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
              Verified Creator Marketplace
            </span>
            <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Earn Tokens for Social Engagement. Settle via bKash.
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              Launch verified follow, like, and comment campaigns or complete
              tasks for instant token rewards secured by Gmail OTP and an
              immutable ledger.
            </p>

            <div className="mt-6 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs">
                <span className="font-bold text-indigo-600">1.</span>{" "}
                <span className="font-semibold text-slate-800">
                  Sign in with Google
                </span>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs">
                <span className="font-bold text-emerald-600">2.</span>{" "}
                <span className="font-semibold text-slate-800">
                  Complete or Post Tasks
                </span>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 text-xs">
                <span className="font-bold text-pink-600">3.</span>{" "}
                <span className="font-semibold text-slate-800">
                  Instant bKash Settlement
                </span>
              </div>
            </div>

            <div className="mt-8 flex flex-col items-center gap-3">
              <a
                href="/api/auth/google"
                className="inline-flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-6 py-3.5 text-sm font-semibold text-slate-900 shadow-xs transition hover:border-slate-400 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 sm:w-auto"
              >
                <svg
                  className="h-5 w-5"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                Continue with Google
              </a>
              <p className="text-xs text-slate-500">
                Requires accepting{" "}
                <Link
                  href="/terms"
                  className="font-medium text-indigo-600 underline hover:text-indigo-500"
                >
                  Terms &amp; Risk Disclosure ({riskDisclosure.version})
                </Link>
                .
              </p>
            </div>
          </section>
        )}

        {/* Mandatory Risk Consent Gate */}
        {user && !loading && !user.hasAcceptedLatestTerms && (
          <section className="mx-auto max-w-2xl rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-5">
              <div>
                <span className="inline-flex items-center rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-600/20">
                  Account Activation · {riskDisclosure.version}
                </span>
                <h2 className="mt-3 text-xl font-bold text-slate-900">
                  Review Risk Disclosure &amp; Verify Gmail
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Signed in as{" "}
                  <span className="font-semibold text-slate-900">
                    {user.email}
                  </span>
                </p>
              </div>
              <Link
                href="/terms"
                className="text-xs font-semibold text-indigo-600 underline hover:text-indigo-500"
              >
                Full Terms
              </Link>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {riskDisclosure.sections.map((section) => (
                <div
                  key={section.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50 p-4 text-xs"
                >
                  <p className="font-bold text-slate-900">{section.title}</p>
                  <p className="mt-1 leading-relaxed text-slate-600">
                    {section.summary}
                  </p>
                </div>
              ))}
            </div>

            <form onSubmit={handleAcceptTerms} className="mt-6 space-y-5">
              <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-slate-700">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    required
                    checked={acknowledgePlatformRisk}
                    onChange={(e) =>
                      setAcknowledgePlatformRisk(e.target.checked)
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-600"
                  />
                  <span>{riskDisclosure.checkboxes.acknowledgeRiskLabel}</span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    required
                    checked={acknowledgeTokenRules}
                    onChange={(e) => setAcknowledgeTokenRules(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-600"
                  />
                  <span>{riskDisclosure.checkboxes.acceptTermsLabel}</span>
                </label>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">
                    Gmail 6-Digit Activation OTP
                  </label>
                  <button
                    type="button"
                    disabled={
                      registerOtpCooldown > 0 || submitting === "otp:REGISTER"
                    }
                    onClick={() => handleSendOtp("REGISTER")}
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submitting === "otp:REGISTER"
                      ? "Sending..."
                      : registerOtpCooldown > 0
                        ? `Resend in ${registerOtpCooldown}s`
                        : "Send OTP to Gmail"}
                  </button>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  minLength={6}
                  maxLength={6}
                  pattern="\d{6}"
                  placeholder="Enter 6-digit OTP"
                  value={registerOtpCode}
                  onChange={(e) => setRegisterOtpCode(e.target.value)}
                  className="mt-2.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              <button
                type="submit"
                disabled={submitting === "accept-terms"}
                className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-50"
              >
                {submitting === "accept-terms"
                  ? "Verifying OTP & Activating..."
                  : `Accept & Activate Account${config.signupBonusTokens > 0 ? ` (+${config.signupBonusTokens} bonus tokens)` : ""}`}
              </button>
            </form>
          </section>
        )}

        {/* Activated Workspace with Segmented Tab Bar */}
        {user && !loading && isActivated && (
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div
                role="tablist"
                aria-label="Workspace sections"
                className="inline-flex w-full flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-white p-1.5 shadow-xs sm:w-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "earn"}
                  onClick={() => setActiveTab("earn")}
                  className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
                    activeTab === "earn"
                      ? "bg-emerald-600 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  Earn Tokens · Active Tasks ({activeTaskCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "promote"}
                  onClick={() => setActiveTab("promote")}
                  className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
                    activeTab === "promote"
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  Launch Campaign · Promote
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "wallet"}
                  onClick={() => setActiveTab("wallet")}
                  className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
                    activeTab === "wallet"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  Wallet &amp; bKash · Deposits &amp; Payouts
                </button>
              </div>
            </div>

            {/* TAB 1: EARN TOKENS (ACTIVE TASKS) */}
            {activeTab === "earn" && (
              <section className="space-y-4">
                {campaigns.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
                    <p className="text-sm font-medium text-slate-600">
                      No campaigns available right now.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab("promote")}
                      className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700"
                    >
                      Launch the First Campaign
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                    {campaigns.map((c) => {
                      const progressPct = Math.min(
                        100,
                        Math.round(
                          (c.completedTasks / Math.max(1, c.totalTasks)) * 100
                        )
                      );
                      const canClaim =
                        !user.isSuspended &&
                        c.status === "ACTIVE" &&
                        c.completedTasks < c.totalTasks &&
                        !c.isOwner &&
                        !c.hasClaimed;
                      const isDrawerOpen = openClaimId === c.id;
                      const claimValue = claimInputs[c.id] ?? {
                        socialHandle: "",
                        proofUrl: "",
                      };

                      return (
                        <article
                          key={c.id}
                          className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs transition hover:border-slate-300"
                        >
                          <div className="space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1 ring-inset ${ACTION_BADGE_STYLES[c.actionType]}`}
                                >
                                  {c.actionType}
                                </span>
                                <span
                                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                    c.status === "ACTIVE"
                                      ? "bg-slate-100 text-slate-700"
                                      : "bg-slate-100 text-slate-500"
                                  }`}
                                >
                                  {c.status}
                                </span>
                                {c.isOwner && (
                                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700">
                                    Your Campaign
                                  </span>
                                )}
                                {c.hasClaimed && (
                                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                                    Claimed
                                  </span>
                                )}
                              </div>

                              <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                                +{c.rewardTokens} Tokens
                              </span>
                            </div>

                            <div className="space-y-1.5">
                              <p className="truncate text-xs text-slate-500">
                                Target URL
                              </p>
                              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2">
                                <span className="truncate text-xs font-medium text-slate-700">
                                  {c.targetUrl}
                                </span>
                                <a
                                  href={c.targetUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-600 transition hover:border-indigo-200 hover:bg-indigo-50"
                                >
                                  Open Link ↗
                                </a>
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between text-xs">
                                <span className="font-medium text-slate-600">
                                  Progress
                                </span>
                                <span className="font-semibold text-slate-900">
                                  {c.completedTasks} / {c.totalTasks} tasks
                                </span>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                                <div
                                  className="h-full rounded-full bg-emerald-500 transition-all"
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                            </div>
                          </div>

                          <div className="mt-5 border-t border-slate-100 pt-4">
                            {canClaim ? (
                              <div className="space-y-3">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenClaimId(isDrawerOpen ? null : c.id)
                                  }
                                  className={`w-full rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                                    isDrawerOpen
                                      ? "border border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200"
                                      : "bg-emerald-600 text-white shadow-xs hover:bg-emerald-700"
                                  }`}
                                >
                                  {isDrawerOpen
                                    ? "Cancel Submission"
                                    : "Complete Task"}
                                </button>

                                {isDrawerOpen && (
                                  <form
                                    onSubmit={(e) =>
                                      handleCompleteTask(e, c.id)
                                    }
                                    className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50 p-4"
                                  >
                                    <div>
                                      <label className="block text-[11px] font-semibold text-slate-700">
                                        Your Social Handle
                                      </label>
                                      <input
                                        type="text"
                                        required
                                        minLength={2}
                                        placeholder="@your_handle"
                                        value={claimValue.socialHandle}
                                        onChange={(e) =>
                                          setClaimInputs((prev) => ({
                                            ...prev,
                                            [c.id]: {
                                              ...claimValue,
                                              socialHandle: e.target.value,
                                            },
                                          }))
                                        }
                                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[11px] font-semibold text-slate-700">
                                        Proof Screenshot / Action URL
                                      </label>
                                      <input
                                        type="url"
                                        required
                                        placeholder="https://..."
                                        value={claimValue.proofUrl}
                                        onChange={(e) =>
                                          setClaimInputs((prev) => ({
                                            ...prev,
                                            [c.id]: {
                                              ...claimValue,
                                              proofUrl: e.target.value,
                                            },
                                          }))
                                        }
                                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                                      />
                                    </div>
                                    <button
                                      type="submit"
                                      disabled={submitting === `claim:${c.id}`}
                                      className="w-full rounded-lg bg-emerald-600 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      {submitting === `claim:${c.id}`
                                        ? "Verifying..."
                                        : `Submit Proof & Earn +${c.rewardTokens} Tokens`}
                                    </button>
                                  </form>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center justify-between text-xs text-slate-500">
                                <span>
                                  {c.isOwner
                                    ? "You created this campaign"
                                    : c.hasClaimed
                                      ? "Reward already credited"
                                      : user.isSuspended
                                        ? "Account suspended"
                                        : "Campaign completed"}
                                </span>
                                <span className="font-mono text-[11px]">
                                  Locked: {c.lockedTokens}
                                </span>
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* TAB 2: LAUNCH CAMPAIGN (PROMOTE) */}
            {activeTab === "promote" && (
              <section className="mx-auto grid max-w-4xl grid-cols-1 gap-8 lg:grid-cols-5">
                <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8 lg:col-span-3">
                  <h2 className="text-lg font-bold text-slate-900">
                    Launch a Promotion Campaign
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Tokens are locked upfront in an atomic transaction and paid
                    out per verified completion.
                  </p>

                  <form
                    onSubmit={handleCreateCampaign}
                    className="mt-6 space-y-5"
                  >
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Engagement Action
                      </label>
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        {(["FOLLOW", "LIKE", "COMMENT"] as const).map(
                          (type) => (
                            <button
                              key={type}
                              type="button"
                              onClick={() => setActionType(type)}
                              className={`rounded-xl border py-2.5 text-xs font-bold transition ${
                                actionType === type
                                  ? "border-indigo-600 bg-indigo-600 text-white shadow-xs"
                                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                              }`}
                            >
                              {type}
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Target Social URL
                      </label>
                      <input
                        type="url"
                        required
                        placeholder="https://instagram.com/yourhandle"
                        value={targetUrl}
                        onChange={(e) => setTargetUrl(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Reward per Task (Tokens)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={100000}
                          required
                          value={rewardTokens}
                          onChange={(e) =>
                            setRewardTokens(Number(e.target.value))
                          }
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Total Tasks
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={100000}
                          required
                          value={totalTasks}
                          onChange={(e) =>
                            setTotalTasks(Number(e.target.value))
                          }
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        user.isSuspended ||
                        remainingAfterLock < 0 ||
                        submitting === "campaign"
                      }
                      className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting === "campaign"
                        ? "Locking Tokens..."
                        : remainingAfterLock < 0
                          ? "Insufficient Token Balance"
                          : `Lock ${estimatedLock.toLocaleString()} Tokens & Launch`}
                    </button>
                  </form>
                </div>

                {/* Sticky Live Cost Breakdown Card */}
                <aside className="lg:col-span-2">
                  <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs lg:sticky lg:top-24">
                    <h3 className="text-sm font-bold text-slate-900">
                      Live Cost Breakdown
                    </h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Calculated at {config.platformFeePercent}% platform fee.
                    </p>

                    <dl className="mt-5 space-y-3 text-xs">
                      <div className="flex items-center justify-between">
                        <dt className="text-slate-600">Reward Pool</dt>
                        <dd className="font-semibold text-slate-900">
                          {basePool.toLocaleString()} tokens
                        </dd>
                      </div>
                      <div className="flex items-center justify-between">
                        <dt className="text-slate-600">
                          Platform Fee ({perTaskFee}/task)
                        </dt>
                        <dd className="font-semibold text-slate-900">
                          {estimatedFee.toLocaleString()} tokens
                        </dd>
                      </div>
                      <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm">
                        <dt className="font-bold text-slate-900">
                          Total Token Lock
                        </dt>
                        <dd className="font-bold text-indigo-600">
                          {estimatedLock.toLocaleString()} tokens
                        </dd>
                      </div>
                      <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                        <dt className="text-slate-600">Current Balance</dt>
                        <dd className="font-medium text-slate-800">
                          {user.availableTokens.toLocaleString()} tokens
                        </dd>
                      </div>
                      <div className="flex items-center justify-between">
                        <dt className="text-slate-600">Remaining Balance</dt>
                        <dd
                          className={`font-bold ${
                            remainingAfterLock < 0
                              ? "text-rose-600"
                              : "text-emerald-600"
                          }`}
                        >
                          {remainingAfterLock.toLocaleString()} tokens
                        </dd>
                      </div>
                    </dl>

                    {remainingAfterLock < 0 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab("wallet")}
                        className="mt-5 w-full rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                      >
                        Top up Tokens via bKash →
                      </button>
                    )}
                  </div>
                </aside>
              </section>
            )}

            {/* TAB 3: WALLET & BKASH */}
            {activeTab === "wallet" && (
              <div className="space-y-8">
                <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
                  {/* Left Card: Buy Tokens via bKash */}
                  <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-lg font-bold text-slate-900">
                        Buy Tokens via bKash
                      </h2>
                      <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                        Gmail OTP Required
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                      <div>
                        <p className="text-[11px] font-medium text-emerald-800">
                          Send Money to bKash Number
                        </p>
                        <p className="mt-0.5 font-mono text-base font-bold text-emerald-950">
                          {config.bkashMerchantNumber}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleCopyMerchant}
                        className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 shadow-xs transition hover:bg-emerald-50"
                      >
                        {copiedMerchant ? "Copied!" : "Copy Number"}
                      </button>
                    </div>

                    <form
                      onSubmit={handleCreateDeposit}
                      className="mt-5 space-y-4"
                    >
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Sender bKash Number
                        </label>
                        <input
                          type="tel"
                          required
                          placeholder="01712345678"
                          value={senderBkash}
                          onChange={(e) => setSenderBkash(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            bKash TrxID
                          </label>
                          <input
                            type="text"
                            required
                            minLength={6}
                            maxLength={20}
                            placeholder="8N7A6B5C4D"
                            value={depositTrxId}
                            onChange={(e) => setDepositTrxId(e.target.value)}
                            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm uppercase text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            Amount Sent (BDT)
                          </label>
                          <input
                            type="number"
                            min={50}
                            max={50000}
                            step={1}
                            required
                            value={depositBdt}
                            onChange={(e) =>
                              setDepositBdt(Number(e.target.value))
                            }
                            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-2.5 text-xs">
                        <span className="text-slate-600">
                          Tokens to Credit
                        </span>
                        <span className="font-bold text-emerald-700">
                          {estimatedDepositTokens.toLocaleString()} tokens
                        </span>
                      </div>

                      <div>
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Gmail 6-Digit OTP
                          </label>
                          <button
                            type="button"
                            disabled={
                              user.isSuspended ||
                              depositOtpCooldown > 0 ||
                              submitting === "otp:DEPOSIT"
                            }
                            onClick={() => handleSendOtp("DEPOSIT")}
                            className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 disabled:cursor-not-allowed disabled:text-slate-400"
                          >
                            {submitting === "otp:DEPOSIT"
                              ? "Sending..."
                              : depositOtpCooldown > 0
                                ? `Resend in ${depositOtpCooldown}s`
                                : "Send OTP to Gmail"}
                          </button>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          minLength={6}
                          maxLength={6}
                          pattern="\d{6}"
                          placeholder="123456"
                          value={depositOtpCode}
                          onChange={(e) => setDepositOtpCode(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={
                          user.isSuspended || submitting === "deposit"
                        }
                        className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {submitting === "deposit"
                          ? "Verifying OTP & Submitting..."
                          : "Submit bKash Deposit"}
                      </button>
                    </form>
                  </section>

                  {/* Right Card: Withdraw to bKash */}
                  <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-lg font-bold text-slate-900">
                        Withdraw to bKash
                      </h2>
                      <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                        Min {config.minWithdrawalTokens} tokens
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50 p-4">
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">
                          Available for Payout
                        </p>
                        <p className="mt-0.5 text-base font-bold text-slate-900">
                          {user.availableTokens.toLocaleString()} tokens{" "}
                          <span className="text-sm font-semibold text-emerald-600">
                            (৳{availableBdt} BDT)
                          </span>
                        </p>
                      </div>
                      <span className="text-xs font-medium text-slate-500">
                        1 token = {config.tokenToBdtRate} BDT
                      </span>
                    </div>

                    <form
                      onSubmit={handleCreateWithdrawal}
                      className="mt-5 space-y-4"
                    >
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Recipient bKash Number
                        </label>
                        <input
                          type="tel"
                          required
                          placeholder="01712345678"
                          value={bkashPhone}
                          onChange={(e) => setBkashPhone(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Tokens to Withdraw
                        </label>
                        <input
                          type="number"
                          min={config.minWithdrawalTokens}
                          max={1000000}
                          step={1}
                          required
                          value={withdrawTokens}
                          onChange={(e) =>
                            setWithdrawTokens(Number(e.target.value))
                          }
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-2.5 text-xs">
                        <span className="text-slate-600">
                          Estimated bKash Payout
                        </span>
                        <span className="font-bold text-indigo-700">
                          ৳{estimatedBdt} BDT
                        </span>
                      </div>

                      <div>
                        <div className="flex items-center justify-between">
                          <label className="block text-xs font-semibold text-slate-700">
                            Gmail 6-Digit OTP
                          </label>
                          <button
                            type="button"
                            disabled={
                              user.isSuspended ||
                              withdrawOtpCooldown > 0 ||
                              submitting === "otp:WITHDRAWAL"
                            }
                            onClick={() => handleSendOtp("WITHDRAWAL")}
                            className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 disabled:cursor-not-allowed disabled:text-slate-400"
                          >
                            {submitting === "otp:WITHDRAWAL"
                              ? "Sending..."
                              : withdrawOtpCooldown > 0
                                ? `Resend in ${withdrawOtpCooldown}s`
                                : "Send OTP to Gmail"}
                          </button>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          minLength={6}
                          maxLength={6}
                          pattern="\d{6}"
                          placeholder="123456"
                          value={withdrawOtpCode}
                          onChange={(e) => setWithdrawOtpCode(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={
                          user.isSuspended || submitting === "withdrawal"
                        }
                        className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {submitting === "withdrawal"
                          ? "Verifying OTP & Holding..."
                          : "Request bKash Payout"}
                      </button>
                    </form>
                  </section>
                </div>

                {/* Tabbed Transaction History */}
                <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                    <h2 className="text-base font-bold text-slate-900">
                      Transaction History
                    </h2>
                    <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                      <button
                        type="button"
                        onClick={() => setHistoryTab("deposits")}
                        className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                          historyTab === "deposits"
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        Deposit History ({deposits.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryTab("withdrawals")}
                        className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                          historyTab === "withdrawals"
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        Withdrawal History ({withdrawals.length})
                      </button>
                    </div>
                  </div>

                  {historyTab === "deposits" ? (
                    deposits.length === 0 ? (
                      <p className="mt-6 rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                        No bKash deposit requests submitted yet.
                      </p>
                    ) : (
                      <div className="mt-4 overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                            <tr>
                              <th className="py-3 pr-4 font-semibold">TrxID</th>
                              <th className="py-3 pr-4 font-semibold">Sender</th>
                              <th className="py-3 pr-4 font-semibold">Amount</th>
                              <th className="py-3 pr-4 font-semibold">Tokens</th>
                              <th className="py-3 font-semibold">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {deposits.map((d) => (
                              <tr key={d.id}>
                                <td className="py-3.5 pr-4 font-mono font-semibold text-slate-900">
                                  {d.bkashTrxId}
                                </td>
                                <td className="py-3.5 pr-4 font-mono text-slate-600">
                                  {d.senderBkash}
                                </td>
                                <td className="py-3.5 pr-4 font-medium text-slate-900">
                                  ৳{d.bdtAmount}
                                </td>
                                <td className="py-3.5 pr-4 font-semibold text-emerald-700">
                                  +{d.tokensRequested.toLocaleString()}
                                </td>
                                <td className="py-3.5">
                                  <span
                                    className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                      d.status === "PENDING"
                                        ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/20"
                                        : d.status === "APPROVED"
                                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                          : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                                    }`}
                                  >
                                    {d.status}
                                  </span>
                                  {d.adminNote && (
                                    <span className="ml-2 text-[11px] text-slate-500">
                                      {d.adminNote}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )
                  ) : withdrawals.length === 0 ? (
                    <p className="mt-6 rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                      No withdrawal requests submitted yet.
                    </p>
                  ) : (
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                          <tr>
                            <th className="py-3 pr-4 font-semibold">
                              bKash Number
                            </th>
                            <th className="py-3 pr-4 font-semibold">Tokens</th>
                            <th className="py-3 pr-4 font-semibold">Payout</th>
                            <th className="py-3 pr-4 font-semibold">TrxID</th>
                            <th className="py-3 font-semibold">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {withdrawals.map((w) => (
                            <tr key={w.id}>
                              <td className="py-3.5 pr-4 font-mono font-semibold text-slate-900">
                                {w.bkashPhone}
                              </td>
                              <td className="py-3.5 pr-4 font-medium text-slate-700">
                                {w.tokensAmount.toLocaleString()}
                              </td>
                              <td className="py-3.5 pr-4 font-semibold text-indigo-700">
                                ৳{w.bdtAmount} BDT
                              </td>
                              <td className="py-3.5 pr-4 font-mono text-slate-600">
                                {w.bkashTrxId || "—"}
                              </td>
                              <td className="py-3.5">
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                    w.status === "PENDING"
                                      ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/20"
                                      : w.status === "COMPLETED"
                                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                        : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                                  }`}
                                >
                                  {w.status === "COMPLETED" ? "PAID" : w.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
