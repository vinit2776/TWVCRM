import { redirect } from "next/navigation";
import { Scale } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { isInboxRole } from "@/lib/tally-handoff";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { TallyReconciliationClient } from "@/components/accounting/tally-reconciliation-client";

export const dynamic = "force-dynamic";

export default async function TallyReconciliationPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("users").select("role").eq("auth_id", user.id).maybeSingle();
  if (!isInboxRole(profile?.role)) redirect("/dashboard");

  return (
    <div className="p-6 md:p-8 max-w-6xl">
      <PageBreadcrumb resetTo={{ label: "Tally Reconciliation" }} />
      <div className="flex items-center gap-3 mb-2">
        <Scale className="h-6 w-6 text-muted-foreground" aria-hidden />
        <h1 className="text-2xl font-semibold">Tally Reconciliation</h1>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Checks that what the CRM shows (invoices and payments) is also in Tally. Read-only: nothing here changes
        the CRM or Tally. Tally data is mirrored by the bridge every ~30 minutes during business hours.
      </p>
      <TallyReconciliationClient />
    </div>
  );
}
