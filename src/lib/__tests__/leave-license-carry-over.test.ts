import { describe, it, expect } from "vitest";
import { carryOverLeaveLicenseVariables } from "@/lib/leave-license-carry-over";
import { agreementAddressIsStale } from "@/lib/agreement-address-gate";

const fresh = {
  agreement_date: "20 Nov 2026",
  agreement_number: "",
  client_name: "Case Name",
  client_address: "New case address",
  location_address: "New office address",
  rate: 1000,
  nature_of_business: "To be provided",
};

describe("carryOverLeaveLicenseVariables", () => {
  it("returns the fresh variables for a first generation", () => {
    expect(carryOverLeaveLicenseVariables(fresh, null)).toEqual(fresh);
    expect(carryOverLeaveLicenseVariables(fresh, undefined)).toEqual(fresh);
  });

  it("keeps every typed value, including ones the case does not hold", () => {
    const out = carryOverLeaveLicenseVariables(fresh, {
      nature_of_business: "Trading of garments",
      witness_1_name: "Asha",
      estamp_value: 300,
    });
    expect(out.nature_of_business).toBe("Trading of garments");
    expect((out as Record<string, unknown>).witness_1_name).toBe("Asha");
    expect((out as Record<string, unknown>).estamp_value).toBe(300);
  });

  it("takes who the client is from the case, so a name or entity type change shows up", () => {
    const identity = {
      client_name: "Zafroon",
      client_company_name: "Zafroon Private Limited",
      client_entity_type: "pvt_ltd",
      entity_type_label: "Private Limited",
      client_gst_number: "33AAAAA0000A1Z5",
      client_pan_number: "AAAAA0000A",
      client_cin_number: "U00000TN2026PTC000000",
    };
    const out = carryOverLeaveLicenseVariables({ ...fresh, ...identity }, {
      client_name: "Old Name",
      client_company_name: "",
      client_entity_type: "individual",
      entity_type_label: "Individual",
      client_gst_number: "",
      client_pan_number: "OLDPA1234X",
      client_cin_number: "",
      nature_of_business: "Trading of garments",
    });
    expect(out).toMatchObject(identity);
    expect(out.nature_of_business).toBe("Trading of garments");
  });

  it("uses the case's blank over an old copy when the case cleared an identifier", () => {
    const out = carryOverLeaveLicenseVariables({ ...fresh, client_gst_number: "" }, { client_gst_number: "33OLD" });
    expect((out as Record<string, unknown>).client_gst_number).toBe("");
  });

  it("takes the commercial terms from the case, including a zero", () => {
    const terms = {
      rate: 1500,
      rate_formatted: "Rs. 1,500",
      tenure_months: 24,
      start_date: "2027-01-01",
      start_date_formatted: "1 January 2027",
      end_date: "2028-12-31T00:00:00.000Z",
      end_date_formatted: "31 December 2028",
      security_deposit: 0,
      security_deposit_formatted: "Rs. 0",
      renewal_escalation_percentage: 0,
    };
    const out = carryOverLeaveLicenseVariables({ ...fresh, ...terms }, {
      rate: 1000,
      rate_formatted: "Rs. 1,000",
      tenure_months: 12,
      start_date: "2026-12-01",
      start_date_formatted: "1 December 2026",
      end_date: "2027-11-30T00:00:00.000Z",
      end_date_formatted: "30 November 2027",
      security_deposit: 5000,
      security_deposit_formatted: "Rs. 5,000",
      renewal_escalation_percentage: 5,
    });
    expect(out).toMatchObject(terms);
  });

  it("does not carry the agreement date, number or reset markers", () => {
    const out = carryOverLeaveLicenseVariables(fresh, {
      agreement_date: "1 Jan 2026",
      agreement_number: "OLD-1",
      address_reset_at: "2026-11-01",
      address_reset_reason: "moved",
    }) as Record<string, unknown>;
    expect(out.agreement_date).toBe("20 Nov 2026");
    expect(out.agreement_number).toBe("");
    expect(out.address_reset_at).toBeUndefined();
    expect(out.address_reset_reason).toBeUndefined();
  });

  it("takes the address from the case when it moved since the last generation", () => {
    const out = carryOverLeaveLicenseVariables(fresh, {
      client_address: "Old address",
      location_address: "Old office",
      address_reset_at: "2026-11-01",
      nature_of_business: "Trading of garments",
    });
    expect(out.client_address).toBe("New case address");
    expect(out.location_address).toBe("New office address");
    expect(out.nature_of_business).toBe("Trading of garments");
  });

  // A draft generated before the address was entered used to stay locked for good.
  it.each(["To be provided", "", "Old address"])("replaces %j with the address now on the case", (client_address) => {
    const out = carryOverLeaveLicenseVariables(fresh, { client_address });
    expect(out.client_address).toBe("New case address");
    expect(agreementAddressIsStale("New case address", out.client_address)).toBe(false);
  });

  it("keeps a typed address only when the case has none", () => {
    const out = carryOverLeaveLicenseVariables({ ...fresh, client_address: "To be provided" }, { client_address: "Typed address" });
    expect(out.client_address).toBe("Typed address");
  });

  it("does not let a blank field hide what the case now holds", () => {
    const out = carryOverLeaveLicenseVariables({ ...fresh, client_pan_number: "ABCDE1234F" }, { client_pan_number: "" });
    expect(out.client_pan_number).toBe("ABCDE1234F");
  });
});
