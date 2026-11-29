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
  });
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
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

  // Withdrawal form state
  const [bkashPhone, setBkashPhone] = useState("");
  const [withdrawTokens, setWithdrawTokens] = useState(100);

  const [submitting, setSubmitting] = useState<string | null>(null);

  const fetchDashboardState = useCallback(async () => {
    const [meRes, campRes] = await Promise.all([
      fetch("/api/auth/me", { cache: "no-store" }),
      fetch("/api/campaigns", { cache: "no-store" }),
    ]);

    let nextUser: UserInfo | null = null;
    let nextConfig: HubConfig | null = null;
    let nextWithdrawals: WithdrawalItem[] = [];
    let nextCampaigns: CampaignItem[] = [];

    if (meRes.ok) {
      const meData = await meRes.json();
      nextUser = meData.user ?? null;
      nextConfig = meData.config ?? null;

      if (nextUser) {
        const wdRes = await fetch("/api/withdrawals", { cache: "no-store" });
        if (wdRes.ok) {
          const wdData = await wdRes.json();
          nextWithdrawals = wdData.withdrawals ?? [];
        }
      }
    }

    if (campRes.ok) {
      const campData = await campRes.json();
      nextCampaigns = campData.campaigns ?? [];
    }

    return { nextUser, nextConfig, nextWithdrawals, nextCampaigns };
  }, []);

  const loadData = useCallback(async () => {
    try {
      const { nextUser, nextConfig, nextWithdrawals, nextCampaigns } =
        await fetchDashboardState();
      setUser(nextUser);
      if (nextConfig) {
        setConfig(nextConfig);
      }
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
      .then(({ nextUser, nextConfig, nextWithdrawals, nextCampaigns }) => {
        if (!active) return;
        setUser(nextUser);
        if (nextConfig) {
          setConfig(nextConfig);
        }
        setWithdrawals(nextWithdrawals);
        setCampaigns(nextCampaigns);
      })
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

  const basePool = Math.max(0, rewardTokens) * Math.max(0, totalTasks);
  const estimatedFee = Math.ceil(
    (basePool * config.platformFeePercent) / 100
  );
  const estimatedLock = basePool + estimatedFee;
  const estimatedBdt = (
    Math.max(0, withdrawTokens) * config.tokenToBdtRate
  ).toFixed(2);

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
      setWithdrawals([]);
      setBanner({ type: "success", text: "Signed out." });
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

          <div className="flex items-center gap-3">
            <Link
              href="/terms"
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white"
            >
              Terms &amp; Risk ({riskDisclosure.version})
            </Link>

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

        <div className="grid gap-6 lg:grid-cols-3">
          {/* Left column: Auth or Wallet Summary */}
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
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                    {user.role}
                  </span>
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

          {/* Middle column: Campaign Creation */}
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
                  <span className="text-slate-400">Platform Fee:</span>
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

          {/* Right column: bKash Withdrawal */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                bKash Withdrawal
              </h2>
              <span className="rounded-full bg-pink-500/15 px-2.5 py-0.5 text-xs font-medium text-pink-300">
                Min 100 tokens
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
                  min={100}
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

        {/* Bottom grid: Active Campaigns & Withdrawal Requests */}
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h2 className="text-base font-semibold text-white">
              Active Campaigns ({campaigns.length})
            </h2>
            {campaigns.length === 0 ? (
              <p className="mt-4 text-sm text-slate-400">
                No campaigns launched yet.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {campaigns.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-semibold text-indigo-300">
                          {c.actionType}
                        </span>
                        <span className="text-slate-400">
                          {c.completedTasks}/{c.totalTasks} tasks
                        </span>
                        {c.isOwner && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            Yours
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 truncate text-slate-200">
                        {c.targetUrl}
                      </p>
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
                      <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 font-medium text-amber-300">
                        {w.status}
                      </span>
                      {w.bkashTrxId && (
                        <p className="mt-1 text-[11px] text-slate-500">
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
      </main>
    </div>
  );
}
