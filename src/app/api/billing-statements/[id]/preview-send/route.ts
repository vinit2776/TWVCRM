import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { dispatchProforma } from "@/lib/send-proforma";

export const maxDuration = 30;

/**
 * GET /api/billing-statements/[id]/preview-send
 *
 * Read-only preview of the email that Finalize & Send (or Send Proforma)
 * will dispatch. Built by dispatchProforma() itself in preview mode, so it is
 * the real email, not a copy that can drift: no Razorpay link, no PDF build,
 * no email, no log, no update. Where the send would make a payment link, the
 * email shows a placeholder link and the reply says Razorpay will message the
 * customer.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !["admin", "manager", "accounts", "sales_rep"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Admin / Manager / Accounts / Sales Rep access required" }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data: statement } = await admin
    .from("billing_statements").select("id, voided_at").eq("id", id).single();
  if (!statement) return NextResponse.json({ error: "Statement not found" }, { status: 404 });
  if (statement.voided_at) return NextResponse.json({ error: "Statement is voided" }, { status: 400 });

  const result = await dispatchProforma(admin, id, dbUser.id, [], [], { preview: true });
  if (!result.success) return NextResponse.json({ error: result.error || "Preview failed" }, { status: 500 });
  const email = result.preview?.email;

  return NextResponse.json({
    data: {
      subject: email?.subject ?? "",
      to: email ? email.to.split(", ") : [],
      bcc: "billing@theworkvilla.com",
      html: email?.html ?? "",
      no_contact: !email,
      razorpay_note: result.preview?.razorpay ?? null,
    },
  });
}
