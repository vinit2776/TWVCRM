import { describe, expect, it } from "vitest";
import {
  applyCaseChanges, approvalBlockedReason, canApproveCaseAddendum, canAuthorCaseAddendum, canSealCaseAddendum, canWaiveCaseAddendumFee,
  feeGate, feeState, feeWithGst, snapshotClientFields, VO_ADDENDUM_WORDING,
} from "../case-addendum";
import { buildChangeOfNameText, type ChangeOfNameParams } from "../change-of-name";

const takeover: ChangeOfNameParams = {
  kind: "new_entity",
  newName: "Zafroon Private Limited", entityType: "pvt_ltd", gstin: "33AAAAA0000A1Z5", pan: "AAAAA0000A",
  cin: "U00000TN2026PTC000000", registeredAddress: "1 Test Road, Chennai", signatoryName: "A Director",
  signatoryDesignation: "Director", effectiveDate: "2027-01-01", depositCarriesOver: true,
  companyTakesEarlierDues: false, outgoingName: "Zafroon Traders", outgoingAddress: "2 Test Road", agreementDate: "2026-11-16", commencementDate: "2026-11-17",
  contractNumber: "TWV-CASE-0082", ...VO_ADDENDUM_WORDING, noDeposit: true,
};
const rename: ChangeOfNameParams = {
  ...takeover, kind: "same_entity", entityType: "partnership", newName: "Zafroon & Sons", gstin: "", pan: "", cin: "",
  signatoryName: "Zafroon", signatoryDesignation: "Partner",
};

const partnership = {
  client_name: "Zafroon", client_company_name: "Zafroon Traders", client_entity_type: "partnership",
  client_gst_number: "33BBBBB1111B1Z5", client_pan_number: "BBBBB1111B", client_cin_number: null,
  represented_by_name: "Zafroon", represented_by_designation: "Partner",
};

describe("roles", () => {
  it("lets a sales rep draft and approve on a case, but only admin seal and manager or admin waive", () => {
    expect(canAuthorCaseAddendum("sales_rep")).toBe(true);
    expect(canApproveCaseAddendum("sales_rep")).toBe(true);
    expect(canSealCaseAddendum("sales_rep")).toBe(false);
    expect(canSealCaseAddendum("admin")).toBe(true);
    expect(canWaiveCaseAddendumFee("sales_rep")).toBe(false);
    expect(canWaiveCaseAddendumFee("manager")).toBe(true);
    expect(canApproveCaseAddendum("accounts")).toBe(false);
  });
  it("lets an admin or a sales rep approve their own draft, but not a manager", () => {
    expect(approvalBlockedReason({ id: "u1", role: "sales_rep" }, "u1")).toBeNull();
    expect(approvalBlockedReason({ id: "u1", role: "manager" }, "u1")).toMatch(/own draft/);
    expect(approvalBlockedReason({ id: "u1", role: "admin" }, "u1")).toBeNull();
    expect(approvalBlockedReason({ id: "u2", role: "sales_rep" }, "u1")).toBeNull();
    expect(approvalBlockedReason({ id: "u2", role: "accounts" }, "u1")).toMatch(/Only a sales rep/);
  });
});

describe("fee", () => {
  it("adds 18% GST to the fee", () => {
    expect(feeWithGst(1000)).toBe(1180);
    expect(feeWithGst(0)).toBe(0);
  });
  it("walks the states from not raised to paid", () => {
    expect(feeState({ feeAmount: 0 })).toBe("none");
    expect(feeState({ feeAmount: 1000, feeWaivedAt: "2026-12-01" })).toBe("waived");
    expect(feeState({ feeAmount: 1000 })).toBe("not_raised");
    expect(feeState({ feeAmount: 1000, invoiceStatus: "sent" })).toBe("awaiting_payment");
    expect(feeState({ feeAmount: 1000, invoiceStatus: "sent", reported: true })).toBe("reported");
    expect(feeState({ feeAmount: 1000, invoiceStatus: "paid" })).toBe("paid");
    expect(feeState({ feeAmount: 1000, invoiceStatus: "cancelled" })).toBe("cancelled");
  });
  it("opens the gate only when accounts confirmed, waived, free or overridden", () => {
    expect(feeGate({ feeAmount: 1000, invoiceStatus: "paid" }).open).toBe(true);
    expect(feeGate({ feeAmount: 1000, feeWaivedAt: "x" }).open).toBe(true);
    expect(feeGate({ feeAmount: 0 }).open).toBe(true);
    expect(feeGate({ feeAmount: 1000, invoiceStatus: "sent", feeOverrideAt: "x" }).open).toBe(true);
    expect(feeGate({ feeAmount: 1000, invoiceStatus: "sent" }).open).toBe(false);
    expect(feeGate({ feeAmount: 1000, invoiceStatus: "sent", reported: true }).reason).toMatch(/not confirmed/);
    expect(feeGate({ feeAmount: 1000 }).reason).toMatch(/not been raised/);
  });
});

describe("applyCaseChanges", () => {
  it("renames a company: only the company name moves, the contact and the IDs stay", () => {
    const { next, rows } = applyCaseChanges(rename, partnership);
    expect(next.client_company_name).toBe("Zafroon & Sons");
    expect(next.client_name).toBe("Zafroon");
    expect(next.client_entity_type).toBe("partnership");
    expect(next.client_gst_number).toBe("33BBBBB1111B1Z5");
    expect(rows.map((r) => r.field)).toEqual(["client_company_name"]);
  });
  it("renames an individual: the client name moves", () => {
    const { next } = applyCaseChanges({ ...rename, newName: "Zafroon Khan" }, { ...partnership, client_company_name: null });
    expect(next.client_name).toBe("Zafroon Khan");
    expect(next.client_company_name).toBeNull();
  });
  it("converts a partnership to a Pvt Ltd: new type, name and IDs, signatory updated", () => {
    const { next, rows } = applyCaseChanges(takeover, partnership);
    expect(next.client_entity_type).toBe("pvt_ltd");
    expect(next.client_company_name).toBe("Zafroon Private Limited");
    expect(next.client_gst_number).toBe("33AAAAA0000A1Z5");
    expect(next.client_pan_number).toBe("AAAAA0000A");
    expect(next.client_cin_number).toBe("U00000TN2026PTC000000");
    expect(next.represented_by_name).toBe("A Director");
    expect(rows.map((r) => r.field)).toContain("client_entity_type");
  });
  it("clears the old party's GSTIN, PAN and CIN on a takeover when none were given for the new one", () => {
    const { next } = applyCaseChanges({ ...takeover, gstin: "", pan: "", cin: "" }, partnership);
    expect(next.client_gst_number).toBeNull();
    expect(next.client_pan_number).toBeNull();
  });
  it("a company becoming an individual puts the name in client_name and clears the company name", () => {
    const { next } = applyCaseChanges({ ...takeover, entityType: "individual", newName: "Zafroon Khan" }, partnership);
    expect(next.client_name).toBe("Zafroon Khan");
    expect(next.client_company_name).toBeNull();
  });
  it("never touches dates, rate, tenure or the address, which are not in the result", () => {
    const { next } = applyCaseChanges(takeover, partnership);
    expect(Object.keys(next).sort()).toEqual([
      "client_cin_number", "client_company_name", "client_entity_type", "client_gst_number", "client_name", "client_pan_number",
      "represented_by_designation", "represented_by_name",
    ]);
  });
  it("snapshots only the fields Apply may change", () => {
    expect(Object.keys(snapshotClientFields({ ...partnership, client_name: "Z" })).length).toBe(8);
  });
});

describe("wording for a Virtual Office case", () => {
  const text = buildChangeOfNameText(takeover, 1);
  it("names both agreements and the case, not a membership agreement or a contract", () => {
    expect(text).toContain("Virtual Office Agreement and Leave and License Agreement");
    expect(text).toContain("(Case TWV-CASE-0082)");
    expect(text).toContain(`(together, the "Agreement")`);
    expect(text).not.toContain("Membership Agreement");
    expect(text).not.toContain("Contract TWV");
  });
  it("says no seats, and says no deposit is held when there is none", () => {
    expect(text).toContain("The term and fees and all other commercial terms are unchanged");
    expect(text).not.toContain("seats");
    expect(text).toContain("No security deposit is held under the Agreement.");
    expect(buildChangeOfNameText(rename, 1)).not.toContain("security deposit");
  });
  it("keeps the deposit wording when a deposit is held", () => {
    expect(buildChangeOfNameText({ ...takeover, noDeposit: false }, 1)).toContain("The security deposit held under the Agreement is held for the Incoming Member");
    expect(buildChangeOfNameText({ ...rename, noDeposit: false }, 1)).toContain("the security deposit");
  });
});
