import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { AdminDashboard } from "@/components/AdminDashboard";

async function AdminGate() {
  const user = await getCurrentUser();
  if (!user || user.role !== "ADMIN") {
    redirect("/");
  }

  return <AdminDashboard adminPhone={user.phone ?? user.email} />;
}

export default function AdminPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 p-8 text-sm text-slate-400">
          Verifying admin access...
        </div>
      }
    >
      <AdminGate />
    </Suspense>
  );
}
