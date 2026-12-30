import type { SupabaseClient } from "@supabase/supabase-js";
import { pickContractNumber } from "@/lib/global-search";
import { RECEIPT_COLUMN, type DepositReceiptKind } from "@/lib/deposit-receipt-files";
import type { DepositReceiptFacts } from "@/lib/deposit-receipt-email";

export interface LoadedDepositReceipt {
  facts: DepositReceiptFacts;
  email: string | null;
  proofPath: string | null;
  /** Where the send shows in communication history. */
  entity: { type: "proposal" | "contract"; id: string };
  audit: { type: "proposal" | "deposit_topup"; id: string };
}

type Lead = { first_name?: string | null; last_name?: string | null; company?: string | null; email?: string | null } | null;

const nameOf = (lead: Lead) =>
  [lead?.first_name, lead?.last_name].filter(Boolean).join(" ") || lead?.company || "Customer";

const amountOf = (v: unknown) => (v == null ? null : Number(v));

/** A paid deposit, deposit part or top-up, with what the receipt email needs. */
export async function loadDepositReceipt(
  admin: SupabaseClient, kind: DepositReceiptKind, id: string,
): Promise<LoadedDepositReceipt | null> {
  const { column } = RECEIPT_COLUMN[kind];

  if (kind === "topup") {
    const { data: t } = await admin
      .from("deposit_topups")
      .select(`id, contract_id, amount, paid_at, payment_reference, status, ${column},
        contract:contracts!deposit_topups_contract_id_fkey(contract_number,
          lead:leads!contracts_lead_id_fkey(first_name, last_name, company, email))`)
      .eq("id", id).eq("status", "paid").maybeSingle();
    if (!t) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = t as any;
    return {
      facts: {
        kind, customerName: nameOf(row.contract?.lead), amount: amountOf(row.amount), paidAt: row.paid_at,
        reference: row.payment_reference, proposalNumber: null, contractNumber: row.contract?.contract_number ?? null,
      },
      email: row.contract?.lead?.email ?? null,
      proofPath: row[column],
      entity: { type: "contract", id: row.contract_id },
      audit: { type: "deposit_topup", id },
    };
  }

  let proposalId = id;
  let part: { paid_amount: number | null; amount: number; paid_at: string | null; payment_reference: string | null; proof: string | null } | null = null;
  if (kind === "part") {
    const { data } = await admin
      .from("proposal_deposit_instalments")
      .select(`proposal_id, amount, paid_amount, paid_at, payment_reference, ${column}`)
      .eq("id", id).eq("status", "paid").maybeSingle();
    if (!data) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = data as any;
    proposalId = row.proposal_id;
    part = { ...row, proof: row[column] };
  }

  let query = admin
    .from("proposals")
    .select(`id, proposal_number, deposit_payment_amount, deposit_payment_received_at, deposit_payment_reference,
      deposit_accounted_proof_path,
      lead:leads!proposals_lead_id_fkey(first_name, last_name, company, email),
      contract:contracts!contracts_proposal_id_fkey(contract_number, status)`)
    .eq("id", proposalId);
  if (kind === "deposit") query = query.eq("deposit_payment_status", "paid");
  const { data: p } = await query.maybeSingle();
  if (!p) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lead = p.lead as any as Lead;

  return {
    facts: {
      kind,
      customerName: nameOf(lead),
      amount: amountOf(part ? part.paid_amount ?? part.amount : p.deposit_payment_amount),
      paidAt: part ? part.paid_at : p.deposit_payment_received_at,
      reference: part ? part.payment_reference : p.deposit_payment_reference,
      proposalNumber: p.proposal_number,
      contractNumber: pickContractNumber(p.contract),
    },
    email: lead?.email ?? null,
    proofPath: part ? part.proof : p.deposit_accounted_proof_path,
    entity: { type: "proposal", id: proposalId },
    audit: { type: "proposal", id: proposalId },
  };
}
