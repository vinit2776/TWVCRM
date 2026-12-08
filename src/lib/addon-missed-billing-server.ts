import type { SupabaseClient } from "@supabase/supabase-js";
import type { AddonTerms, StatementSection } from "@/lib/addon-billing";
import {
  addonBillingMarker,
  missedAddonBilling,
  type IssuedRentStatement,
  type MissedAddonBilling,
} from "@/lib/addon-missed-billing";

export interface AddonMissedBillingRow extends MissedAddonBilling {
  addon_id: string;
  addon_description: string;
  /** Set when a pro-rata invoice for this add-on and month was already raised. */
  raised_invoice_number: string | null;
  /** That invoice's status ("draft" until it is emailed to the customer). */
  raised_invoice_status: string | null;
}

export interface AddonMissedBillingReport {
  rows: AddonMissedBillingRow[];
  byHand: Array<{ addon_description: string; statement_number: string | null; period_start: string; period_end: string }>;
}

/**
 * Every active add-on on the contract against every rent statement already
 * issued: which month's share of an add-on has never been billed. A draft that
 * has not been sent is left out — adding the add-on already corrected it.
 */
export async function loadAddonMissedBilling(admin: SupabaseClient, contractId: string): Promise<AddonMissedBillingReport> {
  const report: AddonMissedBillingReport = { rows: [], byHand: [] };

  // The first month is usually billed on the proposal's own invoice (a proposal_pi
  // statement), which is owned by the proposal and carries no contract_id. It is the
  // invoice a late add-on most often misses, so it has to be looked at too.
  const { data: contract } = await admin.from("contracts").select("proposal_id").eq("id", contractId).maybeSingle();
  const proposalId = (contract?.proposal_id as string | null) ?? null;
  const ownedBy = proposalId
    ? `contract_id.eq.${contractId},and(proposal_id.eq.${proposalId},created_via.eq.proposal_pi)`
    : `contract_id.eq.${contractId}`;

  const [{ data: addons }, { data: statements }] = await Promise.all([
    admin.from("contract_addons").select("id, description, amount, effective_from, effective_until, is_active").eq("contract_id", contractId).eq("is_active", true),
    admin
      .from("billing_statements")
      .select("id, statement_number, status, proforma_sent_at, period_start, period_end, tax_percentage, line_items")
      .or(ownedBy)
      .eq("statement_type", "rent")
      .neq("status", "voided"),
  ]);
  if (!addons?.length || !statements?.length) return report;

  const issued: IssuedRentStatement[] = statements
    .filter((s) => !(s.status === "draft" && !s.proforma_sent_at))
    .map((s) => ({
      id: s.id as string,
      statement_number: (s.statement_number as string | null) ?? null,
      period_start: s.period_start as string,
      period_end: s.period_end as string,
      tax_percentage: Number(s.tax_percentage ?? 18),
      line_items: (s.line_items as StatementSection[] | null) ?? null,
    }));
  if (issued.length === 0) return report;

  // Invoices already raised for these add-ons, found by the marker kept in the note.
  const { data: raised } = await admin
    .from("proforma_invoices")
    .select("invoice_number, internal_notes, status")
    .eq("contract_id", contractId)
    .ilike("internal_notes", "%[addon-prorata:%")
    .neq("status", "cancelled");

  for (const addon of addons) {
    const terms: AddonTerms = {
      description: String(addon.description),
      amount: Number(addon.amount),
      effective_from: String(addon.effective_from),
      effective_until: (addon.effective_until as string | null) ?? null,
      is_active: true,
    };
    const result = missedAddonBilling(terms, issued);
    for (const m of result.missed) {
      const marker = addonBillingMarker(addon.id as string, m.month_key);
      const existing = (raised ?? []).find((r) => String(r.internal_notes ?? "").includes(marker));
      report.rows.push({
        ...m,
        addon_id: addon.id as string,
        addon_description: terms.description,
        raised_invoice_number: (existing?.invoice_number as string | undefined) ?? null,
        raised_invoice_status: (existing?.status as string | undefined) ?? null,
      });
    }
    for (const h of result.byHand) report.byHand.push({ addon_description: terms.description, ...h });
  }
  return report;
}
