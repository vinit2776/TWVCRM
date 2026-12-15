import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { customerLabel, requireRole } from "@/lib/exit-settlement-server";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";

const REQUEST_ROLES = ["admin", "manager", "sales_rep"] as const;
const MAX_PROOF_BYTES = 4 * 1024 * 1024;

const schema = z.object({
  from_lead_id: z.string().uuid(),
  to_lead_id: z.string().uuid(),
  amount: z.coerce.number().positive("Amount must be greater than zero"),
  reason: z.string().trim().min(3, "Give a reason"),
});

/**
 * POST /api/deposit-transfers — ask to move free deposit to another customer.
 * The amount is held back at once; a different admin approves it.
 * Multipart so the customer's letter can be attached (optional).
 */
export async function POST(request: NextRequest) {
  const auth = await requireRole(REQUEST_ROLES, "Only admins, managers and sales reps can ask to move a deposit.");
  if ("error" in auth) return auth.error;
  const { me } = auth;

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const fields = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string" && v !== ""));
  const parsed = schema.safeParse(fields);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  const { from_lead_id, to_lead_id, amount, reason } = parsed.data;

  const admin = createAdminClient();

  let proofPath: string | null = null;
  const proof = form.get("proof");
  if (proof instanceof File && proof.size > 0) {
    if (proof.size > MAX_PROOF_BYTES) return NextResponse.json({ error: "The file must be under 4 MB." }, { status: 400 });
    const ext = proof.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
    const path = `deposit-transfers/${from_lead_id}/${Date.now()}.${ext}`;
    const { error: uploadError } = await admin.storage
      .from("crm-documents")
      .upload(path, Buffer.from(await proof.arrayBuffer()), { contentType: proof.type || "application/octet-stream", upsert: false });
    if (uploadError) {
      console.error("[deposit-transfer] proof upload failed:", uploadError.message);
      return NextResponse.json({ error: "Could not upload the file. Try again, or send without it." }, { status: 500 });
    }
    proofPath = admin.storage.from("crm-documents").getPublicUrl(path).data.publicUrl;
  }

  const { data, error } = await admin.rpc("request_deposit_transfer", {
    p_from_lead_id: from_lead_id,
    p_to_lead_id: to_lead_id,
    p_amount: amount,
    p_reason: reason,
    p_proof_path: proofPath,
    p_requested_by: me.id,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const result = data?.[0] as { success: boolean; error: string | null; transfer_id: string | null } | undefined;
  if (!result?.success || !result.transfer_id) {
    return NextResponse.json({ error: result?.error || "Could not request the move" }, { status: 400 });
  }

  logAudit(admin, {
    entityType: "lead", entityId: from_lead_id, action: "deposit_transfer_requested", performedBy: me.id,
    changes: { amount: { old: null, new: amount }, to_lead_id: { old: null, new: to_lead_id }, reason: { old: null, new: reason } },
  });

  const { data: leads } = await admin.from("leads").select("id, first_name, last_name, company").in("id", [from_lead_id, to_lead_id]);
  const name = (id: string) => customerLabel(leads?.find((l) => l.id === id));
  const { data: admins } = await admin.from("users").select("id").eq("role", "admin").eq("is_active", true);
  await createNotificationsForUsers(
    (admins ?? []).map((u) => u.id as string).filter((uid) => uid !== me.id),
    {
      type: "exit_settlement",
      title: `Deposit move to approve: ${name(from_lead_id)} → ${name(to_lead_id)}`,
      body: `₹${amount.toLocaleString("en-IN")} · asked by ${me.full_name ?? "staff"}. A different admin has to approve.`,
      url: `/leads/${from_lead_id}`,
      entityType: "lead",
      entityId: from_lead_id,
    }
  );

  return NextResponse.json({ data: { id: result.transfer_id } }, { status: 201 });
}
