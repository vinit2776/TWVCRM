import { describe, it, expect } from "vitest";
import { agreementFixes } from "@/lib/agreement-fixes";
import { agreementAddressGate, ADDRESS_STALE_REASON } from "@/lib/agreement-address-gate";
import { CHOOSE_PRINT_FORMAT } from "@/lib/agreement-dates";
import { ESTAMP_MISSING } from "@/lib/estamp-certificate";
import { specialClauseGate } from "@/lib/special-clause/gate";
import { NO_INVOICE_NUMBER } from "@/lib/agreement-signing-gate";

const targets = (message: string | null) => agreementFixes(message).map((f) => f.target);

describe("agreementFixes", () => {
  it.each(["", "12 MG Road, Pune", "12 MG Road, Pune 411001 \u0915"])("sends the address problem for %j to the address", (address) => {
    expect(targets(agreementAddressGate(address).reason)).toEqual(["address"]);
  });
  it("leaves a changed address to the Regenerate button", () => {
    expect(targets(ADDRESS_STALE_REASON)).toEqual([]);
  });
  it.each(["pending_approval", "changes_requested", "rejected"])("sends a blocking special clause (%s) to the clause", (status) => {
    const { blocked, reason } = specialClauseGate(status);
    if (blocked) expect(targets(reason)).toEqual(["clause"]);
  });
  it("covers the print, invoice and paperwork gates", () => {
    expect(targets(CHOOSE_PRINT_FORMAT)).toEqual(["printing"]);
    expect(targets(ESTAMP_MISSING)).toEqual(["printing"]);
    expect(targets(NO_INVOICE_NUMBER)).toEqual(["billing"]);
    expect(targets("Before stamping: 2 required documents not approved and 1 compliance check not passed. See the KYC and Compliance tabs."))
      .toEqual(["documents", "compliance"]);
  });
  it("offers nothing for other errors", () => {
    expect(targets("Send failed")).toEqual([]);
    expect(targets(null)).toEqual([]);
  });
});
