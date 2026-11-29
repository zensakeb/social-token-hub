"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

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
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300 ring-1 ring-amber-500/30">
              Admin Operations
            </span>
            <h1 className="mt-1 text-lg font-semibold text-white">
              Settlement &amp; Fee Ledger ({adminPhone})
            </h1>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800"
          >
            Back to Hub
          </Link>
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

        <div className="grid gap-4 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <p className="text-xs text-slate-400">Total Platform Fee Revenue</p>
            <p className="mt-1 text-2xl font-bold text-emerald-300">
              {platformFeeTotalTokens.toLocaleString()} tokens
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Admin wallet: {adminAvailableTokens.toLocaleString()} tokens
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <p className="text-xs text-slate-400">Pending bKash Deposits</p>
            <p className="mt-1 text-2xl font-bold text-amber-300">
              {pendingDeposits.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Total logged: {deposits.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <p className="text-xs text-slate-400">Pending bKash Withdrawals</p>
            <p className="mt-1 text-2xl font-bold text-pink-300">
              {pendingWithdrawals.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Total logged: {withdrawals.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <p className="text-xs text-slate-400">Auditable Task Claims</p>
            <p className="mt-1 text-2xl font-bold text-sky-300">
              {approvedClaims.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Total claims: {claims.length}
            </p>
          </div>
        </div>

        {/* Deposit Requests */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="text-base font-semibold text-white">
            Buyer bKash Deposit Requests
          </h2>
          {loading ? (
            <p className="mt-4 text-sm text-slate-400">Loading deposits...</p>
          ) : deposits.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No deposit requests yet.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {deposits.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-white">
                        TrxID: {d.bkashTrxId}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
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
                    <p className="text-slate-300">
                      Buyer: {d.userPhone} · Sender bKash: {d.senderBkash}
                    </p>
                    <p className="text-emerald-300">
                      {d.bdtAmount} BDT → {d.tokensRequested.toLocaleString()}{" "}
                      tokens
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
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        onClick={() => handleDepositAction(d.id, "APPROVE")}
                        className="rounded-lg bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        onClick={() => handleDepositAction(d.id, "REJECT")}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Withdrawal Requests */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="text-base font-semibold text-white">
            Worker bKash Withdrawal Requests
          </h2>
          {loading ? (
            <p className="mt-4 text-sm text-slate-400">
              Loading withdrawals...
            </p>
          ) : withdrawals.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No withdrawal requests yet.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {withdrawals.map((w) => (
                <div
                  key={w.id}
                  className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">
                        Payout to {w.bkashPhone}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          w.status === "PENDING"
                            ? "bg-amber-500/15 text-amber-300"
                            : w.status === "COMPLETED"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {w.status}
                      </span>
                    </div>
                    <p className="text-slate-300">
                      User: {w.userPhone} · {w.tokensAmount.toLocaleString()}{" "}
                      tokens → {w.bdtAmount} BDT
                    </p>
                    {w.bkashTrxId && (
                      <p className="font-mono text-emerald-300">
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
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyId === w.id}
                        onClick={() =>
                          handleWithdrawalAction(w.id, "MARK_PAID")
                        }
                        className="rounded-lg bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                      >
                        Mark Paid
                      </button>
                      <button
                        type="button"
                        disabled={busyId === w.id}
                        onClick={() => handleWithdrawalAction(w.id, "REJECT")}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        Reject &amp; Refund
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Task Claims & Fraud Clawback */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="text-base font-semibold text-white">
            Task Claims &amp; Fraud Clawback
          </h2>
          {loading ? (
            <p className="mt-4 text-sm text-slate-400">
              Loading task claims...
            </p>
          ) : claims.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No task claims submitted yet.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {claims.map((c) => (
                <div
                  key={c.id}
                  className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-semibold text-indigo-300">
                        {c.campaignActionType}
                      </span>
                      <span className="font-semibold text-white">
                        {c.socialHandle}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          c.status === "APPROVED"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {c.status}
                      </span>
                      {c.workerSuspended && (
                        <span className="rounded-full bg-rose-600/25 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                          Worker Suspended
                        </span>
                      )}
                    </div>
                    <p className="text-slate-300">
                      Worker: {c.workerPhone} (bal:{" "}
                      {c.workerAvailableTokens.toLocaleString()} tokens) ·
                      Reward: {c.rewardTokens} tokens
                    </p>
                    <p className="truncate text-slate-400">
                      Proof:{" "}
                      <a
                        href={c.proofUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sky-300 hover:underline"
                      >
                        {c.proofUrl}
                      </a>
                    </p>
                    {c.clawbackReason && (
                      <p className="text-rose-300/90">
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
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-rose-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => handleClawback(c.id)}
                        className="rounded-lg border border-rose-500/50 bg-rose-600 px-3 py-1.5 font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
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
        </section>
      </main>
    </div>
  );
}
