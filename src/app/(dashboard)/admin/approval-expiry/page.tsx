import { redirect } from "next/navigation";
import { Hourglass } from "lucide-react";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { ExpiryDryRunTable } from "@/components/approvals/expiry-dry-run-table";
import { APPROVAL_EXPIRY_DAYS, EXPIRY_SOON_DAYS } from "@/lib/approval-expiry";
import { isApprovalExpiryEnabled } from "@/lib/approval-expiry-server";
import { loadExpiryDryRun } from "@/lib/approval-expiry-dry-run";
import { runApprovalExpiry } from "@/lib/approval-expiry-run";
import { itemIdOf } from "@/lib/approval-expiry";
import { ExpiryControls } from "@/components/approvals/expiry-controls";

export const dynamic = "force-dynamic";

/** Admin page for the 14-day approval expiry: what lapses today and soon, plus the switch and "Run now". */
export default async function ApprovalExpiryPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("users").select("id, role").eq("auth_id", user.id).maybeSingle();
  if (profile?.role !== "admin") redirect("/dashboard");

  const admin = createAdminClient();
  // The preview is the run itself in dry-run mode: it reads each item, so the count, the total and the
  // "left for a person" list match what Run now and the nightly run will really do.
  const [enabled, run, dry] = await Promise.all([
    isApprovalExpiryEnabled(admin, { fresh: true }),
    loadExpiryDryRun(admin, profile),
    runApprovalExpiry(admin, { dryRun: true }),
  ]);
  const now = run.now;
  const preview = {
    count: dry.expired.length,
    total: dry.expired.reduce((sum, e) => sum + (e.amount ?? 0), 0),
    skipped: dry.skipped.length,
    overCap: dry.left_for_next_run,
  };
  const skipWhy = new Map(dry.skipped.map((e) => [`${e.kind}:${e.id}`, e.why]));
  const willClose = run.lapseToday.filter((i) => !skipWhy.has(`${i.kind}:${itemIdOf(i)}`));
  const leftForPerson = run.lapseToday.filter((i) => skipWhy.has(`${i.kind}:${itemIdOf(i)}`));

  return (
    <div className="max-w-6xl space-y-6 p-6 md:p-8">
      <PageBreadcrumb resetTo={{ label: "Approval Expiry" }} />
      <div>
        <div className="mb-2 flex items-center gap-3">
          <Hourglass className="h-6 w-6 text-muted-foreground" aria-hidden />
          <h1 className="text-2xl font-semibold">Approval Expiry</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Approvals with no decision {APPROVAL_EXPIRY_DAYS} days after they were sent lapse, unless pinned: each is closed as a
          reject, and its requester sees it as expired under My requests (no notification is sent). Comp bookings, voucher replacements and booking charge waivers keep their own short
          deadlines and are left out. Special clauses, zero-deposit waivers and deposit refunds are left for a person.
        </p>
      </div>

      <ExpiryControls enabled={enabled} preview={preview} />

      <div className="grid gap-3 sm:grid-cols-3">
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
        <h2 className="text-lg font-semibold">{enabled ? "Lapses on the next run" : "Would lapse today if expiry were on"}</h2>
        <ExpiryDryRunTable items={willClose} now={now} empty={`Nothing has waited more than ${APPROVAL_EXPIRY_DAYS} days without being pinned.`} />
      </section>

      {leftForPerson.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Lapsed, but left for a person</h2>
          <p className="text-sm text-muted-foreground">The run will not close these. Decide them on the Approvals page.</p>
          <ul className="space-y-1 rounded-xl border bg-card px-4 py-3 text-sm">
            {leftForPerson.map((i) => (
              <li key={i.id}>
                <span className="font-medium">{i.title}</span>
                <span className="text-muted-foreground"> · {skipWhy.get(`${i.kind}:${itemIdOf(i)}`)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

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
