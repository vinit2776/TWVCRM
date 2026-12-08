import { z } from "zod";
import { billEditLockReason, type BillEditState } from "@/lib/procurement/bill-edit-rules";
import {
  BILL_DEDUCTION_KINDS,
  BILL_DEDUCTION_REASONS,
  type BillDeductionKind,
  type BillDeductionStatus,
} from "@/lib/constants";

/** A proof file already uploaded to storage (the vendor's credit note, or a photo/estimate). */
export const deductionFileSchema = z.object({
  file_url: z.string().url(),
  file_name: z.string().trim().min(1).max(255),
  file_role: z.enum(["credit_note", "proof"]).default("proof"),
});

/** What the uploader (or approver) sends to claim a deduction. Cross-field rules live in validateNewDeduction. */
export const newDeductionSchema = z.object({
  kind: z.enum(BILL_DEDUCTION_KINDS),
  reason: z.enum(BILL_DEDUCTION_REASONS),
  description: z.string().trim().min(5, "Say what happened (a few words at least).").max(1000),
  claimed_amount: z.number().positive("Enter the deduction amount (more than zero)."),
  claimed_gst: z.number().min(0).default(0),
  credit_note_number: z.string().trim().max(60).nullish(),
  credit_note_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  files: z.array(deductionFileSchema).max(10).default([]),
});
export type NewDeductionPayload = z.infer<typeof newDeductionSchema>;

/**
 * Vendor bill deductions: discounts, credit notes and damage recoveries that
 * PERMANENTLY lower what we owe on a bill (migration 00757).
 *
 *   net payable = bill total − Σ (accepted amount + accepted GST) of accepted deductions
 *
 * Not to be confused with `vendor_bills.approved_amount`, which is a payment hold
 * and leaves the debt unchanged. Pure functions only — routes and screens call these.
 */

/** A decision that changes or rejects a claim must say why. */
export const DEDUCTION_NOTE_MIN_LENGTH = 10;

const round2 = (n: number) => Math.round(n * 100) / 100;
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export interface DeductionLike {
  kind: BillDeductionKind;
  status: BillDeductionStatus;
  claimed_amount: number;
  claimed_gst: number;
  accepted_amount: number | null;
  accepted_gst: number | null;
  /** The vendor's own credit note has been attached as a file. */
  hasCreditNoteFile?: boolean;
}

/** Amount plus GST. */
export function deductionGross(amount: number | null | undefined, gst: number | null | undefined): number {
  return round2(Number(amount ?? 0) + Number(gst ?? 0));
}

/** What the vendor's deduction is worth on a bill: only accepted ones count. */
export function acceptedDeductionTotal(rows: DeductionLike[]): number {
  return round2(
    rows.filter((r) => r.status === "accepted").reduce((s, r) => s + deductionGross(r.accepted_amount, r.accepted_gst), 0),
  );
}

/** Claimed but not yet decided — shown to the approver as "if all accepted". */
export function claimedDeductionTotal(rows: DeductionLike[]): number {
  return round2(
    rows.filter((r) => r.status === "claimed").reduce((s, r) => s + deductionGross(r.claimed_amount, r.claimed_gst), 0),
  );
}

export function openDeductionCount(rows: DeductionLike[]): number {
  return rows.filter((r) => r.status === "claimed").length;
}

/**
 * What the vendor is owed on a bill before deductions. `vendor_bills.total_amount` is the
 * amount BEFORE GST; GST sits in `gst_amount` and Accounts pays the two together. Pass this
 * (not total_amount alone) as `billTotal` to the net-payable helpers.
 */
export function billGrossPayable(totalAmount: number | string, gstAmount: number | string | null | undefined): number {
  return round2(Number(totalAmount) + Number(gstAmount ?? 0));
}

/** What goes into `vendor_bills.deduction_amount` / `deduction_gst` when a bill is approved. */
export function deductionSnapshot(rows: DeductionLike[]): { deduction_amount: number; deduction_gst: number } {
  const accepted = rows.filter((r) => r.status === "accepted");
  return {
    deduction_amount: round2(accepted.reduce((s, r) => s + Number(r.accepted_amount ?? 0), 0)),
    deduction_gst: round2(accepted.reduce((s, r) => s + Number(r.accepted_gst ?? 0), 0)),
  };
}

export interface PayableCeilingInput {
  approved_amount?: number | string | null;
  total_amount: number | string;
  gst_amount?: number | string | null;
  deduction_amount?: number | string | null;
  deduction_gst?: number | string | null;
}

/**
 * What a bill can be paid up to: approved base (or the invoice total) plus GST, less the
 * accepted deductions snapshotted at approval. Mirrors the database function
 * `vendor_bill_payable_ceiling` (migration 00759); keep the two in step. Pass `gstOverride`
 * when the GST is being changed in the same step (batch payment).
 */
export function billPayableCeiling(b: PayableCeilingInput, gstOverride?: number | null): number {
  const base = Number(b.approved_amount ?? b.total_amount);
  const gst = gstOverride != null ? Number(gstOverride) : Number(b.gst_amount ?? 0);
  return Math.max(0, round2(base + gst - Number(b.deduction_amount ?? 0) - Number(b.deduction_gst ?? 0)));
}

/** What Accounts pays: the bill total less accepted deductions. Never negative. */
export function netPayable(billTotal: number, rows: DeductionLike[]): number {
  return Math.max(0, round2(Number(billTotal) - acceptedDeductionTotal(rows)));
}

/** What the approver would be approving if every claim were accepted as claimed. */
export function netPayableIfAllAccepted(billTotal: number, rows: DeductionLike[]): number {
  return Math.max(0, round2(Number(billTotal) - acceptedDeductionTotal(rows) - claimedDeductionTotal(rows)));
}

/** The bill can't be approved while a claim is undecided, so none slips through unseen. */
export function deductionsBlockApproval(rows: DeductionLike[]): string | null {
  const open = openDeductionCount(rows);
  if (open === 0) return null;
  return `${open} deduction${open === 1 ? " is" : "s are"} waiting for a decision. Accept, change or reject ${open === 1 ? "it" : "each"} before approving the bill.`;
}

/**
 * Accepted but the vendor's credit note is not attached yet. A visible flag only —
 * it never blocks approval or payment, and clears once the note is attached.
 */
export function creditNoteAwaited(row: DeductionLike): boolean {
  return row.status === "accepted" && !row.hasCreditNoteFile;
}

/** GST to prefill on a deduction: a damage recovery is not a supply, so none. */
export function defaultDeductionGst(kind: BillDeductionKind, amount: number, gstRatePercent: number): number {
  if (kind === "damage_recovery") return 0;
  const rate = Number.isFinite(gstRatePercent) && gstRatePercent > 0 ? gstRatePercent : 0;
  return round2((Number(amount) * rate) / 100);
}

export interface NewDeductionInput {
  kind: BillDeductionKind;
  amount: number;
  gst: number;
  description: string;
}

/** Why a new claim can't be saved, or null when it can. */
export function validateNewDeduction(input: NewDeductionInput): string | null {
  if (!Number.isFinite(input.amount) || input.amount <= 0) return "Enter the deduction amount (more than zero).";
  if (!Number.isFinite(input.gst) || input.gst < 0) return "GST can't be negative.";
  if (input.kind === "damage_recovery" && input.gst > 0) {
    return "A damage recovery isn't a supply, so it carries no GST. Set GST to 0.";
  }
  if (input.description.trim().length < 5) return "Say what happened (a few words at least).";
  return null;
}

export type DeductionDecision =
  | { decision: "reject"; note: string }
  | { decision: "accept"; acceptedAmount: number; acceptedGst: number; note?: string };

/** Why an approver's decision on a claim can't be saved, or null when it can. */
export function validateDecision(
  claim: Pick<DeductionLike, "claimed_amount" | "claimed_gst" | "kind">,
  d: DeductionDecision,
): string | null {
  if (d.decision === "reject") {
    return (d.note ?? "").trim().length >= DEDUCTION_NOTE_MIN_LENGTH
      ? null
      : `Say why you are rejecting it (at least ${DEDUCTION_NOTE_MIN_LENGTH} characters).`;
  }
  if (!Number.isFinite(d.acceptedAmount) || d.acceptedAmount <= 0) return "The accepted amount must be more than zero. To refuse it, reject the deduction.";
  if (round2(d.acceptedAmount) > round2(claim.claimed_amount)) {
    return `You can't accept more than was claimed (${inr(Number(claim.claimed_amount))}).`;
  }
  if (!Number.isFinite(d.acceptedGst) || d.acceptedGst < 0) return "GST can't be negative.";
  if (round2(d.acceptedGst) > round2(claim.claimed_gst)) {
    return `You can't accept more GST than was claimed (${inr(Number(claim.claimed_gst))}).`;
  }
  if (claim.kind === "damage_recovery" && d.acceptedGst > 0) return "A damage recovery carries no GST.";
  const changed =
    round2(d.acceptedAmount) !== round2(claim.claimed_amount) || round2(d.acceptedGst) !== round2(claim.claimed_gst);
  if (changed && (d.note ?? "").trim().length < DEDUCTION_NOTE_MIN_LENGTH) {
    return `Say why the amount was changed (at least ${DEDUCTION_NOTE_MIN_LENGTH} characters).`;
  }
  return null;
}

/** Accepted deductions can never take more than the bill is worth. */
export function deductionsExceedBill(billTotal: number, rows: DeductionLike[], extraAccepted = 0): boolean {
  return round2(acceptedDeductionTotal(rows) + extraAccepted) > round2(Number(billTotal)) + 0.005;
}

/**
 * Why a deduction can't be added to this bill right now, or null when it can.
 * Open from upload until the first payment — same lock as correcting a bill —
 * including after approval (see approvalAfterDeductionAdded).
 */
export function deductionAddLockReason(state: BillEditState): string | null {
  return billEditLockReason(state);
}

/**
 * Adding a deduction to an already approved bill sends it back for approval, so the
 * approver sees it before anything is paid. Accepted deductions stay accepted; only
 * the new claim needs a decision.
 */
export function approvalAfterDeductionAdded(status: string): "keep" | "reset" {
  return status === "approved" ? "reset" : "keep";
}
