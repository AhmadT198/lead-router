import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ADMIN_COOKIE, adminAllowedCookie } from "@lr/service/admin-auth";
import { AdminPanel, AdminLogin } from "./Admin";

export const metadata: Metadata = { title: "Admin", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function Admin() {
  const allowed = adminAllowedCookie((await cookies()).get(ADMIN_COOKIE)?.value);
  return (
    <div className="max-w-[1000px]">
      <h1 className="text-[1.875rem] font-semibold leading-tight tracking-[-0.02em]">Admin: dead letters and counters</h1>
      <p className="mt-3 text-base leading-relaxed text-muted">
        Jobs that failed every retry land here. Replay sends one back through the queue under the same id, which is safe because every
        step skips what it already finished.
      </p>
      <div className="mt-8">{allowed ? <AdminPanel /> : <AdminLogin />}</div>
    </div>
  );
}
