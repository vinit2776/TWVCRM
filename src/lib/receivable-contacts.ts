/**
 * Who accounts can call or write to about money a customer owes.
 *
 * Contacts live in three places (the lead itself, lead_contacts and each
 * contract's contract_contacts) and the same person is often in more than one,
 * so they are merged here into one list, finance contacts first.
 */

export interface StoredContact {
  id: string;
  lead_id?: string | null;
  contract_id?: string | null;
  full_name: string;
  designation?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
  contact_role: string;
  is_active?: boolean | null;
}

export interface CustomerContacts {
  leadContacts: StoredContact[];
  contractContacts: StoredContact[];
}

export interface ContactSource {
  id?: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  email?: string;
  phone?: string;
  mobile?: string;
}

/** Where a number can be added or corrected. */
export type ContactRecord =
  | { type: "lead"; leadId: string }
  | { type: "lead_contact"; leadId: string; contactId: string }
  | { type: "contract_contact"; contractId: string; contactId: string };

export interface PartyContact {
  key: string;
  name: string;
  role: string;
  phone: string;
  email: string;
  source: string;
  record: ContactRecord | null;
}

/** Lower comes first: the person who pays, then the main contact. */
const ROLE_ORDER: Record<string, number> = {
  finance: 0,
  primary: 1,
  signatory: 2,
  escalation: 3,
  general: 4,
  it: 5,
  occupant: 6,
};

const clean = (v: string | null | undefined) => (v ?? "").trim();
const digits = (v: string) => v.replace(/\D/g, "").slice(-10);

function identity(c: PartyContact): string {
  return `${c.name.toLowerCase()}|${digits(c.phone)}|${c.email.toLowerCase()}`;
}

/**
 * @param main     The customer's own details: the lead, or the stand-in built
 *                 for a VO case, aggregator or walk-in guest.
 * @param isLead   True when `main` is a real lead, so it can be edited.
 * @param stored   Saved contacts for that lead and its contracts.
 */
export function buildContacts(
  main: ContactSource | undefined,
  isLead: boolean,
  stored?: CustomerContacts,
): PartyContact[] {
  const out: PartyContact[] = [];

  if (main) {
    const first = clean(main.first_name);
    const last = clean(main.last_name);
    // Some leads hold the same word in both; "Dear Asha Asha" reads badly.
    const name = [first, last.toLowerCase() === first.toLowerCase() ? "" : last].filter(Boolean).join(" ") || clean(main.company);
    const phone = clean(main.mobile) || clean(main.phone);
    const email = clean(main.email);
    if (name || phone || email) {
      out.push({
        key: "main",
        name: name || "Main contact",
        role: "primary",
        phone,
        email,
        source: isLead ? "Lead" : "Customer record",
        record: isLead && main.id ? { type: "lead", leadId: main.id } : null,
      });
    }
  }

  const rows: PartyContact[] = [];
  for (const c of stored?.contractContacts ?? []) {
    if (c.is_active === false || !c.contract_id) continue;
    rows.push({
      key: `contract-${c.id}`,
      name: c.full_name,
      role: c.contact_role,
      phone: clean(c.mobile) || clean(c.phone),
      email: clean(c.email),
      source: "Contract contact",
      record: { type: "contract_contact", contractId: c.contract_id, contactId: c.id },
    });
  }
  for (const c of stored?.leadContacts ?? []) {
    if (c.is_active === false || !c.lead_id) continue;
    rows.push({
      key: `lead-${c.id}`,
      name: c.full_name,
      role: c.contact_role,
      phone: clean(c.mobile) || clean(c.phone),
      email: clean(c.email),
      source: "Lead contact",
      record: { type: "lead_contact", leadId: c.lead_id, contactId: c.id },
    });
  }

  const seen = new Set(out.map(identity));
  for (const c of rows) {
    const id = identity(c);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(c);
  }

  // Stable sort, so equal roles keep the order above.
  return out.sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9));
}

/** The person to ring: the highest-ranked contact who has a number. */
export function bestContact(contacts: PartyContact[]): PartyContact | undefined {
  return contacts.find((c) => c.phone);
}

/** wa.me needs the country code; a stored Indian number is its 10 digits. */
export function whatsappUrl(phone: string): string {
  const d = phone.replace(/\D/g, "");
  return `https://wa.me/${d.length === 10 ? `91${d}` : d}`;
}
