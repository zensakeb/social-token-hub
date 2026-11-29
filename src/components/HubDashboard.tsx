"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { RiskDisclosureDocument } from "@/lib/compliance/risk-disclosure";

type UserRole = "USER" | "BUYER" | "ADMIN";
type ActionType = "FOLLOW" | "LIKE" | "COMMENT";
type OtpPurpose = "REGISTER" | "DEPOSIT" | "WITHDRAWAL";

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
  google_oauth_failed: "Google sign-in was cancelled or failed. Please try again.",
  invalid_oauth_state: "Invalid OAuth state. Please start Google sign-in again.",
  token_exchange_failed: "Could not complete Google token exchange.",
  missing_access_token: "Google did not return an access token.",
  userinfo_failed: "Could not retrieve your Google profile.",
  email_not_verified: "Your Google account email must be verified to register.",
  account_suspended: "Your account is suspended due to policy or clawback review.",
  google_callback_error: "An unexpected error occurred during Google sign-in.",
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
  const estimatedBdt = (
    Math.max(0, withdrawTokens) * config.tokenToBdtRate
  ).toFixed(2);
  const estimatedDepositTokens = Math.round(
    Math.max(0, depositBdt) / config.tokenToBdtRate
  );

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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/20 text-sm font-bold text-emerald-300 ring-1 ring-emerald-500/40">
              ST
            </div>
            <div>
              <h1 className="text-base font-semibold text-white">
                Social Token Hub
              </h1>
              <p className="text-xs text-slate-400">
                Google OAuth · Gmail OTP · bKash Settlement
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/terms"
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white"
            >
              Terms &amp; Risk ({riskDisclosure.version})
            </Link>

            {user?.role === "ADMIN" && (
              <Link
                href="/admin"
                className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25"
              >
                Admin Panel
              </Link>
            )}

            {user ? (
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs">
                  <span className="text-slate-300">{user.email}</span>
                  <span className="mx-2 text-slate-600">|</span>
                  <span className="font-semibold text-emerald-300">
                    {user.availableTokens.toLocaleString()} tokens
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={submitting === "logout"}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                >
                  Logout
                </button>
              </div>
            ) : (
              <span className="rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-400">
                {loading ? "Checking session..." : "Not signed in"}
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6">
        {banner && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm ${
              banner.type === "success"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {banner.text}
          </div>
        )}

        {/* Unauthenticated: Prominent Continue with Google CTA */}
        {!user && !loading && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center">
            <h2 className="text-xl font-bold text-white">
              Sign in or Register with Google
            </h2>
            <p className="mx-auto mt-2 max-w-xl text-sm text-slate-400">
              Accounts are verified strictly via Google OAuth. Your Gmail
              address also secures bKash token deposits and withdrawals with
              one-time OTP verification.
            </p>
            <div className="mt-6 flex flex-col items-center justify-center gap-3">
              <a
                href="/api/auth/google"
                className="inline-flex items-center gap-3 rounded-xl bg-white px-6 py-3 text-sm font-semibold text-slate-950 shadow-lg transition hover:bg-slate-100"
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
                By continuing, you will review and accept{" "}
                <Link
                  href="/terms"
                  className="text-emerald-400 underline hover:text-emerald-300"
                >
                  Terms &amp; Risk Disclosure ({riskDisclosure.version})
                </Link>
                .
              </p>
            </div>
          </section>
        )}

        {/* Mandatory Risk Disclosure Gate for signed-in users who haven't accepted terms */}
        {user && !user.hasAcceptedLatestTerms && (
          <section className="rounded-2xl border border-amber-500/40 bg-slate-900/90 p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div>
                <span className="inline-flex items-center rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300">
                  Mandatory Risk Disclosure Gate · {riskDisclosure.version}
                </span>
                <h2 className="mt-2 text-lg font-bold text-white">
                  Activate Your Account ({user.email})
                </h2>
              </div>
              <Link
                href="/terms"
                className="text-xs font-medium text-emerald-400 underline hover:text-emerald-300"
              >
                Read Full Terms &amp; Risk Disclosure
              </Link>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {riskDisclosure.sections.map((section) => (
                <div
                  key={section.id}
                  className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs"
                >
                  <p className="font-semibold text-white">{section.title}</p>
                  <p className="mt-1 text-slate-400">{section.summary}</p>
                </div>
              ))}
            </div>

            <form onSubmit={handleAcceptTerms} className="mt-6 space-y-4">
              <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs text-slate-200">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    required
                    checked={acknowledgePlatformRisk}
                    onChange={(e) =>
                      setAcknowledgePlatformRisk(e.target.checked)
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 accent-emerald-500"
                  />
                  <span>{riskDisclosure.checkboxes.acknowledgeRiskLabel}</span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    required
                    checked={acknowledgeTokenRules}
                    onChange={(e) => setAcknowledgeTokenRules(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 accent-emerald-500"
                  />
                  <span>{riskDisclosure.checkboxes.acceptTermsLabel}</span>
                </label>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Gmail 6-Digit Activation OTP
                  </label>
                  <button
                    type="button"
                    disabled={
                      registerOtpCooldown > 0 || submitting === "otp:REGISTER"
                    }
                    onClick={() => handleSendOtp("REGISTER")}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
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
                  placeholder="Enter 6-digit OTP from Gmail"
                  value={registerOtpCode}
                  onChange={(e) => setRegisterOtpCode(e.target.value)}
                  className="mt-2.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 font-mono text-sm tracking-widest text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting === "accept-terms"}
                className="w-full rounded-xl bg-emerald-500 py-3 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {submitting === "accept-terms"
                  ? "Verifying OTP & Activating..."
                  : `Accept & Activate Account${config.signupBonusTokens > 0 ? ` (+${config.signupBonusTokens} bonus tokens)` : ""}`}
              </button>
            </form>
          </section>
        )}

        {/* Activated User Workspace */}
        {(!user || isActivated) && (
          <>
            <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
              {/* Column 1: Account Wallet or Quick Google Login */}
              <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                {user ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
                        Account Wallet
                      </h2>
                      <div className="flex items-center gap-2">
                        {user.isSuspended && (
                          <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
                            Suspended
                          </span>
                        )}
                        <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                          {user.role}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                      <p className="text-xs text-slate-400">
                        Available Balance
                      </p>
                      <p className="mt-1 text-3xl font-bold text-white">
                        {user.availableTokens.toLocaleString()}{" "}
                        <span className="text-sm font-normal text-emerald-400">
                          tokens
                        </span>
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        Est. payout value:{" "}
                        {(
                          user.availableTokens * config.tokenToBdtRate
                        ).toFixed(2)}{" "}
                        BDT (1 token = {config.tokenToBdtRate} BDT)
                      </p>
                    </div>

                    <div className="space-y-1 text-xs text-slate-400">
                      <p className="truncate">
                        Gmail:{" "}
                        <span className="text-slate-200">{user.email}</span>
                      </p>
                      {user.name && (
                        <p className="truncate">
                          Name:{" "}
                          <span className="text-slate-200">{user.name}</span>
                        </p>
                      )}
                      <p>
                        Platform Fee:{" "}
                        <span className="text-slate-200">
                          {config.platformFeePercent}%
                        </span>
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <h2 className="text-base font-semibold text-white">
                      Google Account Required
                    </h2>
                    <p className="text-xs text-slate-400">
                      Sign in with Google to unlock campaign creation, task
                      rewards, bKash deposits, and Gmail-OTP protected
                      withdrawals.
                    </p>
                    <a
                      href="/api/auth/google"
                      className="block w-full rounded-lg bg-white py-2.5 text-center text-sm font-semibold text-slate-950 transition hover:bg-slate-100"
                    >
                      Continue with Google
                    </a>
                  </div>
                )}
              </section>

              {/* Column 2: Create Campaign */}
              <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">
                    Create Campaign
                  </h2>
                  <span className="text-xs text-slate-400">
                    Fee: {config.platformFeePercent}%
                  </span>
                </div>

                <form onSubmit={handleCreateCampaign} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300">
                      Action Type
                    </label>
                    <select
                      value={actionType}
                      onChange={(e) =>
                        setActionType(e.target.value as ActionType)
                      }
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                    >
                      <option value="FOLLOW">FOLLOW</option>
                      <option value="LIKE">LIKE</option>
                      <option value="COMMENT">COMMENT</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300">
                      Target Social URL
                    </label>
                    <input
                      type="url"
                      required
                      placeholder="https://example.com/profile"
                      value={targetUrl}
                      onChange={(e) => setTargetUrl(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Reward / Task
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
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Total Tasks
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        required
                        value={totalTasks}
                        onChange={(e) => setTotalTasks(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300 space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Reward Pool:</span>
                      <span>{basePool.toLocaleString()} tokens</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">
                        Platform Fee ({perTaskFee}/task):
                      </span>
                      <span>{estimatedFee.toLocaleString()} tokens</span>
                    </div>
                    <div className="flex justify-between border-t border-slate-800 pt-1 font-semibold text-white">
                      <span>Total Locked Upfront:</span>
                      <span className="text-emerald-300">
                        {estimatedLock.toLocaleString()} tokens
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!isActivated || submitting === "campaign"}
                    className="w-full rounded-lg bg-indigo-500 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {!user
                      ? "Sign in to Launch Campaign"
                      : submitting === "campaign"
                        ? "Locking Tokens..."
                        : "Lock Tokens & Launch"}
                  </button>
                </form>
              </section>

              {/* Column 3: Buy Tokens via bKash (Deposit) with Gmail OTP */}
              <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">
                    Buy Tokens via bKash
                  </h2>
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                    OTP Protected
                  </span>
                </div>

                <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-slate-300">
                  <p className="text-slate-400">Send Money to bKash Number:</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-emerald-300">
                    {config.bkashMerchantNumber}
                  </p>
                </div>

                <form onSubmit={handleCreateDeposit} className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300">
                      Sender bKash Number
                    </label>
                    <input
                      type="tel"
                      required
                      placeholder="01712345678"
                      value={senderBkash}
                      onChange={(e) => setSenderBkash(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300">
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
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm uppercase text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300">
                      Amount Sent (BDT)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={50000}
                      step={1}
                      required
                      value={depositBdt}
                      onChange={(e) => setDepositBdt(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-slate-300">
                        Gmail 6-Digit OTP
                      </label>
                      <button
                        type="button"
                        disabled={
                          !isActivated ||
                          depositOtpCooldown > 0 ||
                          submitting === "otp:DEPOSIT"
                        }
                        onClick={() => handleSendOtp("DEPOSIT")}
                        className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 disabled:cursor-not-allowed disabled:text-slate-500"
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
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm tracking-widest text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300">
                    <div className="flex justify-between font-semibold text-white">
                      <span className="text-slate-400">Tokens Credited:</span>
                      <span className="text-emerald-300">
                        {estimatedDepositTokens.toLocaleString()} tokens
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!isActivated || submitting === "deposit"}
                    className="w-full rounded-lg bg-emerald-600 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {!user
                      ? "Sign in to Submit TrxID"
                      : submitting === "deposit"
                        ? "Verifying OTP & Submitting..."
                        : "Submit bKash Deposit"}
                  </button>
                </form>
              </section>

              {/* Column 4: Withdraw to bKash with Gmail OTP */}
              <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">
                    Withdraw to bKash
                  </h2>
                  <span className="rounded-full bg-pink-500/15 px-2.5 py-0.5 text-xs font-medium text-pink-300">
                    Min {config.minWithdrawalTokens}
                  </span>
                </div>

                <form onSubmit={handleCreateWithdrawal} className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300">
                      bKash Personal Number
                    </label>
                    <input
                      type="tel"
                      required
                      placeholder="01712345678"
                      value={bkashPhone}
                      onChange={(e) => setBkashPhone(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-pink-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300">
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
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-pink-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-slate-300">
                        Gmail 6-Digit OTP
                      </label>
                      <button
                        type="button"
                        disabled={
                          !isActivated ||
                          withdrawOtpCooldown > 0 ||
                          submitting === "otp:WITHDRAWAL"
                        }
                        onClick={() => handleSendOtp("WITHDRAWAL")}
                        className="text-xs font-semibold text-pink-400 hover:text-pink-300 disabled:cursor-not-allowed disabled:text-slate-500"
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
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm tracking-widest text-white placeholder-slate-500 focus:border-pink-500 focus:outline-none"
                    />
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300 space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Rate:</span>
                      <span>1 token = {config.tokenToBdtRate} BDT</span>
                    </div>
                    <div className="flex justify-between border-t border-slate-800 pt-1 font-semibold text-white">
                      <span>Estimated bKash Payout:</span>
                      <span className="text-pink-300">{estimatedBdt} BDT</span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!isActivated || submitting === "withdrawal"}
                    className="w-full rounded-lg bg-pink-600 py-2.5 text-sm font-semibold text-white transition hover:bg-pink-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {!user
                      ? "Sign in to Request Payout"
                      : submitting === "withdrawal"
                        ? "Verifying OTP & Holding..."
                        : "Request bKash Payout"}
                  </button>
                </form>
              </section>
            </div>

            {/* Bottom grid: Active Campaigns (with Complete & Earn) + User Deposits & Withdrawals */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                <h2 className="text-base font-semibold text-white">
                  Campaign Marketplace ({campaigns.length})
                </h2>
                {campaigns.length === 0 ? (
                  <p className="mt-4 text-sm text-slate-400">
                    No campaigns launched yet.
                  </p>
                ) : (
                  <div className="mt-4 space-y-4">
                    {campaigns.map((c) => {
                      const canClaim =
                        isActivated &&
                        !user?.isSuspended &&
                        c.status === "ACTIVE" &&
                        c.completedTasks < c.totalTasks &&
                        !c.isOwner &&
                        !c.hasClaimed;
                      const claimValue = claimInputs[c.id] ?? {
                        socialHandle: "",
                        proofUrl: "",
                      };

                      return (
                        <div
                          key={c.id}
                          className="space-y-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-semibold text-indigo-300">
                                  {c.actionType}
                                </span>
                                <span className="text-slate-400">
                                  {c.completedTasks}/{c.totalTasks} tasks
                                </span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    c.status === "ACTIVE"
                                      ? "bg-emerald-500/15 text-emerald-300"
                                      : "bg-slate-800 text-slate-400"
                                  }`}
                                >
                                  {c.status}
                                </span>
                                {c.isOwner && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                    Your Campaign
                                  </span>
                                )}
                                {c.hasClaimed && (
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                    Completed by You
                                  </span>
                                )}
                              </div>
                              <a
                                href={c.targetUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1.5 block truncate text-sky-300 hover:underline"
                              >
                                {c.targetUrl}
                              </a>
                            </div>
                            <div className="text-right">
                              <p className="font-semibold text-emerald-300">
                                +{c.rewardTokens} / task
                              </p>
                              <p className="text-slate-500">
                                Locked: {c.lockedTokens}
                              </p>
                            </div>
                          </div>

                          {canClaim && (
                            <form
                              onSubmit={(e) => handleCompleteTask(e, c.id)}
                              className="grid gap-2 border-t border-slate-800 pt-3 sm:grid-cols-5"
                            >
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
                                className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                              />
                              <input
                                type="url"
                                required
                                placeholder="https://proof-link..."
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
                                className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                              />
                              <button
                                type="submit"
                                disabled={submitting === `claim:${c.id}`}
                                className="rounded-lg bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                              >
                                {submitting === `claim:${c.id}`
                                  ? "Verifying..."
                                  : "Complete & Earn"}
                              </button>
                            </form>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <div className="space-y-6">
                <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                  <h2 className="text-base font-semibold text-white">
                    Your bKash Deposits ({deposits.length})
                  </h2>
                  {!user ? (
                    <p className="mt-4 text-sm text-slate-400">
                      Sign in with Google to view your token top-up history.
                    </p>
                  ) : deposits.length === 0 ? (
                    <p className="mt-4 text-sm text-slate-400">
                      No bKash deposit requests submitted yet.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-3">
                      {deposits.map((d) => (
                        <div
                          key={d.id}
                          className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs"
                        >
                          <div>
                            <p className="font-mono font-semibold text-white">
                              TrxID: {d.bkashTrxId}
                            </p>
                            <p className="mt-1 text-slate-400">
                              {d.bdtAmount} BDT →{" "}
                              {d.tokensRequested.toLocaleString()} tokens (from{" "}
                              {d.senderBkash})
                            </p>
                            {d.adminNote && (
                              <p className="mt-1 text-[11px] text-slate-500">
                                Note: {d.adminNote}
                              </p>
                            )}
                          </div>
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-medium ${
                              d.status === "PENDING"
                                ? "bg-amber-500/15 text-amber-300"
                                : d.status === "APPROVED"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-rose-500/15 text-rose-300"
                            }`}
                          >
                            {d.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                  <h2 className="text-base font-semibold text-white">
                    Your bKash Withdrawals ({withdrawals.length})
                  </h2>
                  {!user ? (
                    <p className="mt-4 text-sm text-slate-400">
                      Sign in with Google to view your withdrawal ledger.
                    </p>
                  ) : withdrawals.length === 0 ? (
                    <p className="mt-4 text-sm text-slate-400">
                      No withdrawal requests submitted yet.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-3">
                      {withdrawals.map((w) => (
                        <div
                          key={w.id}
                          className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-white">
                              {w.bkashPhone}
                            </p>
                            <p className="mt-1 text-slate-400">
                              {w.tokensAmount.toLocaleString()} tokens →{" "}
                              {w.bdtAmount} BDT
                            </p>
                          </div>
                          <div className="text-right">
                            <span
                              className={`rounded-full px-2.5 py-0.5 font-medium ${
                                w.status === "PENDING"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : w.status === "COMPLETED"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              {w.status}
                            </span>
                            {w.bkashTrxId && (
                              <p className="mt-1 font-mono text-[11px] text-slate-500">
                                TrxID: {w.bkashTrxId}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
