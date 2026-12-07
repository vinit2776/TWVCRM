import { describe, it, expect } from "vitest";
import { createCaseSchema } from "@/lib/validations";
import { intakeEndDate } from "@/lib/case-workflow";

const direct = {
  case_source: "direct", purpose: "gst_registration", client_name: "Arjun Textiles",
  client_entity_type: "llp", rate: 12000, tenure_months: 11,
} as const;

describe("case term", () => {
  it("must be chosen, not defaulted to 12 months", () => {
    const { tenure_months: _omit, ...noTerm } = direct;
    void _omit;
    const r = createCaseSchema.safeParse({ ...noTerm, billing_mode: "proforma_first" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.find((i) => i.path[0] === "tenure_months")).toBeTruthy();
  });
  it("takes extra days up to 30", () => {
    expect(createCaseSchema.safeParse({ ...direct, billing_mode: "proforma_first", tenure_extra_days: 29 }).success).toBe(true);
    expect(createCaseSchema.safeParse({ ...direct, billing_mode: "proforma_first", tenure_extra_days: 31 }).success).toBe(false);
  });
});

describe("direct case invoice type", () => {
  it("must be chosen", () => {
    const r = createCaseSchema.safeParse(direct);
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.find((i) => i.path[0] === "billing_mode")?.message).toBe("Choose an invoice type");
    }
  });

  it.each(["proforma_first", "gst_direct"] as const)("keeps an explicit %s", (mode) => {
    const r = createCaseSchema.safeParse({ ...direct, billing_mode: mode });
    expect(r.success && r.data.billing_mode).toBe(mode);
  });

  it("is not required for an aggregator case", () => {
    const r = createCaseSchema.safeParse({
      ...direct, case_source: "aggregator", aggregator_id: "3f0c4daf-9ecd-4cc2-b863-99396b9008f4",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.billing_mode).toBeUndefined();
  });
});

describe("case entity type", () => {
  it.each([undefined, ""])("must be chosen, not %s", (value) => {
    const r = createCaseSchema.safeParse({ ...direct, billing_mode: "gst_direct", client_entity_type: value });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.find((i) => i.path[0] === "client_entity_type")?.message).toBe("Select the entity type");
    }
  });
});

describe("intakeEndDate", () => {
  it("derives the term end from a parsed start date", () => {
    expect(intakeEndDate("2027-01-01", 12)).toBe("2027-12-31");
  });

  it.each([undefined, "", "15/01/2027", "next month", "2027-13-45"])("leaves %s without an expiry", (start) => {
    expect(intakeEndDate(start, 12)).toBeNull();
  });
});
