import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { sendPushToProcurementRoles } from "@/lib/push";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import { canRecordServiceReport } from "@/lib/procurement/amc-access";
import { serviceDateProblem } from "@/lib/procurement/service-report-period";
import { reportEditState } from "@/lib/procurement/service-report-edit";

const patchSchema = z.object({
  service_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Service date is required"),
  report_file_url: z.string().url("Attach the service report file"),
  notes: z.string().nullish(),
});

/**
 * PATCH /api/procurement/service-reports/[id]
 * Fix a saved report: file, visit date, notes. The cycle number never changes.
 * Allowed until the cycle's invoice is approved. While that invoice waits for approval
 * the approvers are told, because they may be looking at the old file.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canRecordServiceReport(dbUser.role)) {
    return NextResponse.json({ error: "Your role can't change service reports" }, { status: 403 });
  }

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const first = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
    return NextResponse.json({ error: first ?? "Invalid request" }, { status: 400 });
  }
  const body = parsed.data;

  const { data: report } = await supabase
    .from("po_service_reports")
    .select("id, po_id, cycle_number, service_date, report_file_url, notes")
    .eq("id", id)
    .single();
  if (!report) return NextResponse.json({ error: "Service report not found" }, { status: 404 });

  const lockedChain = await chainLockedResponse(supabase, { poId: report.po_id });
  if (lockedChain) return lockedChain;

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const dateProblem = serviceDateProblem(body.service_date, today);
  if (dateProblem) return NextResponse.json({ error: dateProblem }, { status: 422 });

  const { data: bills } = await supabase
    .from("vendor_bills")
    .select("id, bill_number, approval_status")
    .eq("service_report_id", id)
    .neq("approval_status", "withdrawn");
  const live = (bills ?? []).filter((b) => b.approval_status !== "rejected");
  const state = reportEditState(live[0]);
  if (state === "locked") {
    return NextResponse.json(
      { error: "The invoice for this cycle is approved. An admin must un-approve it before the report can be changed." },
      { status: 422 }
    );
  }

  const { error } = await supabase
    .from("po_service_reports")
    .update({ service_date: body.service_date, report_file_url: body.report_file_url, notes: body.notes?.trim() || null })
    .eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const fileChanged = report.report_file_url !== body.report_file_url;
  const changes = {
    service_report_fixed: { old: `Cycle ${report.cycle_number}`, new: `Cycle ${report.cycle_number}` },
    ...(report.service_date !== body.service_date && { service_date: { old: report.service_date, new: body.service_date } }),
    ...(fileChanged && { report_file_url: { old: report.report_file_url, new: body.report_file_url } }),
    ...((report.notes ?? "") !== (body.notes?.trim() ?? "") && { notes: { old: report.notes, new: body.notes?.trim() || null } }),
  };
  await logAudit(supabase, { entityType: "purchase_order", entityId: report.po_id, action: "update", performedBy: dbUser.id, changes });

  if (state === "invoice_pending") {
    const bill = live[0];
    await logAudit(supabase, { entityType: "vendor_bill", entityId: bill.id, action: "update", performedBy: dbUser.id, changes });
    if (fileChanged) {
      sendPushToProcurementRoles({
        title: "Service report changed",
        body: `${bill.bill_number}: the report for cycle ${report.cycle_number} was replaced. Check it before approving.`,
        url: `/procurement/bills/${bill.id}`,
        tag: `service-report-${id}`,
      }).catch((err) => console.error("[push] service report change notification failed:", err));
    }
  }

  return NextResponse.json({ success: true, invoice_pending: state === "invoice_pending" });
}
