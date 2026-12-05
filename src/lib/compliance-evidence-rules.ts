/**
 * What each compliance check has to be judged against, and so when it may be
 * passed. Matched on the case's own document slots, so one rule covers every
 * ownership type.
 */
import { COMPLIANCE_NOTE_MIN, COMPLIANCE_WAIVE_ROLES } from "@/lib/constants";

const ENTITY_PAN = ["pan_card", "pan_card_firm", "pan_card_llp", "pan_card_company", "pan_card_trust", "pan_card_society", "pan_card_huf"];
const PERSON_PAN = ["partner_pan", "director_pan", "trustee_pan", "member_pan", "karta_pan"];
const AADHAAR = ["aadhaar_card", "partner_aadhaar", "director_aadhaar", "trustee_aadhaar", "member_aadhaar", "karta_aadhaar"];
const CONSTITUTION = ["partnership_deed", "llp_agreement", "coi", "trust_deed", "trust_registration_certificate", "registration_certificate", "huf_deed", "registration_proof"];
const AUTHORITY = ["board_resolution", "partner_authorization", "trustee_authorization", "member_authorization", "authorization_letter"];

type Rule =
  /** Every one of these slots the case has must be approved (or waived). */
  | { kind: "documents"; types: string[]; confirm?: true }
  | { kind: "all_required" }
  /** Nothing to upload, but what was checked has to be written down. */
  | { kind: "note" }
  | { kind: "free" };

const RULES: Record<string, Rule> = {
  "PAN number format verified": { kind: "documents", types: [...ENTITY_PAN, ...PERSON_PAN] },
  // A document cannot show this, so a person still confirms it.
  "Aadhaar linked to mobile (OTP capable)": { kind: "documents", types: AADHAAR, confirm: true },
  "Entity name matches PAN records": { kind: "documents", types: [...ENTITY_PAN, ...CONSTITUTION] },
  "Address proof matches state of registration": { kind: "documents", types: ["address_proof"] },
  "No blacklist match on entity or directors": { kind: "note" },
  "No blacklist match on entity": { kind: "note" },
  "Address unit available at requested location": { kind: "free" },
  "All required documents approved": { kind: "all_required" },
  "CIN format verified (if existing company)": { kind: "documents", types: ["coi"] },
  "Director DIN status is active": { kind: "documents", types: ["director_din", "partner_dpin"], confirm: true },
  "Entity name matches MCA records": { kind: "documents", types: CONSTITUTION },
  "MOA/AOA consistent with registration purpose": { kind: "documents", types: ["moa", "aoa"] },
  "Board resolution authorizes address change": { kind: "documents", types: AUTHORITY },
  "Board resolution authorizes branch setup": { kind: "documents", types: AUTHORITY },
  "Main office GST certificate verified": { kind: "documents", types: ["gst_certificate"] },
  "Authorized signatory identity verified": { kind: "documents", types: ["authorized_signatory_id", "karta_pan"] },
  "Identity documents verified": { kind: "documents", types: [...ENTITY_PAN, ...PERSON_PAN, ...AADHAAR, "authorized_signatory_id"] },
  "Entity type and purpose consistent": { kind: "documents", types: CONSTITUTION },
};

export interface EvidenceDocument {
  document_type: string;
  label: string;
  is_required: boolean;
  status: string;
}

export interface CheckRequirement {
  /** Labels still to be uploaded and approved before this check can pass. */
  missing: string[];
  /** Labels the check is judged against. */
  needs: string[];
  needsNote: boolean;
  /**
   * auto: passes when its documents are approved. confirm: a person confirms
   * after that. note and free: no document. derived: restates the document list.
   */
  mode: "auto" | "confirm" | "note" | "free" | "derived";
}

export interface CaseCheckWithRequirement {
  id: string;
  check_name: string;
  status: string;
  requirement?: CheckRequirement;
}

const settled = (d: EvidenceDocument) => d.status === "approved" || d.status === "waived";

export function requiredDocumentsSettled(documents: EvidenceDocument[]): boolean {
  return documents.filter((d) => d.is_required).every(settled);
}

export function checkRequirement(checkName: string, documents: EvidenceDocument[]): CheckRequirement {
  const rule = RULES[checkName] ?? { kind: "note" as const };
  if (rule.kind === "free") return { missing: [], needs: [], needsNote: false, mode: "free" };
  if (rule.kind === "note") return { missing: [], needs: [], needsNote: true, mode: "note" };
  const slots = rule.kind === "all_required"
    ? documents.filter((d) => d.is_required)
    : documents.filter((d) => rule.types.includes(d.document_type));
  // A case whose list has no such slot (an older case, or an entity type
  // without one) can't be blocked on it, but has to say what was relied on.
  if (!slots.length) return { missing: [], needs: [], needsNote: true, mode: "note" };
  const mode = rule.kind === "all_required" ? "derived" : rule.confirm ? "confirm" : "auto";
  return { missing: slots.filter((d) => !settled(d)).map((d) => d.label), needs: slots.map((d) => d.label), needsNote: false, mode };
}

/** Why this result can't be recorded, or null when it can. Failing is always allowed. */
export function complianceUpdateError(args: {
  status: string;
  checkName: string;
  documents: EvidenceDocument[];
  note: string | null | undefined;
  role: string | null | undefined;
}): string | null {
  const noted = (args.note ?? "").trim().length >= COMPLIANCE_NOTE_MIN;
  if (args.status === "waived") {
    if (!args.role || !(COMPLIANCE_WAIVE_ROLES as readonly string[]).includes(args.role)) {
      return "Only an admin or manager can waive a compliance check.";
    }
    return noted ? null : `Give the reason for waiving (at least ${COMPLIANCE_NOTE_MIN} characters).`;
  }
  if (args.status !== "passed") return null;
  const requirement = checkRequirement(args.checkName, args.documents);
  if (requirement.missing.length) {
    return `Upload and approve before passing: ${requirement.missing.join(", ")}.`;
  }
  if (requirement.needsNote && !noted) {
    return `Note what was checked (at least ${COMPLIANCE_NOTE_MIN} characters).`;
  }
  return null;
}
