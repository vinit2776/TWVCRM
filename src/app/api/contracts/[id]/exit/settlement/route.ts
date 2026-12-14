import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { loadExitView } from "@/lib/contract-exit-server";
import { clearanceBlockers, splitRelease, SETTLEMENT_CLEAR_ROLES, validateBankDetails } from "@/lib/exit-settlement";
import { customerLabel, getLiveSettlement, notifyRoles } from "@/lib/exit-settlement-server";

const MAX_PROOF_BYTES = 4 * 1024 * 1024;

const schema = z.object({
  bank_account_name: z.string().trim().optional(),
  bank_account_number: z.string().trim().optional(),
  bank_ifsc: z.string().trim().optional(),
  refund_amount: z.coerce.number().min(0).default(0),
  transfer_amount: z.coerce.number().min(0).default(0),
  transfer_lead_id: z.string().uuid().optional(),
  transfer_reason: z.string().trim().max(1000).optional(),
});

/**
 * POST /api/contracts/[id]/exit/settlement — send the exit for admin approval.
 *
 * The body (multipart) says where the deposit left after charges goes: refund,
 * another customer, and whatever remains is kept for this one.
 *
 * Fixes the settlement from fresh figures (never from the client), locks the
 * charges, and tells the admins. Moves no money: the deposit leaves the pool
 * only when the admin approves. Never contacts the customer.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!me || !(SETTLEMENT_CLEAR_ROLES as readonly string[]).includes(me.role)) {
    return NextResponse.json({ error: "Only admins, managers and sales reps can send an exit for approval." }, { status: 403 });
  }
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const fields = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string" && v !== ""));
  const parsed = schema.safeParse(fields);
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const admin = createAdminClient();
  const view = await loadExitView(admin, id);
  if (!view) return NextResponse.json({ error: "No exit in progress for this contract." }, { status: 404 });

  const live = await getLiveSettlement(admin, view.exit.id);
  const blockers = clearanceBlockers({
    exitStatus: view.exit.status,
    inspectionDone: !!view.exit.inspection_done_at,
    unpaidInvoices: view.settlement.unpaidInvoices,
    unbilledUsage: view.settlement.unbilledUsage,
    hasLiveSettlement: !!live,
  });
  if (blockers.length > 0) return NextResponse.json({ error: blockers[0], blockers }, { status: 409 });

  const clr = splitRelease(view.depositAvailable, view.settlement.charges, parsed.data.refund_amount, parsed.data.transfer_amount);
  if ("error" in clr) return NextResponse.json({ error: clr.error }, { status: 400 });
  if (clr.transfer > 0 && (!parsed.data.transfer_lead_id || (parsed.data.transfer_reason?.length ?? 0) < 3)) {
    return NextResponse.json({ error: "Choose the customer receiving the deposit and give a reason." }, { status: 400 });
  }

  let proofUrl: string | null = null;
  const proof = form.get("proof");
  if (clr.transfer > 0 && proof instanceof File && proof.size > 0) {
    if (proof.size > MAX_PROOF_BYTES) return NextResponse.json({ error: "The file must be under 4 MB." }, { status: 400 });
    const ext = proof.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
    const path = `contracts/${id}/deposit-transfer-${Date.now()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from("crm-documents")
      .upload(path, Buffer.from(await proof.arrayBuffer()), { contentType: proof.type || "application/octet-stream", upsert: false });
    if (uploadError) {
      console.error("[exit-settlement] proof upload failed:", uploadError.message);
      return NextResponse.json({ error: "Could not upload the file. Try again, or send without it." }, { status: 500 });
    }
    proofUrl = supabase.storage.from("crm-documents").getPublicUrl(path).data.publicUrl;
  }

  let bank: { bank_account_name: string | null; bank_account_number: string | null; bank_ifsc: string | null } = {
    bank_account_name: null, bank_account_number: null, bank_ifsc: null,
  };
  if (clr.refund > 0) {
    const bad = validateBankDetails(parsed.data);
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
    bank = {
      bank_account_name: parsed.data.bank_account_name!.trim(),
      bank_account_number: parsed.data.bank_account_number!.trim(),
      bank_ifsc: parsed.data.bank_ifsc!.trim().toUpperCase(),
    };
  }

  const { data: contract } = await admin
    .from("contracts")
    .select("contract_number, lead_id, lead:leads!contracts_lead_id_fkey(first_name, last_name, company)")
    .eq("id", id).single();
  if (!contract) return NextResponse.json({ error: "Contract not found" }, { status: 404 });

  const { data: row, error } = await admin
    .from("exit_settlements")
    .insert({
      exit_id: view.exit.id, contract_id: id, lead_id: contract.lead_id,
      outcome: clr.outcome, deposit_amount: view.depositAvailable, charges_total: view.settlement.charges,
      retained_amount: clr.retained, refund_amount: clr.refund, owed_amount: clr.owed,
      snapshot: { charges: view.charges.map((c) => ({ charge_type: c.charge_type, description: c.description, amount: c.amount, added_by_name: c.added_by_name ?? null, edited_after_add: c.edited_after_add })) },
      ...bank, cleared_by: me.id,
      kept_amount: clr.kept,
      ...(clr.transfer > 0 && {
        transfer_amount: clr.transfer, transfer_lead_id: parsed.data.transfer_lead_id,
        transfer_reason: parsed.data.transfer_reason, transfer_proof_url: proofUrl,
      }),
    })
    .select("id")
    .single();
  // P0001 is the database refusing the transfer, with a message meant for the user.
  if (error) return NextResponse.json({ error: error.message }, { status: error.code === "23505" ? 409 : error.code === "P0001" ? 400 : 500 });

  logAudit(admin, {
    entityType: "contract", entityId: id, action: "exit_cleared", performedBy: me.id,
    changes: { outcome: { old: null, new: clr.outcome }, refund: { old: null, new: clr.refund }, retained: { old: null, new: clr.retained }, owed: { old: null, new: clr.owed }, moved_to_another_customer: { old: null, new: clr.transfer }, kept: { old: null, new: clr.kept } },
  });

  const customer = customerLabel(contract.lead as unknown as { first_name: string | null; last_name: string | null; company: string | null } | null);
  await notifyRoles(admin, ["admin"], [], {
    title: `Exit awaiting your approval: ${customer} (${contract.contract_number})`,
    body: [
      clr.refund > 0 && `Refund ₹${clr.refund.toLocaleString("en-IN")}`,
      clr.transfer > 0 && `Move ₹${clr.transfer.toLocaleString("en-IN")} to another customer`,
      clr.kept > 0 && `Keep ₹${clr.kept.toLocaleString("en-IN")}`,
      `sent by ${me.full_name ?? "staff"}`,
    ].filter(Boolean).join(" · "),
    url: `/accounting/exit-settlements/${row.id}`, contractId: id,
  });

  return NextResponse.json({ data: { id: row.id } }, { status: 201 });
}
