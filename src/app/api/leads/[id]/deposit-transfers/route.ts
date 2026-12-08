import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { DEPOSIT_TRANSFER_REQUEST_ROLES, canApproveTransfer, canRejectTransfer } from "@/lib/deposit-transfer";
import { formatCurrency } from "@/lib/utils";

const MAX_PROOF_BYTES = 4 * 1024 * 1024;

const requestSchema = z.object({
  to_lead_id: z.string().uuid("Choose the receiving customer"),
  amount: z.coerce.number().positive("Enter an amount greater than zero"),
  reason: z.string().trim().min(3, "Enter a reason").max(1000),
});

async function currentUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { supabase, me: null };
  const { data: me } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  return { supabase, me };
}

type LeadName = { first_name: string | null; last_name: string | null; company: string | null } | null;
const nameOf = (l: LeadName) => l?.company || `${l?.first_name ?? ""} ${l?.last_name ?? ""}`.trim() || "Customer";

/** GET /api/leads/[id]/deposit-transfers — transfers into and out of this customer. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: leadId } = await params;
  if (!z.string().uuid().safeParse(leadId).success) {
    return NextResponse.json({ error: "Invalid customer" }, { status: 400 });
  }
  const { me } = await currentUser();
  if (!me) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await createAdminClient()
    .from("deposit_transfers")
    .select(`id, from_lead_id, to_lead_id, amount, reason, proof_path, status, requested_by, requested_at, rejection_reason,
      from_lead:leads!deposit_transfers_from_lead_id_fkey(first_name, last_name, company),
      to_lead:leads!deposit_transfers_to_lead_id_fkey(first_name, last_name, company),
      requester:users!deposit_transfers_requested_by_fkey(full_name),
      approver:users!deposit_transfers_approved_by_fkey(full_name)`)
    .or(`from_lead_id.eq.${leadId},to_lead_id.eq.${leadId}`)
    .order("requested_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const rows = (data ?? []).map((t) => {
    const outgoing = t.from_lead_id === leadId;
    const pending = t.status === "pending_approval";
    return {
      id: t.id,
      direction: outgoing ? ("out" as const) : ("in" as const),
      other_lead_id: outgoing ? t.to_lead_id : t.from_lead_id,
      other_name: nameOf((outgoing ? t.to_lead : t.from_lead) as unknown as LeadName),
      amount: Number(t.amount),
      reason: t.reason,
      proof_path: t.proof_path,
      status: t.status,
      requested_at: t.requested_at,
      requested_by_name: (t.requester as unknown as { full_name: string | null } | null)?.full_name ?? null,
      approved_by_name: (t.approver as unknown as { full_name: string | null } | null)?.full_name ?? null,
      rejection_reason: t.rejection_reason,
      can_approve: pending && canApproveTransfer(me.role, me.id, t.requested_by),
      can_reject: pending && canRejectTransfer(me.role, me.id, t.requested_by),
    };
  });
  return NextResponse.json({ data: rows });
}

/** POST /api/leads/[id]/deposit-transfers — ask to move this customer's deposit to another. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: fromLeadId } = await params;
  if (!z.string().uuid().safeParse(fromLeadId).success) {
    return NextResponse.json({ error: "Invalid customer" }, { status: 400 });
  }
  const { supabase, me } = await currentUser();
  if (!me) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(DEPOSIT_TRANSFER_REQUEST_ROLES as readonly string[]).includes(me.role)) {
    return NextResponse.json({ error: "Only an admin, manager or accounts can request a deposit transfer" }, { status: 403 });
  }

  const form = await request.formData();
  const parsed = requestSchema.safeParse({
    to_lead_id: form.get("to_lead_id"),
    amount: form.get("amount"),
    reason: form.get("reason"),
  });
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  let proofUrl: string | null = null;
  const proof = form.get("proof");
  if (proof instanceof File && proof.size > 0) {
    if (proof.size > MAX_PROOF_BYTES) {
      return NextResponse.json({ error: "The file must be under 4 MB" }, { status: 400 });
    }
    const ext = proof.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
    const path = `leads/${fromLeadId}/deposit-transfer-${Date.now()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from("crm-documents")
      .upload(path, Buffer.from(await proof.arrayBuffer()), { contentType: proof.type || "application/octet-stream", upsert: false });
    if (uploadError) {
      console.error("[deposit-transfer] upload failed:", uploadError.message);
      return NextResponse.json({ error: "Could not upload the file. Try again, or send without it." }, { status: 500 });
    }
    proofUrl = supabase.storage.from("crm-documents").getPublicUrl(path).data.publicUrl;
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("request_deposit_transfer", {
    p_from_lead_id: fromLeadId,
    p_to_lead_id: parsed.data.to_lead_id,
    p_amount: parsed.data.amount,
    p_reason: parsed.data.reason,
    p_proof_path: proofUrl,
    p_requested_by: me.id,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const result = data?.[0] as { success: boolean; error: string | null; transfer_id: string } | undefined;
  if (!result?.success) {
    return NextResponse.json({ error: result?.error || "Could not request the transfer" }, { status: 400 });
  }

  logAudit(supabase, {
    entityType: "lead",
    entityId: fromLeadId,
    action: "update",
    performedBy: me.id,
    changes: {
      deposit_transfer_requested: {
        old: null,
        new: { transfer_id: result.transfer_id, to_lead_id: parsed.data.to_lead_id, amount: parsed.data.amount },
      },
    },
  });

  const { data: admins } = await admin.from("users").select("id").eq("role", "admin").eq("is_active", true).neq("id", me.id);
  await createNotificationsForUsers((admins ?? []).map((a) => a.id as string), {
    type: "deposit_transfer",
    title: "Deposit transfer awaiting approval",
    body: `${formatCurrency(parsed.data.amount)} to be moved between two customers.`,
    url: `/leads/${fromLeadId}?tab=activities#security-deposit`,
    entityType: "lead",
    entityId: fromLeadId,
  });

  return NextResponse.json({ data: { id: result.transfer_id } });
}
