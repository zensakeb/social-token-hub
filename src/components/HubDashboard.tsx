"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { RiskDisclosureDocument } from "@/lib/compliance/risk-disclosure";

type UserRole = "USER" | "BUYER" | "ADMIN";
type ActionType = "FOLLOW" | "LIKE" | "COMMENT";

interface UserInfo {
  id: string;
  phone: string;
  role: UserRole;
  availableTokens: number;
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
  const [authTab, setAuthTab] = useState<"register" | "login">("register");
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Registration state
  const [regPhone, setRegPhone] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regRole, setRegRole] = useState<"USER" | "BUYER">("BUYER");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acknowledgeRisk, setAcknowledgeRisk] = useState(false);

  // Login state
  const [loginPhone, setLoginPhone] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  // Campaign form state
  const [actionType, setActionType] = useState<ActionType>("FOLLOW");
  const [targetUrl, setTargetUrl] = useState("");
  const [rewardTokens, setRewardTokens] = useState(10);
  const [totalTasks, setTotalTasks] = useState(10);

  // Deposit form state
  const [senderBkash, setSenderBkash] = useState("");
  const [depositTrxId, setDepositTrxId] = useState("");
  const [depositBdt, setDepositBdt] = useState(100);

  // Withdrawal form state
  const [bkashPhone, setBkashPhone] = useState("");
  const [withdrawTokens, setWithdrawTokens] = useState(200);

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

      if (nextUser) {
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

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("register");
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: regPhone,
          password: regPassword,
          role: regRole,
          termsVersion: riskDisclosure.version,
          acceptTerms,
          acknowledgeRisk,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({ type: "error", text: detail || "Registration failed" });
        return;
      }
      setUser(data.user);
      setRegPassword("");
      setBanner({
        type: "success",
        text: `Account registered (${data.user.phone}). Consent recorded for ${riskDisclosure.version}.`,
      });
      await loadData();
    } finally {
      setSubmitting(null);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSubmitting("login");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: loginPhone,
          password: loginPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = data.details?.[0]?.message || data.error;
        setBanner({ type: "error", text: detail || "Login failed" });
        return;
      }
      setUser(data.user);
      setLoginPassword("");
      setBanner({
        type: "success",
        text: `Signed in as ${data.user.phone}.`,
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
                Row-Locked Ledger · Campaigns · bKash Settlement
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
                  <span className="text-slate-400">{user.phone}</span>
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

        {/* Top Grid: Auth/Wallet, Create Campaign, Buy Tokens via bKash, bKash Withdrawal */}
        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
          {/* Column 1: Auth or Wallet Summary */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            {!user ? (
              <div>
                <div className="mb-5 flex rounded-lg bg-slate-950 p-1">
                  <button
                    type="button"
                    onClick={() => setAuthTab("register")}
                    className={`flex-1 rounded-md py-2 text-xs font-semibold transition ${
                      authTab === "register"
                        ? "bg-emerald-500 text-slate-950"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Register
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthTab("login")}
                    className={`flex-1 rounded-md py-2 text-xs font-semibold transition ${
                      authTab === "login"
                        ? "bg-emerald-500 text-slate-950"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Login
                  </button>
                </div>

                {authTab === "register" ? (
                  <form onSubmit={handleRegister} className="space-y-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Mobile Number (BD)
                      </label>
                      <input
                        type="tel"
                        required
                        placeholder="01712345678"
                        value={regPhone}
                        onChange={(e) => setRegPhone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Password (min 8 chars)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Account Role
                      </label>
                      <select
                        value={regRole}
                        onChange={(e) =>
                          setRegRole(e.target.value as "USER" | "BUYER")
                        }
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                      >
                        <option value="BUYER">Buyer (Launch Campaigns)</option>
                        <option value="USER">Earner (Complete Tasks)</option>
                      </select>
                    </div>

                    <div className="space-y-2.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 text-xs text-slate-300">
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          required
                          checked={acceptTerms}
                          onChange={(e) => setAcceptTerms(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 accent-emerald-500"
                        />
                        <span>
                          {riskDisclosure.checkboxes.acceptTermsLabel}{" "}
                          <Link
                            href="/terms"
                            className="text-emerald-400 underline hover:text-emerald-300"
                          >
                            Read Terms
                          </Link>
                        </span>
                      </label>

                      <label className="flex cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          required
                          checked={acknowledgeRisk}
                          onChange={(e) =>
                            setAcknowledgeRisk(e.target.checked)
                          }
                          className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 accent-emerald-500"
                        />
                        <span>
                          {riskDisclosure.checkboxes.acknowledgeRiskLabel}
                        </span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting === "register"}
                      className="w-full rounded-lg bg-emerald-500 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                    >
                      {submitting === "register"
                        ? "Creating Account..."
                        : `Create Account (+${config.signupBonusTokens} bonus tokens)`}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleLogin} className="space-y-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Mobile Number (BD)
                      </label>
                      <input
                        type="tel"
                        required
                        placeholder="01712345678"
                        value={loginPhone}
                        onChange={(e) => setLoginPhone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300">
                        Password
                      </label>
                      <input
                        type="password"
                        required
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submitting === "login"}
                      className="w-full rounded-lg bg-emerald-500 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                    >
                      {submitting === "login" ? "Signing In..." : "Sign In"}
                    </button>
                  </form>
                )}
              </div>
            ) : (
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
                  <p className="text-xs text-slate-400">Available Balance</p>
                  <p className="mt-1 text-3xl font-bold text-white">
                    {user.availableTokens.toLocaleString()}{" "}
                    <span className="text-sm font-normal text-emerald-400">
                      tokens
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Est. payout value:{" "}
                    {(user.availableTokens * config.tokenToBdtRate).toFixed(2)}{" "}
                    BDT (1 token = {config.tokenToBdtRate} BDT)
                  </p>
                </div>

                <div className="space-y-1 text-xs text-slate-400">
                  <p>
                    Phone: <span className="text-slate-200">{user.phone}</span>
                  </p>
                  <p>
                    Platform Fee:{" "}
                    <span className="text-slate-200">
                      {config.platformFeePercent}%
                    </span>
                  </p>
                </div>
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
                  onChange={(e) => setActionType(e.target.value as ActionType)}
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
                    onChange={(e) => setRewardTokens(Number(e.target.value))}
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
                disabled={!user || submitting === "campaign"}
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

          {/* Column 3: Buy Tokens via bKash */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                Buy Tokens via bKash
              </h2>
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                Top-up
              </span>
            </div>

            <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-slate-300">
              <p className="text-slate-400">Send Money to bKash Number:</p>
              <p className="mt-0.5 font-mono text-sm font-bold text-emerald-300">
                {config.bkashMerchantNumber}
              </p>
            </div>

            <form onSubmit={handleCreateDeposit} className="space-y-3.5">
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
                disabled={!user || submitting === "deposit"}
                className="w-full rounded-lg bg-emerald-600 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {!user
                  ? "Sign in to Submit TrxID"
                  : submitting === "deposit"
                    ? "Submitting Deposit..."
                    : "Submit bKash Deposit"}
              </button>
            </form>
          </section>

          {/* Column 4: bKash Withdrawal */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                bKash Withdrawal
              </h2>
              <span className="rounded-full bg-pink-500/15 px-2.5 py-0.5 text-xs font-medium text-pink-300">
                Min {config.minWithdrawalTokens} tokens
              </span>
            </div>

            <form onSubmit={handleCreateWithdrawal} className="space-y-4">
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
                  onChange={(e) => setWithdrawTokens(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-pink-500 focus:outline-none"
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
                disabled={!user || submitting === "withdrawal"}
                className="w-full rounded-lg bg-pink-600 py-2.5 text-sm font-semibold text-white transition hover:bg-pink-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {!user
                  ? "Sign in to Request Payout"
                  : submitting === "withdrawal"
                    ? "Submitting Hold..."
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
                    Boolean(user) &&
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
                  Sign in to view your token top-up history.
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
                  Sign in to view your withdrawal ledger.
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
      </main>
    </div>
  );
}
