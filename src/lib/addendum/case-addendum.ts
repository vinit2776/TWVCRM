// Pure rules for a Virtual Office case addendum (change of name / entity type). No I/O, so the API routes, the case page and
// the unit tests share one definition. The wording itself comes from change-of-name.ts; this file adds what is specific to a case:
// who may act, the name change fee and what Apply writes to the case.

import type { ChangeOfNameParams } from "@/lib/addendum/change-of-name";

/** Drafting, editing, submitting, uploading the signed copy and withdrawing. */
export const CASE_ADDENDUM_AUTHOR_ROLES = ["admin", "manager", "sales_rep"] as const;
/** On a Virtual Office case a sales rep may approve too (owner decision, unlike a coworking contract's addendum). */
export const CASE_ADDENDUM_APPROVER_ROLES = ["admin", "manager", "sales_rep"] as const;
/** Waiving the fee gives away money: manager or admin. */
export const CASE_ADDENDUM_FEE_WAIVER_ROLES = ["admin", "manager"] as const;
/** Stamping and applying touch TWV's seal and the case's client details: admin only. */
export const CASE_ADDENDUM_SEAL_ROLES = ["admin"] as const;

const inRoles = (roles: readonly string[], role: string | null | undefined) => !!role && roles.includes(role);
export const canAuthorCaseAddendum = (role: string | null | undefined) => inRoles(CASE_ADDENDUM_AUTHOR_ROLES, role);
export const canApproveCaseAddendum = (role: string | null | undefined) => inRoles(CASE_ADDENDUM_APPROVER_ROLES, role);
export const canWaiveCaseAddendumFee = (role: string | null | undefined) => inRoles(CASE_ADDENDUM_FEE_WAIVER_ROLES, role);
export const canSealCaseAddendum = (role: string | null | undefined) => inRoles(CASE_ADDENDUM_SEAL_ROLES, role);

/** Roles that may approve a draft they wrote themselves. A sales rep may, for now (owner decision); a manager may not yet. */
export const CASE_ADDENDUM_SELF_APPROVE_ROLES = ["admin", "sales_rep"] as const;

/** Reason someone may not approve this draft, or null. Another person approves, except the roles allowed to approve their own. */
export function approvalBlockedReason(actor: { id: string; role: string | null | undefined }, createdBy: string | null | undefined): string | null {
  if (!canApproveCaseAddendum(actor.role)) return "Only a sales rep, manager or admin can approve";
  if (createdBy && createdBy === actor.id && !inRoles(CASE_ADDENDUM_SELF_APPROVE_ROLES, actor.role)) {
    return "You cannot approve your own draft. Ask a sales rep, another manager or an admin.";
  }
  return null;
}

/** Prefilled fee, before GST. The person drafting can change it. */
export const CASE_ADDENDUM_FEE_DEFAULT = 1000;
export const CASE_ADDENDUM_FEE_GST_PERCENT = 18;
export const FEE_REASON_MIN = 10;

export function feeWithGst(fee: number): number {
  const subtotal = Math.round(fee * 100) / 100;
  const tax = Math.round(subtotal * CASE_ADDENDUM_FEE_GST_PERCENT) / 100;
  return Math.round((subtotal + tax) * 100) / 100;
}

export interface FeeFacts {
  feeAmount: number;
  feeWaivedAt?: string | null;
  feeOverrideAt?: string | null;
  /** proforma_invoices.status of the fee invoice, or null when none has been raised. */
  invoiceStatus?: string | null;
  /** A payment has been reported to accounts and is not confirmed yet. */
  reported?: boolean;
}

export type FeeState = "none" | "waived" | "not_raised" | "awaiting_payment" | "reported" | "paid" | "cancelled";

export function feeState(f: FeeFacts): FeeState {
  if (!(f.feeAmount > 0)) return "none";
  if (f.feeWaivedAt) return "waived";
  if (f.invoiceStatus === "paid") return "paid";
  if (!f.invoiceStatus) return "not_raised";
  if (f.invoiceStatus === "cancelled") return "cancelled";
  return f.reported ? "reported" : "awaiting_payment";
}

export const FEE_STATE_LABELS: Record<FeeState, string> = {
  none: "No fee",
  waived: "Fee waived",
  not_raised: "Fee not raised yet",
  awaiting_payment: "Fee invoice raised, not paid",
  reported: "Payment reported, accounts to confirm",
  paid: "Fee confirmed by accounts",
  cancelled: "Fee invoice cancelled",
};

/** Apply is held until accounts has confirmed the fee, it is waived, there is none, or an admin overrides with a reason. */
export function feeGate(f: FeeFacts): { open: boolean; reason: string | null } {
  const s = feeState(f);
  if (s === "none" || s === "waived" || s === "paid" || f.feeOverrideAt) return { open: true, reason: null };
  if (s === "reported") return { open: false, reason: "Accounts has not confirmed the name change fee yet." };
  if (s === "not_raised") return { open: false, reason: "The name change fee has not been raised yet." };
  return { open: false, reason: "The name change fee has not been paid. Send the customer the link, or report their payment to accounts." };
}

/** The client details Apply can change, as they sit on the case. */
export interface CaseClientFields {
  client_name?: string | null;
  client_company_name?: string | null;
  client_entity_type?: string | null;
  client_gst_number?: string | null;
  client_pan_number?: string | null;
  client_cin_number?: string | null;
  represented_by_name?: string | null;
  represented_by_designation?: string | null;
}

export const CASE_FIELD_LABELS: Record<keyof CaseClientFields, string> = {
  client_name: "Client name",
  client_company_name: "Company name",
  client_entity_type: "Entity type",
  client_gst_number: "GSTIN",
  client_pan_number: "PAN",
  client_cin_number: "CIN / registration no.",
  represented_by_name: "Signatory",
  represented_by_designation: "Signatory's designation",
};

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

/**
 * What changes on the case when the addendum is applied. Dates, tenure, rate and the address are never touched: the address
 * has its own reset flow, and the term and commercials stay as signed. A takeover (a different legal person) clears the GSTIN,
 * PAN and CIN that were not given for the new party, because the old ones belong to the old party.
 */
export function applyCaseChanges(p: ChangeOfNameParams, c: CaseClientFields) {
  const newName = p.newName.trim();
  const takeover = p.kind === "new_entity";
  const hasCompanyName = !!clean(c.client_company_name);
  // Where the party's name lives: a company in the company field, an individual in the client name.
  const nameIsCompany = takeover ? p.entityType !== "individual" : hasCompanyName;

  const next: Required<{ [K in keyof CaseClientFields]: string | null }> = {
    client_name: nameIsCompany ? (clean(c.client_name)) : newName,
    client_company_name: nameIsCompany ? newName : (takeover ? null : clean(c.client_company_name)),
    client_entity_type: takeover ? (clean(p.entityType) ?? clean(c.client_entity_type)) : clean(c.client_entity_type),
    client_gst_number: clean(p.gstin) ? p.gstin.trim().toUpperCase() : takeover ? null : clean(c.client_gst_number),
    client_pan_number: clean(p.pan) ? p.pan.trim().toUpperCase() : takeover ? null : clean(c.client_pan_number),
    client_cin_number: clean(p.cin) ? p.cin.trim().toUpperCase() : takeover ? null : clean(c.client_cin_number),
    represented_by_name: clean(p.signatoryName) ?? clean(c.represented_by_name),
    represented_by_designation: clean(p.signatoryDesignation) ?? clean(c.represented_by_designation),
  };

  const rows = (Object.keys(next) as (keyof CaseClientFields)[])
    .map((k) => ({ field: k, label: CASE_FIELD_LABELS[k], before: clean(c[k]), after: next[k] }))
    .filter((r) => r.before !== r.after);
  return { next, rows };
}

/** The case's current values for the fields Apply may change, for the history kept with the addendum. */
export function snapshotClientFields(c: CaseClientFields): CaseClientFields {
  return {
    client_name: c.client_name ?? null,
    client_company_name: c.client_company_name ?? null,
    client_entity_type: c.client_entity_type ?? null,
    client_gst_number: c.client_gst_number ?? null,
    client_pan_number: c.client_pan_number ?? null,
    client_cin_number: c.client_cin_number ?? null,
    represented_by_name: c.represented_by_name ?? null,
    represented_by_designation: c.represented_by_designation ?? null,
  };
}

/** Wording facts that are true of every Virtual Office case. */
export const VO_ADDENDUM_WORDING = {
  agreementName: "Virtual Office Agreement and Leave and License Agreement",
  referenceLabel: "Case",
  unchangedTerms: "term and fees",
} as const;

/** The line at the top right of the addendum PDF. */
export const vOSubject = (caseNumber: string) => `To the Virtual Office Agreement and Leave and License Agreement, Case ${caseNumber}`;

/** Case statuses that can no longer take an addendum: a lapsed case has ended, and a renewed one is carried on by its successor case. */
export const CLOSED_CASE_STATUSES = ["lapsed", "renewed"] as const;

/** Reference printed on the addendum: "TWV-CASE-0082/ADD-1". */
export const caseAddendumReference = (caseNumber: string, n: number) => `${caseNumber}/ADD-${n}`;
