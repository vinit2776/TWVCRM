import type { SupabaseClient } from "@supabase/supabase-js";
import {
  caseAddendumReference, feeGate, feeState, feeWithGst, FEE_STATE_LABELS,
} from "@/lib/addendum/case-addendum";
import { loadFeeFacts } from "@/lib/addendum/case-fee";
import { caseAddendumNextStep } from "@/lib/click-confidence/case-addendum-next-step";

/** The fee, the invoice behind it and the bar, worked out once so the list and the single view agree. */
export async function describeAddendum(
  admin: SupabaseClient,
  a: Record<string, unknown> & { id: string; case_id: string; addendum_number: number; status: string; signed_document_id: string | null; fee_amount: number | string; fee_invoice_id: string | null },
  caseNumber: string,
) {
  const facts = await loadFeeFacts(admin, a as Parameters<typeof loadFeeFacts>[1]);
  const gate = feeGate(facts);
  const state = feeState(facts);
  const next = caseAddendumNextStep({
    status: a.status,
    ref: `ADD-${a.addendum_number}`,
    decisionNote: (a.decision_note as string | null) ?? null,
    statusSince: (a.updated_at as string | null) ?? null,
    decidedAt: (a.decided_at as string | null) ?? null,
    signedCopyIn: !!a.signed_document_id,
    fee: facts,
  });
  return {
    reference: caseAddendumReference(caseNumber, a.addendum_number),
    fee: {
      amount: Number(a.fee_amount),
      amountWithGst: feeWithGst(Number(a.fee_amount)),
      state,
      label: FEE_STATE_LABELS[state],
      gateOpen: gate.open,
      gateReason: gate.reason,
      invoice: facts.invoice,
      statementId: facts.statementId,
    },
    next,
  };
}

