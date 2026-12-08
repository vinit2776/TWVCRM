import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { deductionFileSchema } from "@/lib/procurement/bill-deductions";
import { canActOnBillDeductions } from "@/lib/procurement/bill-deductions-server";

/**
 * POST /api/procurement/bills/[id]/deductions/[deductionId]/files
 *
 * Adds proof to a deduction, in any approval state (the vendor's credit note often arrives after
 * the claim was accepted). Adding never edits or removes what was approved against. When a
 * credit note file is attached, its number/date can be recorded with it.
 */
const bodySchema = z.object({
  files: z.array(deductionFileSchema).min(1).max(10),
  credit_note_number: z.string().trim().max(60).nullish(),
  credit_note_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; deductionId: string }> },
) {
  const { id, deductionId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { data: bill } = await supabase.from("vendor_bills").select("id, created_by, approval_status").eq("id", id).single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (!canActOnBillDeductions(dbUser.role, dbUser.id, bill.created_by)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  if (bill.approval_status === "withdrawn") {
    return NextResponse.json({ error: "This bill was withdrawn — files can't be added." }, { status: 403 });
  }

  const { data: ded } = await supabase
    .from("vendor_bill_deductions")
    .select("id, status, credit_note_number")
    .eq("id", deductionId)
    .eq("bill_id", id)
    .single();
  if (!ded) return NextResponse.json({ error: "Deduction not found" }, { status: 404 });
  if (ded.status === "rejected" || ded.status === "withdrawn") {
    return NextResponse.json({ error: "Files can't be added to a rejected or withdrawn deduction." }, { status: 409 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Attach at least one file" }, { status: 400 });

  const admin = createAdminClient();
  const { error } = await admin.from("vendor_bill_deduction_files").insert(
    parsed.data.files.map((f) => ({
      deduction_id: deductionId,
      file_url: f.file_url,
      file_name: f.file_name,
      file_role: f.file_role,
      uploaded_by: dbUser.id,
    })),
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const attachedCreditNote = parsed.data.files.some((f) => f.file_role === "credit_note");
  if (parsed.data.credit_note_number || parsed.data.credit_note_date) {
    await admin
      .from("vendor_bill_deductions")
      .update({
        ...(parsed.data.credit_note_number ? { credit_note_number: parsed.data.credit_note_number } : {}),
        ...(parsed.data.credit_note_date ? { credit_note_date: parsed.data.credit_note_date } : {}),
      })
      .eq("id", deductionId);
  }

  logAudit(admin, {
    entityType: "vendor_bill",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      [attachedCreditNote ? "deduction_credit_note_attached" : "deduction_proof_added"]: {
        old: null,
        new: parsed.data.files.map((f) => f.file_name).join(", "),
      },
    },
  });

  return NextResponse.json({ data: { added: parsed.data.files.length } }, { status: 201 });
}
