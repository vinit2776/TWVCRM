import { redirect } from "next/navigation";
import { Hourglass } from "lucide-react";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { ExpiryDryRunTable } from "@/components/approvals/expiry-dry-run-table";
import { APPROVAL_EXPIRY_DAYS, APPROVAL_EXPIRY_SETTING, EXPIRY_SOON_DAYS } from "@/lib/approval-expiry";
import { isApprovalExpiryEnabled } from "@/lib/approval-expiry-server";
import { loadExpiryDryRun } from "@/lib/approval-expiry-dry-run";

export const dynamic = "force-dynamic";

/** Admin dry run of the 14-day approval expiry: what would lapse today, and soon. Changes nothing. */
export default async function ApprovalExpiryPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("users").select("id, role").eq("auth_id", user.id).maybeSingle();
  if (profile?.role !== "admin") redirect("/dashboard");

  const admin = createAdminClient();
  const [enabled, run] = await Promise.all([isApprovalExpiryEnabled(admin), loadExpiryDryRun(admin, profile)]);
  const now = run.now;

  return (
    <div className="max-w-6xl space-y-6 p-6 md:p-8">
      <PageBreadcrumb resetTo={{ label: "Approval Expiry" }} />
      <div>
        <div className="mb-2 flex items-center gap-3">
          <Hourglass className="h-6 w-6 text-muted-foreground" aria-hidden />
          <h1 className="text-2xl font-semibold">Approval Expiry</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          A dry run: approvals with no decision {APPROVAL_EXPIRY_DAYS} days after they were sent would lapse, unless pinned.
          Comp bookings, voucher replacements and booking charge waivers keep their own short deadlines and are left out.
          Nothing on this page changes any request.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Expiry" value={enabled ? "On" : "Off"} hint={enabled ? "Lapsed items are closed each night" : `Switched on later (${APPROVAL_EXPIRY_SETTING})`} />
        <Stat label="Would lapse today" value={String(run.lapseToday.length)} tone={run.lapseToday.length ? "red" : undefined} />
        <Stat label={`Within ${EXPIRY_SOON_DAYS} days`} value={String(run.lapseSoon.length)} tone={run.lapseSoon.length ? "amber" : undefined} />
        <Stat label="On the clock · pinned" value={`${run.counted} · ${run.pinned}`} />
      </div>

      {run.failed_kinds.length > 0 && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Some kinds could not be read, so these counts may be short: {run.failed_kinds.join(", ")}.
        </p>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Would lapse today if expiry were on</h2>
        <ExpiryDryRunTable items={run.lapseToday} now={now} empty={`Nothing has waited more than ${APPROVAL_EXPIRY_DAYS} days without being pinned.`} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Lapses within {EXPIRY_SOON_DAYS} days</h2>
        <ExpiryDryRunTable items={run.lapseSoon} now={now} empty={`Nothing lapses in the next ${EXPIRY_SOON_DAYS} days.`} />
      </section>
    </div>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "red" | "amber" }) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`text-2xl font-bold ${tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : ""}`}>{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
