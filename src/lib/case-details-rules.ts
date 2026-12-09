/**
 * What a case still lacks for its documents to be checked against it. Every
 * result is a warning: nothing here stops a case being saved or moved on.
 */
import { CASE_PEOPLE_RULES } from "@/lib/constants";

export interface CaseDetails {
  client_entity_type?: string | null;
  purpose?: string | null;
  client_name?: string | null;
  client_company_name?: string | null;
  client_pan_number?: string | null;
  client_gst_number?: string | null;
  client_cin_number?: string | null;
  client_address?: string | null;
  client_city?: string | null;
  client_state?: string | null;
  client_pincode?: string | null;
  client_email?: string | null;
  client_phone?: string | null;
}

export interface DetailPerson {
  full_name: string;
  pan?: string | null;
  is_signatory?: boolean;
}

const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;
const PINCODE = /^[1-9]\d{5}$/;

// The fourth letter of a PAN says what kind of holder it belongs to.
const ENTITY_PAN_LETTER: Record<string, string> = { partnership: "F", llp: "F", pvt_ltd: "C", public_ltd: "C", trust: "T", huf: "H" };
const PERSONAL = ["individual", "proprietorship"];
const REGISTERED = ["llp", "pvt_ltd", "public_ltd"];

const clean = (v: string | null | undefined) => (v ?? "").trim();
const upper = (v: string | null | undefined) => clean(v).toUpperCase().replace(/\s+/g, "");

/** `people` is null when the list can't be read, so nothing is claimed about it. */
export function caseDetailWarnings(c: CaseDetails, people: DetailPerson[] | null): string[] {
  const type = clean(c.client_entity_type);
  if (!type) return ["Choose the ownership type to see what is needed."];
  const out: string[] = [];
  const need = (value: string | null | undefined, label: string) => { if (!clean(value)) out.push(`${label} is missing.`); };

  need(c.client_name, "Client name");
  if (type === "proprietorship") need(c.client_company_name, "Trade name");
  const isEntity = !PERSONAL.includes(type);
  if (isEntity) {
    need(c.client_company_name, "Entity name as on PAN");
    need(c.client_pan_number, "Entity PAN");
  }
  if (REGISTERED.includes(type) && c.purpose !== "mca_registration") need(c.client_cin_number, type === "llp" ? "LLPIN" : "CIN");
  if (c.purpose === "branch_office") need(c.client_gst_number, "Main office GST number");
  need(c.client_address, "Customer address");
  need(c.client_city, "City");
  need(c.client_state, "State");
  need(c.client_pincode, "Pincode");
  need(c.client_email, "Email");
  need(c.client_phone, "Phone");

  const pan = upper(c.client_pan_number);
  if (pan && !PAN.test(pan)) out.push("PAN is not in the right form.");
  else if (pan && ENTITY_PAN_LETTER[type] && pan[3] !== ENTITY_PAN_LETTER[type]) out.push("PAN does not look like one for this ownership type.");
  const gst = upper(c.client_gst_number);
  if (gst && !GSTIN.test(gst)) out.push("GST number is not in the right form.");
  else if (gst && isEntity && PAN.test(pan) && gst.slice(2, 12) !== pan) out.push("GST number does not carry the entity PAN.");
  if (clean(c.client_pincode) && !PINCODE.test(clean(c.client_pincode))) out.push("Pincode is not in the right form.");

  const rule = CASE_PEOPLE_RULES[type];
  if (!people || !rule) return out;
  const named = people.filter((p) => clean(p.full_name));
  if (named.length < rule.min) out.push(`Expected at least ${rule.min} ${(rule.min === 1 ? rule.role : rule.title).toLowerCase()}; ${named.length} listed.`);
  for (const p of named) {
    const own = upper(p.pan);
    if (!own) out.push(`PAN is missing for ${clean(p.full_name)}.`);
    else if (!PAN.test(own) || own[3] !== "P") out.push(`PAN for ${clean(p.full_name)} is not a person's PAN.`);
  }
  const pans = named.map((p) => upper(p.pan)).filter(Boolean);
  if (new Set(pans).size !== pans.length) out.push("The same PAN is listed for more than one person.");
  const signatories = named.filter((p) => p.is_signatory).length;
  if (signatories !== 1) out.push(signatories ? "Only one person should be marked as authorised signatory." : "Mark the authorised signatory.");
  return out;
}
