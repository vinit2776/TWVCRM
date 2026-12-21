/**
 * A regenerated Leave & License agreement keeps everything that was typed into the previous one,
 * except what the case owns (client identity, client address and commercial terms) and fields left blank.
 * The case row has no columns for some of those fields (nature of business, witnesses, e-stamp
 * value), and rebuilding from the case alone wiped them.
 *
 * Signature, stamp and seal are never stored in the variables: they are drawn onto the PDF at
 * signing, so a regenerated draft starts unsigned without any handling here.
 */

import { ADDRESS_PLACEHOLDER } from "@/lib/agreement-address-gate";

// Set by the system on every generation or reset, never typed by a person.
const SYSTEM_KEYS = new Set([
  "agreement_number",
  "agreement_date",
  "special_clause_text",
  // The case holds this figure and renewal billing reads it from there.
  "renewal_escalation_percentage",
  // Read from the case and its live invoice each time.
  "agreement_fee_display",
  "print_format",
  "invoice_ref_number",
  "invoice_ref_date",
  "address_reset_at",
  "address_reset_reason",
]);

// The case is what gets billed, so the agreement follows it. A caller whose case has no term,
// start date or deposit builds `fresh` from the previous agreement's instead.
const TERM_KEYS = new Set([
  "rate",
  "rate_formatted",
  "tenure_months",
  "start_date",
  "start_date_formatted",
  "end_date",
  "end_date_formatted",
  "security_deposit",
  "security_deposit_formatted",
  "renewal_escalation_percentage",
]);

// Who the client is lives on the case, and a name or entity type change is made there (an addendum once the agreement is signed).
// An old copy must never hide it, so these always come from the case, even when the case value is blank.
const IDENTITY_KEYS = new Set([
  "client_name",
  "client_company_name",
  "client_entity_type",
  "entity_type_label",
  "client_gst_number",
  "client_pan_number",
  "client_cin_number",
]);

// Refreshed from the case when the case address moved on since this agreement was generated.
const ADDRESS_KEYS = ["client_address", "location_name", "location_address", "property_address"];

// Nothing was typed here, so it mustn't hide what the case has since been given.
const isBlank = (value: unknown) => value === undefined || value === null || value === "" || value === ADDRESS_PLACEHOLDER;

export function carryOverLeaveLicenseVariables<T extends object>(
  fresh: T,
  previous: Record<string, unknown> | null | undefined,
): T {
  if (!previous) return fresh;
  const addressMoved = Boolean(previous.address_reset_at);
  const caseHasAddress = !isBlank((fresh as { client_address?: unknown }).client_address);
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(previous)) {
    if (SYSTEM_KEYS.has(key) || TERM_KEYS.has(key) || IDENTITY_KEYS.has(key)) continue;
    if (addressMoved && ADDRESS_KEYS.includes(key)) continue;
    // The send and sign checks compare this with the case, so an old copy can never pass them.
    if (key === "client_address" && caseHasAddress) continue;
    if (isBlank(value) && !isBlank((fresh as Record<string, unknown>)[key])) continue;
    if (value === undefined || value === null) continue;
    kept[key] = value;
  }
  return { ...fresh, ...kept } as T;
}
