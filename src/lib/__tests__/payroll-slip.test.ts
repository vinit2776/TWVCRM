import { describe, it, expect } from "vitest";
import { computeSlip } from "@/lib/payroll";

type Input = Parameters<typeof computeSlip>[0];

const input = (daysPresent: number): Input => ({
  employee: { id: "e1", full_name: "Test", department: null, designation: null },
  salaryDef: {
    basic: 26000, hra: 0, da: 0, special_allowance: 0, mobile_reimbursement: 0,
    other_reimbursements: 0, tds_applicable: false, tds_monthly_amount: 0,
    pf_applicable: false, esi_applicable: false,
  } as Input["salaryDef"],
  workingDays: 26,
  daysPresent,
  clDays: 0,
  slDays: 0,
  ltaThisMonth: 0,
  otherDeductions: 0,
});

describe("computeSlip loss of pay", () => {
  it("takes one unpaid day off once", () => {
    const slip = computeSlip(input(25));
    expect(slip.lop_deduction).toBe(1000);
    expect(slip.gross_payable).toBe(25000);
    expect(slip.net_payable).toBe(25000 - slip.pt_deduction);
  });

  it("keeps gross minus deductions equal to net", () => {
    const slip = computeSlip(input(20));
    expect(slip.net_payable).toBe(slip.gross_payable - slip.total_deductions);
  });
});
