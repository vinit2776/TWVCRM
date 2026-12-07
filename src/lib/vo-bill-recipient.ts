/**
 * Who a Virtual Office invoice is addressed and sent to. One rule, so that the
 * PDF, the email, the GST upload, the credit note and the Tally Inbox can't
 * disagree about the buyer.
 *
 * A case invoice bills the aggregator when the case says so, and the end client
 * otherwise; a combined statement always bills its aggregator. A billing
 * profile may name the address the aggregator's invoices go to.
 */
export interface VoAggregatorParty {
  id?: string;
  name: string;
  gst_number?: string | null;
  pan_number?: string | null;
  primary_email?: string | null;
  primary_phone?: string | null;
}

export interface VoCaseParty {
  id?: string;
  bill_to?: string | null;
  client_name: string;
  client_company_name?: string | null;
  client_gst_number?: string | null;
  client_pan_number?: string | null;
  client_email?: string | null;
  client_phone?: string | null;
  aggregator?: VoAggregatorParty | null;
  billing_profile?: { invoice_email?: string | null } | null;
}

/** Embed to add to a query's case selection so the profile's address is honoured. */
export const BILLING_PROFILE_EMBED =
  "billing_profile:aggregator_billing_profiles!cases_billing_profile_id_fkey(invoice_email)";

export function billsAggregator(c: VoCaseParty): boolean {
  return c.bill_to === "aggregator" && !!c.aggregator;
}

/** Shaped like a lead, which is what the sending paths already read. */
export function voRecipient(source: { case?: VoCaseParty | null; aggregator?: VoAggregatorParty | null }) {
  const blank = {
    first_name: null, last_name: null, phone: null, state: null,
    street: null, city: null, zip_code: null, billing_emails: null,
  };
  const fromAggregator = (a: VoAggregatorParty, email: string | null) => ({
    ...blank,
    id: a.id ?? null,
    company: a.name,
    email,
    mobile: a.primary_phone ?? null,
    gst_number: a.gst_number ?? null,
    pan_number: a.pan_number ?? null,
  });

  const c = source.case;
  if (c) {
    if (billsAggregator(c)) {
      const a = c.aggregator as VoAggregatorParty;
      return fromAggregator(a, c.billing_profile?.invoice_email || a.primary_email || null);
    }
    return {
      ...blank,
      id: c.id ?? null,
      company: c.client_company_name || c.client_name,
      email: c.client_email ?? null,
      mobile: c.client_phone ?? null,
      gst_number: c.client_gst_number ?? null,
      pan_number: c.client_pan_number ?? null,
    };
  }
  return source.aggregator ? fromAggregator(source.aggregator, source.aggregator.primary_email ?? null) : null;
}
