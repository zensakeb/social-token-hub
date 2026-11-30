"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { IdleLogoutGuard } from "@/components/IdleLogoutGuard";

type AdminTab = "deposits" | "withdrawals" | "claims";

interface AdminDepositItem {
  id: string;
  userId: string;
  userPhone: string;
  senderBkash: string;
  bkashTrxId: string;
  bdtAmount: number;
  tokensRequested: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  adminNote: string | null;
  createdAt: string;
  processedAt: string | null;
}

interface AdminWithdrawalItem {
  id: string;
  userId: string;
  userPhone: string;
  bkashPhone: string;
  tokensAmount: number;
  tokensRequested?: number;
  feeTokens?: number;
  netTokens?: number;
  bdtAmount: string;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" | "REJECTED";
  bkashTrxId: string | null;
  createdAt: string;
}

interface AdminClaimItem {
  id: string;
  campaignId: string;
  workerId: string;
  socialHandle: string;
  proofUrl: string;
  status: "APPROVED" | "CLAWED_BACK";
  clawbackReason: string | null;
  clawedBackAt: string | null;
  createdAt: string;
  workerPhone: string;
  workerAvailableTokens: number;
  workerSuspended: boolean;
  campaignActionType: string;
  campaignTargetUrl: string;
  rewardTokens: number;
}

interface AdminDashboardProps {
  adminPhone: string;
}

export function AdminDashboard({ adminPhone }: AdminDashboardProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<AdminTab>("deposits");
  const [deposits, setDeposits] = useState<AdminDepositItem[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalItem[]>([]);
  const [claims, setClaims] = useState<AdminClaimItem[]>([]);
  const [platformFeeTotalTokens, setPlatformFeeTotalTokens] = useState(0);
  const [adminAvailableTokens, setAdminAvailableTokens] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [trxInputs, setTrxInputs] = useState<Record<string, string>>({});
  const [noteInputs, setNoteInputs] = useState<Record<string, string>>({});
  const [clawbackReasons, setClawbackReasons] = useState<
    Record<string, string>
  >({});
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const fetchAdminData = useCallback(async () => {
    const [depRes, wdRes, claimRes] = await Promise.all([
      fetch("/api/admin/deposits", { cache: "no-store" }),
      fetch("/api/admin/withdrawals", { cache: "no-store" }),
      fetch("/api/admin/clawback", { cache: "no-store" }),
    ]);

    if (!depRes.ok || !wdRes.ok || !claimRes.ok) {
      throw new Error("Failed to fetch admin ledger queues");
    }

    const depData = await depRes.json();
    const wdData = await wdRes.json();
    const claimData = await claimRes.json();

    return {
      deposits: (depData.deposits ?? []) as AdminDepositItem[],
      platformFeeTotalTokens: Number(depData.platformFeeTotalTokens ?? 0),
      adminAvailableTokens: Number(depData.adminAvailableTokens ?? 0),
      withdrawals: (wdData.withdrawals ?? []) as AdminWithdrawalItem[],
      claims: (claimData.claims ?? []) as AdminClaimItem[],
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchAdminData();
      setDeposits(data.deposits);
      setPlatformFeeTotalTokens(data.platformFeeTotalTokens);
      setAdminAvailableTokens(data.adminAvailableTokens);
      setWithdrawals(data.withdrawals);
      setClaims(data.claims);
    } catch {
      setBanner({ type: "error", text: "Failed to load admin queues." });
    } finally {
      setLoading(false);
    }
  }, [fetchAdminData]);

  useEffect(() => {
    let active = true;
    fetchAdminData()
      .then((data) => {
        if (!active) return;
        setDeposits(data.deposits);
        setPlatformFeeTotalTokens(data.platformFeeTotalTokens);
        setAdminAvailableTokens(data.adminAvailableTokens);
        setWithdrawals(data.withdrawals);
        setClaims(data.claims);
      })
      .catch(() => {
        if (!active) return;
        setBanner({ type: "error", text: "Failed to load admin queues." });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchAdminData]);

  async function handleDepositAction(
    depositId: string,
    action: "APPROVE" | "REJECT"
  ) {
    setBanner(null);
    setBusyId(depositId);
    try {
      const res = await fetch("/api/admin/deposits", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          depositId,
          action,
          adminNote: noteInputs[depositId] || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({
          type: "error",
          text: data.details?.[0]?.message || data.error || "Action failed",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `Deposit ${depositId.slice(0, 8)} marked ${data.deposit.status}.`,
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleWithdrawalAction(
    withdrawalId: string,
    action: "MARK_PAID" | "REJECT"
  ) {
    setBanner(null);
    setBusyId(withdrawalId);
    try {
      const res = await fetch("/api/admin/withdrawals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          withdrawalId,
          action,
          bkashTrxId:
            action === "MARK_PAID" ? trxInputs[withdrawalId] || "" : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({
          type: "error",
          text: data.details?.[0]?.message || data.error || "Action failed",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `Withdrawal ${withdrawalId.slice(0, 8)} updated to ${data.withdrawal.status}.`,
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleClawback(claimId: string) {
    setBanner(null);
    setBusyId(claimId);
    try {
      const reason =
        clawbackReasons[claimId]?.trim() || "Fraudulent or invalid task proof";
      const res = await fetch("/api/admin/clawback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimId, reason }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({
          type: "error",
          text: data.details?.[0]?.message || data.error || "Clawback failed",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `Claim ${claimId.slice(0, 8)} clawed back and worker suspended (balance: ${data.workerAvailableTokens} tokens).`,
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  const pendingDeposits = deposits.filter((d) => d.status === "PENDING");
  const pendingWithdrawals = withdrawals.filter((w) => w.status === "PENDING");
  const approvedClaims = claims.filter((c) => c.status === "APPROVED");

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <IdleLogoutGuard
        onIdleLogout={() => {
          router.push("/?reason=idle_logout");
        }}
      />
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-xs font-bold text-white shadow-xs">
              ST
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-slate-900">
                  Admin Operations
                </h1>
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-600/20">
                  Admin
                </span>
              </div>
              <p className="text-xs text-slate-500">{adminPhone}</p>
            </div>
          </div>

          <Link
            href="/"
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          >
            Back to Hub
          </Link>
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

        {/* Top KPI Summary Strip */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Platform Fee Revenue
            </p>
            <p className="mt-2 text-3xl font-bold tracking-tight text-emerald-600">
              {platformFeeTotalTokens.toLocaleString()}{" "}
              <span className="text-sm font-semibold text-slate-500">
                tokens
              </span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Admin wallet: {adminAvailableTokens.toLocaleString()} tokens
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Pending Deposits
            </p>
            <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
              {pendingDeposits.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Total deposit requests: {deposits.length}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Pending Withdrawals
            </p>
            <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
              {pendingWithdrawals.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Total withdrawal requests: {withdrawals.length}
            </p>
          </div>
        </div>

        {/* Segmented Admin Queue Tabs */}
        <div className="inline-flex w-full flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-white p-1.5 shadow-xs sm:w-auto">
          <button
            type="button"
            onClick={() => setActiveTab("deposits")}
            className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
              activeTab === "deposits"
                ? "bg-indigo-600 text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            Pending Deposits ({pendingDeposits.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("withdrawals")}
            className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
              activeTab === "withdrawals"
                ? "bg-indigo-600 text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            Pending Withdrawals ({pendingWithdrawals.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("claims")}
            className={`flex-1 rounded-lg px-4 py-2 text-xs font-semibold transition sm:flex-none ${
              activeTab === "claims"
                ? "bg-indigo-600 text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            Task Claims &amp; Clawbacks ({approvedClaims.length})
          </button>
        </div>

        {/* Queue Panel */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
          {loading ? (
            <div className="space-y-3">
              <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
              <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
              <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
            </div>
          ) : activeTab === "deposits" ? (
            <div>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  Buyer bKash Deposit Queue
                </h2>
                <span className="text-xs text-slate-500">
                  Showing {deposits.length} recent records
                </span>
              </div>

              {deposits.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                  No deposit requests submitted yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {deposits.map((d) => (
                    <div
                      key={d.id}
                      className="flex flex-col gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-slate-900">
                            {d.bkashTrxId}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              d.status === "PENDING"
                                ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/20"
                                : d.status === "APPROVED"
                                  ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                  : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                            }`}
                          >
                            {d.status}
                          </span>
                        </div>
                        <p className="text-slate-600">
                          Buyer: <span className="font-medium text-slate-900">{d.userPhone}</span> · Sender:{" "}
                          <span className="font-mono text-slate-800">{d.senderBkash}</span>
                        </p>
                        <p className="font-semibold text-emerald-700">
                          {d.bdtAmount} BDT → {d.tokensRequested.toLocaleString()} tokens
                        </p>
                        {d.adminNote && (
                          <p className="text-slate-500">Note: {d.adminNote}</p>
                        )}
                      </div>

                      {d.status === "PENDING" && (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            placeholder="Optional note"
                            value={noteInputs[d.id] ?? ""}
                            onChange={(e) =>
                              setNoteInputs((prev) => ({
                                ...prev,
                                [d.id]: e.target.value,
                              }))
                            }
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                          <button
                            type="button"
                            disabled={busyId === d.id}
                            onClick={() => handleDepositAction(d.id, "APPROVE")}
                            className="rounded-lg bg-emerald-600 px-3.5 py-2 font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {busyId === d.id ? "Saving..." : "Approve"}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === d.id}
                            onClick={() => handleDepositAction(d.id, "REJECT")}
                            className="rounded-lg border border-rose-200 bg-white px-3.5 py-2 font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : activeTab === "withdrawals" ? (
            <div>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    Worker bKash Withdrawal Queue
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Minimum: 2,000 Tokens · Flat Fee: -50 Tokens · Send exact Net BDT via bKash
                  </p>
                </div>
                <span className="text-xs text-slate-500">
                  Showing {withdrawals.length} recent records
                </span>
              </div>

              {withdrawals.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                  No withdrawal requests submitted yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {withdrawals.map((w) => {
                    const grossTokens =
                      w.tokensRequested && w.tokensRequested > 0
                        ? w.tokensRequested
                        : w.tokensAmount;
                    const feeTokens =
                      w.tokensRequested && w.tokensRequested > 0
                        ? (w.feeTokens ?? 50)
                        : 0;
                    const netTokens =
                      w.tokensRequested && w.tokensRequested > 0
                        ? (w.netTokens ?? Math.max(0, grossTokens - feeTokens))
                        : w.tokensAmount;

                    return (
                      <div
                        key={w.id}
                        className="flex flex-col gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-slate-900">
                              {w.bkashPhone}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                w.status === "PENDING"
                                  ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/20"
                                  : w.status === "COMPLETED"
                                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                    : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                              }`}
                            >
                              {w.status === "COMPLETED" ? "PAID" : w.status}
                            </span>
                          </div>
                          <p className="text-slate-600">
                            User:{" "}
                            <span className="font-medium text-slate-900">
                              {w.userPhone}
                            </span>
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="rounded-md bg-white px-2 py-0.5 font-medium text-slate-700 ring-1 ring-slate-200">
                              Gross Debited: {grossTokens.toLocaleString()} Tokens
                            </span>
                            <span className="rounded-md bg-rose-50 px-2 py-0.5 font-medium text-rose-700 ring-1 ring-rose-200">
                              Flat Fee: {feeTokens > 0 ? `-${feeTokens}` : "0"} Tokens
                            </span>
                            <span className="rounded-md bg-white px-2 py-0.5 font-medium text-slate-800 ring-1 ring-slate-200">
                              Net Payout Tokens: {netTokens.toLocaleString()} Tokens
                            </span>
                            <span className="rounded-md bg-indigo-50 px-2.5 py-0.5 font-bold text-indigo-700 ring-1 ring-indigo-200">
                              Net BDT to Send via bKash: ৳{w.bdtAmount} BDT
                            </span>
                          </div>
                          {w.bkashTrxId && (
                            <p className="font-mono text-emerald-700">
                              Paid TrxID: {w.bkashTrxId}
                            </p>
                          )}
                        </div>

                        {w.status === "PENDING" && (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              placeholder="bKash TrxID (6-20 chars)"
                              value={trxInputs[w.id] ?? ""}
                              onChange={(e) =>
                                setTrxInputs((prev) => ({
                                  ...prev,
                                  [w.id]: e.target.value,
                                }))
                              }
                              className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                            />
                            <button
                              type="button"
                              disabled={busyId === w.id}
                              onClick={() =>
                                handleWithdrawalAction(w.id, "MARK_PAID")
                              }
                              className="rounded-lg bg-emerald-600 px-3.5 py-2 font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {busyId === w.id ? "Saving..." : "Mark Paid"}
                            </button>
                            <button
                              type="button"
                              disabled={busyId === w.id}
                              onClick={() =>
                                handleWithdrawalAction(w.id, "REJECT")
                              }
                              className="rounded-lg border border-rose-200 bg-white px-3.5 py-2 font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                            >
                              Reject &amp; Refund
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  Task Claims &amp; Fraud Clawback
                </h2>
                <span className="text-xs text-slate-500">
                  Showing {claims.length} recent claims
                </span>
              </div>

              {claims.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                  No task claims submitted yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {claims.map((c) => (
                    <div
                      key={c.id}
                      className="flex flex-col gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                            {c.campaignActionType}
                          </span>
                          <span className="text-sm font-bold text-slate-900">
                            {c.socialHandle}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              c.status === "APPROVED"
                                ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20"
                                : "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/20"
                            }`}
                          >
                            {c.status}
                          </span>
                          {c.workerSuspended && (
                            <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-semibold text-rose-800">
                              Worker Suspended
                            </span>
                          )}
                        </div>
                        <p className="text-slate-600">
                          Worker: <span className="font-medium text-slate-900">{c.workerPhone}</span> (balance:{" "}
                          {c.workerAvailableTokens.toLocaleString()} tokens) · Reward:{" "}
                          <span className="font-semibold text-emerald-700">
                            {c.rewardTokens} tokens
                          </span>
                        </p>
                        <p className="truncate text-slate-500">
                          Proof:{" "}
                          <a
                            href={c.proofUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-indigo-600 hover:underline"
                          >
                            {c.proofUrl}
                          </a>
                        </p>
                        {c.clawbackReason && (
                          <p className="text-rose-700">
                            Clawback Reason: {c.clawbackReason}
                          </p>
                        )}
                      </div>

                      {c.status === "APPROVED" && (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            placeholder="Clawback reason"
                            value={clawbackReasons[c.id] ?? ""}
                            onChange={(e) =>
                              setClawbackReasons((prev) => ({
                                ...prev,
                                [c.id]: e.target.value,
                              }))
                            }
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                          />
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={() => handleClawback(c.id)}
                            className="rounded-lg bg-rose-600 px-3.5 py-2 font-semibold text-white shadow-xs transition hover:bg-rose-700 disabled:opacity-50"
                          >
                            {busyId === c.id
                              ? "Processing..."
                              : "Clawback & Suspend"}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
