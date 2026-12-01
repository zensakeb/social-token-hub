import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { AdminDashboard } from "@/components/AdminDashboard";

async function AdminGate() {
  const user = await getCurrentUser();
  if (!user || user.isSuspended || user.role !== "ADMIN") {
    redirect("/");
  }

  return <AdminDashboard adminPhone={user.phone ?? user.email} />;
}

export default function AdminPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 px-4 py-10 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-6xl space-y-6">
            <div className="h-16 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="h-28 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
              <div className="h-28 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
              <div className="h-28 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
            </div>
            <div className="h-72 animate-pulse rounded-2xl border border-slate-200/80 bg-white" />
          </div>
        </div>
      }
    >
      <AdminGate />
    </Suspense>
  );
}
