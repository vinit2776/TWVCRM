import { billsAggregator, voRecipient, type VoAggregatorParty, type VoCaseParty } from "@/lib/vo-bill-recipient";

export interface RecipientEmailCase {
  bill_to?: string | null;
  client_name: string | null;
  client_email: string | null;
  aggregator_id?: string | null;
  aggregator: (Partial<VoAggregatorParty> & { email_domain?: string | null }) | null;
  aggregator_contact?: { email?: string | null } | null;
  billing_profile?: { invoice_email?: string | null } | null;
}

export interface RecipientEmail {
  /** Where the invoice will go, or null. */
  email: string | null;
  /** The record a change is saved to; null when the billing profile sets the address. */
  saveTo: "aggregator" | "client" | null;
  /** An address already on file somewhere else, offered when there is none. */
  suggestion: string | null;
}

const looksLikeEmail = (value: string | null | undefined) => !!value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** The same recipient the sending paths use, with where it would be changed. */
export function recipientEmail(c: RecipientEmailCase): RecipientEmail {
  const party = {
    bill_to: c.bill_to,
    client_name: c.client_name ?? "",
    client_email: c.client_email,
    aggregator: c.aggregator as VoAggregatorParty | null,
    billing_profile: c.billing_profile,
  } satisfies VoCaseParty;
  const toPartner = billsAggregator(party);
  const email = voRecipient({ case: party })?.email || null;
  const fromProfile = toPartner && !!c.billing_profile?.invoice_email;
  const suggestion = !email && toPartner
    ? [c.aggregator_contact?.email, c.aggregator?.email_domain].find(looksLikeEmail)?.trim() ?? null
    : null;
  return { email, saveTo: fromProfile ? null : toPartner ? "aggregator" : "client", suggestion };
}
