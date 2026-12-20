import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ADMIN_COOKIE, adminAllowedCookie } from "@lr/service/admin-auth";
import { AdminPanel, AdminLogin } from "./Admin";
import { PageHead } from "../_site/PageHead";

export const metadata: Metadata = { title: "Admin", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function Admin() {
  const allowed = adminAllowedCookie((await cookies()).get(ADMIN_COOKIE)?.value);
  return (
    <>
      <PageHead title="Admin: dead letters and counters">
        <p>
          Jobs that failed every retry land here. Replay sends one back through the queue under the same id, which is safe because every
          step skips what it already finished.
        </p>
      </PageHead>
      <div className="wrap pb-16 pt-10">{allowed ? <AdminPanel /> : <AdminLogin />}</div>
    </>
  );
}
