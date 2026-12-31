import type { SupabaseClient } from "@supabase/supabase-js";
import { pickContractNumber } from "@/lib/global-search";
import { inboxMatches } from "@/lib/inbox-search";
import type { DepositReceiptKind } from "@/lib/deposit-receipt-files";

/**
 * Every security deposit, deposit part and top-up that has been received, for
 * reference on the Receivables Paid tab. Open receivables drop a deposit the
 * moment it is recorded; this is where it stays.
 */

export interface DepositReceivedRow {
  id: string;
  kind: DepositReceiptKind;
  party_name: string;
  contact_name: string | null;
  proposal_number: string | null;
  contract_number: string | null;
  href: string;
  /** Null on old records where the amount was never written down. */
  amount: number | null;
  received_at: string | null;
  mode: string | null;
  reference: string | null;
  recorded_by: string | null;
  /** A Tally receipt is on file and can be downloaded. */
  has_receipt: boolean;
}

export function matchDepositsReceived(rows: DepositReceivedRow[], search: string): DepositReceivedRow[] {
  return rows
    .filter((r) => inboxMatches([r.party_name, r.contact_name, r.proposal_number, r.contract_number, r.reference], search))
    .sort((a, b) => (b.received_at ?? "").localeCompare(a.received_at ?? ""));
}

type Lead = { first_name?: string | null; last_name?: string | null; company?: string | null } | null;

const person = (lead: Lead) => [lead?.first_name, lead?.last_name].filter(Boolean).join(" ") || null;
const party = (lead: Lead) => lead?.company || person(lead) || "(unnamed)";
const amountOf = (v: unknown) => (v == null ? null : Number(v));

const PROPOSAL = `id, proposal_number,
  lead:leads!proposals_lead_id_fkey(first_name, last_name, company),
  contract:contracts!contracts_proposal_id_fkey(contract_number, status)`;

export async function loadDepositsReceived(admin: SupabaseClient): Promise<DepositReceivedRow[]> {
  const [parts, deposits, topups] = await Promise.all([
    admin.from("proposal_deposit_instalments")
      .select("id, proposal_id, amount, paid_amount, paid_at, payment_reference, payment_medium, recorded_by, accounted_proof_path")
      .eq("status", "paid"),
    admin.from("proposals")
      .select(`${PROPOSAL}, security_deposit_amount, deposit_payment_amount, deposit_payment_received_at,
        deposit_payment_reference, deposit_payment_medium, deposit_payment_recorded_by, deposit_accounted_proof_path`)
      .eq("deposit_payment_status", "paid"),
    admin.from("deposit_topups")
      .select(`id, contract_id, amount, paid_at, payment_mode, payment_reference, accounted_proof_path,
        contract:contracts!deposit_topups_contract_id_fkey(contract_number,
          lead:leads!contracts_lead_id_fkey(first_name, last_name, company))`)
      .eq("status", "paid")
      // Credits made from an ad-hoc invoice were received as that invoice.
      .is("source_invoice_id", null),
  ]);
  const failed = parts.error || deposits.error || topups.error;
  if (failed) throw new Error(failed.message);

  const partIds = Array.from(new Set((parts.data || []).map((p) => p.proposal_id as string)));
  const { data: partProposals, error: ppError } = partIds.length
    ? await admin.from("proposals").select(PROPOSAL).in("id", partIds)
    : { data: [], error: null };
  if (ppError) throw new Error(ppError.message);
  const proposalById = new Map((partProposals || []).map((p) => [p.id as string, p]));

  // A top-up doesn't store who recorded it; the audit trail does.
  const topupIds = (topups.data || []).map((t) => t.id as string);
  const { data: topupAudit } = topupIds.length
    ? await admin.from("audit_trail").select("entity_id, performed_by")
        .eq("entity_type", "deposit_topup").in("action", ["deposit_topup_paid", "deposit_topup_recorded"])
        .in("entity_id", topupIds)
    : { data: [] };
  const topupRecorder = new Map((topupAudit || []).map((a) => [a.entity_id as string, a.performed_by as string | null]));

  const userIds = Array.from(new Set([
    ...(parts.data || []).map((p) => p.recorded_by),
    ...(deposits.data || []).map((d) => d.deposit_payment_recorded_by),
    ...topupRecorder.values(),
  ].filter(Boolean))) as string[];
  const { data: users } = userIds.length
    ? await admin.from("users").select("id, full_name").in("id", userIds)
    : { data: [] };
  const nameById = new Map((users || []).map((u) => [u.id as string, u.full_name as string]));
  const who = (id: string | null | undefined) => (id ? nameById.get(id) ?? null : null);

  const fromProposal = (p: { proposal_number: unknown; lead: unknown; contract: unknown }, proposalId: string) => {
    const lead = p.lead as Lead;
    return {
      party_name: party(lead),
      contact_name: person(lead),
      proposal_number: p.proposal_number as string,
      contract_number: pickContractNumber(p.contract as Parameters<typeof pickContractNumber>[0]),
      href: `/proposals/${proposalId}`,
    };
  };

  const rows: DepositReceivedRow[] = [];

  for (const r of parts.data || []) {
    const p = proposalById.get(r.proposal_id as string);
    if (!p) continue;
    rows.push({
      id: r.id as string, kind: "part", ...fromProposal(p, r.proposal_id as string),
      amount: amountOf(r.paid_amount ?? r.amount), received_at: r.paid_at as string | null,
      mode: r.payment_medium as string | null, reference: r.payment_reference as string | null,
      recorded_by: who(r.recorded_by as string | null), has_receipt: !!r.accounted_proof_path,
    });
  }

  const inParts = new Set(partIds);
  for (const d of deposits.data || []) {
    // Collected in parts, it is already listed part by part. A proposal marked
    // paid with no deposit at all has no money to show.
    if (inParts.has(d.id as string)) continue;
    if (!(Number(d.security_deposit_amount || 0) > 0 || Number(d.deposit_payment_amount || 0) > 0)) continue;
    rows.push({
      id: d.id as string, kind: "deposit", ...fromProposal(d, d.id as string),
      amount: amountOf(d.deposit_payment_amount), received_at: d.deposit_payment_received_at as string | null,
      mode: d.deposit_payment_medium as string | null, reference: d.deposit_payment_reference as string | null,
      recorded_by: who(d.deposit_payment_recorded_by as string | null), has_receipt: !!d.deposit_accounted_proof_path,
    });
  }

  for (const t of topups.data || []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contract = t.contract as any;
    const lead = (contract?.lead ?? null) as Lead;
    rows.push({
      id: t.id as string, kind: "topup",
      party_name: party(lead), contact_name: person(lead), proposal_number: null,
      contract_number: contract?.contract_number ?? null, href: `/contracts/${t.contract_id}`,
      amount: amountOf(t.amount), received_at: t.paid_at as string | null,
      mode: t.payment_mode as string | null, reference: t.payment_reference as string | null,
      recorded_by: who(topupRecorder.get(t.id as string)), has_receipt: !!t.accounted_proof_path,
    });
  }

  return rows;
}
