/**
 * GET /api/contracts/[id]/deposit-receipts
 *
 * Every deposit received from this contract's customer, and whether accounts
 * has uploaded its Tally receipt. Deposits are pooled by customer, so a renewal
 * shows the receipts of the money collected on the earlier contract too.
 */

import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canViewDepositReceipts } from "@/lib/deposit-receipt-access";
import { depositReceiptHref, type DepositReceiptKind } from "@/lib/deposit-receipt-files";

export interface ContractDepositReceipt {
  key: string;
  label: string;
  reference: string;
  amount: number | null;
  paid_at: string | null;
  /** Null until accounts uploads it. */
  href: string | null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await canViewDepositReceipts(supabase, user.id))) return NextResponse.json({ data: [] });

  const { data: contract } = await supabase
    .from("contracts").select("id, lead_id, proposal_id, contract_number").eq("id", id).maybeSingle();
  if (!contract) return NextResponse.json({ error: "Contract not found" }, { status: 404 });

  const admin = createAdminClient();
  const { data: siblings, error } = contract.lead_id
    ? await admin.from("contracts").select("id, proposal_id, contract_number").eq("lead_id", contract.lead_id)
    : { data: [contract], error: null };
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const contracts = siblings || [];
  const contractIds = contracts.map((c) => c.id);
  const proposalIds = Array.from(new Set(contracts.map((c) => c.proposal_id).filter(Boolean))) as string[];
  const numberByProposal = new Map(contracts.map((c) => [c.proposal_id, c.contract_number]));
  const numberByContract = new Map(contracts.map((c) => [c.id, c.contract_number]));

  const [proposals, parts, topups] = await Promise.all([
    admin.from("proposals")
      .select("id, proposal_number, deposit_payment_amount, deposit_payment_received_at, deposit_accounted_proof_path")
      .in("id", proposalIds).eq("deposit_payment_status", "paid"),
    admin.from("proposal_deposit_instalments")
      .select("id, proposal_id, seq, amount, paid_amount, paid_at, accounted_proof_path")
      .in("proposal_id", proposalIds).eq("status", "paid").order("seq"),
    admin.from("deposit_topups")
      .select("id, contract_id, amount, paid_at, accounted_proof_path")
      .in("contract_id", contractIds).eq("status", "paid").is("source_invoice_id", null),
  ]);
  const failed = proposals.error || parts.error || topups.error;
  if (failed) return NextResponse.json({ error: failed.message }, { status: 500 });

  const row = (
    kind: DepositReceiptKind, rowId: string, label: string, reference: string,
    amount: number | null, paidAt: string | null, saved: string | null,
  ): ContractDepositReceipt => ({
    key: `${kind}-${rowId}`, label, reference, amount: amount == null ? null : Number(amount), paid_at: paidAt,
    href: saved ? depositReceiptHref(kind, rowId) : null,
  });

  // A deposit paid in parts is booked part by part, so its proposal row is left out.
  const inParts = new Set((parts.data || []).map((p) => p.proposal_id));
  const data: ContractDepositReceipt[] = [
    ...(proposals.data || [])
      // A paid flag with no money on it (fully credited) has nothing to receipt.
      .filter((p) => !inParts.has(p.id) && (Number(p.deposit_payment_amount) > 0 || p.deposit_accounted_proof_path))
      .map((p) => row("deposit", p.id, "Security deposit", numberByProposal.get(p.id) || p.proposal_number,
        p.deposit_payment_amount, p.deposit_payment_received_at, p.deposit_accounted_proof_path)),
    ...(parts.data || []).map((p, i, all) => row("part", p.id,
      `Security deposit, part ${all.slice(0, i + 1).filter((x) => x.proposal_id === p.proposal_id).length}`,
      numberByProposal.get(p.proposal_id) || "", p.paid_amount ?? p.amount, p.paid_at, p.accounted_proof_path)),
    ...(topups.data || []).map((t) => row("topup", t.id, "Deposit top-up", numberByContract.get(t.contract_id) || "",
      t.amount, t.paid_at, t.accounted_proof_path)),
  ];

  return NextResponse.json({ data });
}
