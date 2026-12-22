import { describe, it, expect } from "vitest";
import {
  acceptedDeductionTotal,
  approvalAfterDeductionAdded,
  billGrossPayable,
  billPayableCeiling,
  deductionSnapshot,
  newDeductionSchema,
  claimedDeductionTotal,
  creditNoteAwaited,
  deductionAddLockReason,
  deductionsBlockApproval,
  deductionsExceedBill,
  defaultDeductionGst,
  netPayable,
  netPayableIfAllAccepted,
  validateDecision,
  validateNewDeduction,
  type DeductionLike,
} from "@/lib/procurement/bill-deductions";

const row = (o: Partial<DeductionLike> = {}): DeductionLike => ({
  kind: "credit_note",
  status: "claimed",
  claimed_amount: 18000,
  claimed_gst: 3240,
  accepted_amount: null,
  accepted_gst: null,
  ...o,
});
const accepted = (amount: number, gst: number, o: Partial<DeductionLike> = {}) =>
  row({ status: "accepted", accepted_amount: amount, accepted_gst: gst, ...o });

describe("net payable", () => {
  it("is the bill total when nothing is accepted (claims and rejections don't count)", () => {
    const rows = [row(), row({ status: "rejected" }), row({ status: "withdrawn" })];
    expect(acceptedDeductionTotal(rows)).toBe(0);
    expect(netPayable(139240, rows)).toBe(139240);
  });

  it("takes accepted amount plus GST off the bill (mock scenario)", () => {
    const rows = [accepted(18000, 3240), accepted(3000, 0, { kind: "damage_recovery" })];
    expect(acceptedDeductionTotal(rows)).toBe(24240);
    expect(netPayable(139240, rows)).toBe(115000);
  });

  it("uses the accepted figure, not the claimed one, when the approver changed it", () => {
    const rows = [accepted(3000, 0, { kind: "damage_recovery", claimed_amount: 4500, claimed_gst: 0 })];
    expect(netPayable(139240, rows)).toBe(136240);
  });

  it("never goes below zero", () => {
    expect(netPayable(1000, [accepted(5000, 0)])).toBe(0);
  });

  it("shows what the approver would approve if every claim were accepted", () => {
    const rows = [accepted(18000, 3240), row({ kind: "damage_recovery", claimed_amount: 4500, claimed_gst: 0 })];
    expect(claimedDeductionTotal(rows)).toBe(4500);
    expect(netPayableIfAllAccepted(139240, rows)).toBe(113500);
  });

  it("avoids floating-point drift", () => {
    expect(netPayable(100, [accepted(0.1, 0.02), accepted(0.2, 0.04)])).toBe(99.64);
  });
});

describe("approval gating", () => {
  it("blocks approval while a claim is undecided, naming the count", () => {
    expect(deductionsBlockApproval([row()])).toMatch(/1 deduction is waiting/);
    expect(deductionsBlockApproval([row(), row()])).toMatch(/2 deductions are waiting/);
  });
  it("allows approval once every claim is decided or withdrawn", () => {
    expect(deductionsBlockApproval([accepted(1, 0), row({ status: "rejected" }), row({ status: "withdrawn" })])).toBeNull();
    expect(deductionsBlockApproval([])).toBeNull();
  });
});

describe("credit note awaited", () => {
  it("flags an accepted deduction with no credit note file, and clears when attached", () => {
    expect(creditNoteAwaited(accepted(1, 0))).toBe(true);
    expect(creditNoteAwaited(accepted(1, 0, { hasCreditNoteFile: true }))).toBe(false);
  });
  it("does not flag claims that are not accepted", () => {
    expect(creditNoteAwaited(row())).toBe(false);
    expect(creditNoteAwaited(row({ status: "rejected" }))).toBe(false);
  });
});

describe("GST default", () => {
  it("applies the bill's rate to credit notes and discounts", () => {
    expect(defaultDeductionGst("credit_note", 18000, 18)).toBe(3240);
    expect(defaultDeductionGst("discount", 1000, 12)).toBe(120);
  });
  it("is zero for a damage recovery or a bill with no GST", () => {
    expect(defaultDeductionGst("damage_recovery", 4500, 18)).toBe(0);
    expect(defaultDeductionGst("credit_note", 1000, 0)).toBe(0);
    expect(defaultDeductionGst("credit_note", 1000, NaN)).toBe(0);
  });
});

describe("validateNewDeduction", () => {
  const ok = { kind: "credit_note" as const, amount: 100, gst: 18, description: "Dented casing" };
  it("accepts a complete claim", () => expect(validateNewDeduction(ok)).toBeNull());
  it("needs a positive amount", () => {
    expect(validateNewDeduction({ ...ok, amount: 0 })).toMatch(/amount/);
    expect(validateNewDeduction({ ...ok, amount: NaN })).toMatch(/amount/);
  });
  it("refuses GST on a damage recovery", () => {
    expect(validateNewDeduction({ ...ok, kind: "damage_recovery" })).toMatch(/no GST/);
    expect(validateNewDeduction({ ...ok, kind: "damage_recovery", gst: 0 })).toBeNull();
  });
  it("needs a description", () => expect(validateNewDeduction({ ...ok, description: "  ab " })).toMatch(/what happened/));
});

describe("validateDecision", () => {
  const claim = { kind: "credit_note" as const, claimed_amount: 18000, claimed_gst: 3240 };
  it("accepts as claimed with no note", () => {
    expect(validateDecision(claim, { decision: "accept", acceptedAmount: 18000, acceptedGst: 3240 })).toBeNull();
  });
  it("requires a note when the amount is changed", () => {
    expect(validateDecision(claim, { decision: "accept", acceptedAmount: 15000, acceptedGst: 2700 })).toMatch(/why the amount/);
    expect(
      validateDecision(claim, { decision: "accept", acceptedAmount: 15000, acceptedGst: 2700, note: "Only one casing is covered" }),
    ).toBeNull();
  });
  it("refuses accepting more than claimed, amount or GST", () => {
    expect(validateDecision(claim, { decision: "accept", acceptedAmount: 20000, acceptedGst: 3240, note: "x".repeat(12) })).toMatch(/more than was claimed/);
    expect(validateDecision(claim, { decision: "accept", acceptedAmount: 18000, acceptedGst: 4000, note: "x".repeat(12) })).toMatch(/more GST/);
  });
  it("refuses a zero acceptance and points to reject", () => {
    expect(validateDecision(claim, { decision: "accept", acceptedAmount: 0, acceptedGst: 0 })).toMatch(/reject/);
  });
  it("requires a reason to reject", () => {
    expect(validateDecision(claim, { decision: "reject", note: "no" })).toMatch(/why you are rejecting/);
    expect(validateDecision(claim, { decision: "reject", note: "Vendor disputes this and no proof" })).toBeNull();
  });
  it("keeps GST off an accepted damage recovery", () => {
    const rec = { kind: "damage_recovery" as const, claimed_amount: 4500, claimed_gst: 0 };
    expect(validateDecision(rec, { decision: "accept", acceptedAmount: 4500, acceptedGst: 100 })).not.toBeNull();
  });
});

describe("deductionsExceedBill", () => {
  it("catches accepted deductions beyond the bill, including the one being added", () => {
    expect(deductionsExceedBill(10000, [accepted(9000, 0)])).toBe(false);
    expect(deductionsExceedBill(10000, [accepted(9000, 0)], 2000)).toBe(true);
    expect(deductionsExceedBill(10000, [accepted(10000, 0)])).toBe(false);
  });
});

describe("adding to an existing bill", () => {
  const open = { approvalStatus: "approved", standingPaymentCount: 0, paymentStatus: "unpaid" };
  it("is allowed after approval until the first payment", () => {
    expect(deductionAddLockReason(open)).toBeNull();
    expect(deductionAddLockReason({ ...open, approvalStatus: "pending" })).toBeNull();
  });
  it("is locked once paid, signed for or withdrawn", () => {
    expect(deductionAddLockReason({ ...open, standingPaymentCount: 1 })).toMatch(/payment has been recorded/);
    expect(deductionAddLockReason({ ...open, chequeSigned: true })).toMatch(/cheque/);
    expect(deductionAddLockReason({ ...open, approvalStatus: "withdrawn" })).toMatch(/withdrawn/);
  });
  it("resets an approved bill to pending, and leaves other statuses alone", () => {
    expect(approvalAfterDeductionAdded("approved")).toBe("reset");
    expect(approvalAfterDeductionAdded("pending")).toBe("keep");
    expect(approvalAfterDeductionAdded("rejected")).toBe("keep");
  });
});

describe("bill gross payable", () => {
  it("adds GST to the pre-GST total, as Accounts pays them together", () => {
    expect(billGrossPayable(118000, 21240)).toBe(139240);
    expect(billGrossPayable("1000.10", "180.02")).toBe(1180.12);
  });
  it("treats missing GST as zero", () => {
    expect(billGrossPayable(500, null)).toBe(500);
    expect(billGrossPayable(500, undefined)).toBe(500);
  });
});

describe("newDeductionSchema", () => {
  const ok = { kind: "credit_note", reason: "defective_material", description: "Dented casing", claimed_amount: 18000, claimed_gst: 3240 };
  it("accepts a claim and defaults files to none", () => {
    const r = newDeductionSchema.safeParse(ok);
    expect(r.success && r.data.files).toEqual([]);
  });
  it("rejects unknown kinds, zero amounts and short descriptions", () => {
    expect(newDeductionSchema.safeParse({ ...ok, kind: "refund" }).success).toBe(false);
    expect(newDeductionSchema.safeParse({ ...ok, claimed_amount: 0 }).success).toBe(false);
    expect(newDeductionSchema.safeParse({ ...ok, description: "hi" }).success).toBe(false);
  });
  it("defaults a proof file's role and rejects a non-URL", () => {
    const r = newDeductionSchema.safeParse({ ...ok, files: [{ file_url: "https://x.test/a.jpg", file_name: "a.jpg" }] });
    expect(r.success && r.data.files[0].file_role).toBe("proof");
    expect(newDeductionSchema.safeParse({ ...ok, files: [{ file_url: "nope", file_name: "a" }] }).success).toBe(false);
  });
});

describe("payable ceiling", () => {
  const bill = { total_amount: 118000, gst_amount: 21240, approved_amount: 118000 };
  it("is approved base plus GST when nothing was accepted (unchanged for existing bills)", () => {
    expect(billPayableCeiling(bill)).toBe(139240);
    expect(billPayableCeiling({ ...bill, deduction_amount: 0, deduction_gst: 0 })).toBe(139240);
    expect(billPayableCeiling({ total_amount: 1000, gst_amount: null, approved_amount: null })).toBe(1000);
  });
  it("is lowered by accepted deductions, amount and GST (mock scenario)", () => {
    expect(billPayableCeiling({ ...bill, deduction_amount: 21000, deduction_gst: 3240 })).toBe(115000);
  });
  it("keeps a partial-approval hold separate from a deduction", () => {
    expect(billPayableCeiling({ ...bill, approved_amount: 100000, deduction_amount: 10000, deduction_gst: 0 })).toBe(111240);
  });
  it("uses a GST value entered in the same step, and never goes negative", () => {
    expect(billPayableCeiling({ ...bill, deduction_amount: 3000 }, 0)).toBe(115000);
    expect(billPayableCeiling({ total_amount: 100, deduction_amount: 500 })).toBe(0);
  });
  it("accepts numeric strings as Postgres returns them", () => {
    expect(billPayableCeiling({ total_amount: "118000.00", gst_amount: "21240.00", approved_amount: "118000.00", deduction_amount: "3000.00", deduction_gst: "0.00" })).toBe(136240);
  });
});

describe("deduction snapshot at approval", () => {
  it("sums only accepted deductions", () => {
    const rows = [accepted(18000, 3240), accepted(3000, 0, { kind: "damage_recovery" }), row({ status: "rejected" }), row({ status: "withdrawn" })];
    expect(deductionSnapshot(rows)).toEqual({ deduction_amount: 21000, deduction_gst: 3240 });
  });
  it("is zero with none", () => {
    expect(deductionSnapshot([])).toEqual({ deduction_amount: 0, deduction_gst: 0 });
  });
});
