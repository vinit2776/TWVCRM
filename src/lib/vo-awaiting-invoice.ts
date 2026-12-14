import { caseBillingOf, type CaseBillingRow } from "@/lib/case-billing";

export interface AwaitingCaseInput extends CaseBillingRow {
  id: string;
  case_number: string;
  client_name: string;
  client_company_name: string | null;
  status: string;
  rate: number | string | null;
  tenure_months: number | null;
  metadata?: { renewal_billing_statement_id?: string | null } | null;
}

export interface AwaitingCase {
  id: string;
  case_number: string;
  client: string;
  status: string;
  fee: number | null;
  invoiceType: "proforma_first" | "gst_direct";
  billTo: "aggregator" | "client" | null;
  /** Why an invoice can't be raised from the list yet. */
  blocked: string | null;
}

/** Cases that still need their own invoice. Closed cases and renewed terms are left out. */
export function awaitingInvoice(cases: AwaitingCaseInput[], invoicedOrCovered: Set<string>): AwaitingCase[] {
  return cases
    .filter((c) => !invoicedOrCovered.has(c.id))
    .filter((c) => c.status !== "lapsed" && c.status !== "renewed")
    // A renewed term is billed by its renewal bill.
    .filter((c) => !c.metadata?.renewal_billing_statement_id)
    .map((c) => {
      const billing = caseBillingOf(c);
      const fee = Number(c.rate) > 0 ? Number(c.rate) : null;
      return {
        id: c.id,
        case_number: c.case_number,
        client: c.client_company_name || c.client_name,
        status: c.status,
        fee,
        invoiceType: billing.invoiceType,
        billTo: billing.billTo,
        blocked: !fee ? "No fee on the case"
          : !c.tenure_months ? "No term on the case"
          : !billing.billTo ? "Choose who is billed on the case"
          : null,
      };
    });
}
