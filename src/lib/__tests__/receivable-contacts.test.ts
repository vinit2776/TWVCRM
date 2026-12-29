import { describe, it, expect } from "vitest";
import { bestContact, buildContacts, whatsappUrl, type StoredContact } from "@/lib/receivable-contacts";

const lead = { id: "L1", first_name: "Asha", last_name: "Rao", company: "Sample", email: "asha@sample.example", phone: "9000000011" };

const stored = (o: Partial<StoredContact>): StoredContact => ({
  id: "c1", full_name: "Someone", contact_role: "general", is_active: true, ...o,
});

describe("buildContacts", () => {
  it("puts the finance contact ahead of the lead", () => {
    const list = buildContacts(lead, true, {
      leadContacts: [],
      contractContacts: [stored({ contract_id: "C1", full_name: "Fin", contact_role: "finance", mobile: "9000000012" })],
    });
    expect(list.map((c) => c.name)).toEqual(["Fin", "Asha Rao"]);
    expect(bestContact(list)?.name).toBe("Fin");
  });

  it("skips a contact without a number when choosing who to ring", () => {
    const list = buildContacts(lead, true, {
      leadContacts: [stored({ lead_id: "L1", full_name: "Fin", contact_role: "finance", email: "fin@sample.example" })],
      contractContacts: [],
    });
    expect(list[0].name).toBe("Fin");
    expect(bestContact(list)?.name).toBe("Asha Rao");
  });

  it("lists the same person once and drops inactive ones", () => {
    const same = { full_name: "Asha Rao", email: "ASHA@sample.example", mobile: "+91 90000 00011", contact_role: "primary" };
    const list = buildContacts(lead, true, {
      leadContacts: [stored({ lead_id: "L1", ...same }), stored({ id: "c2", lead_id: "L1", full_name: "Gone", is_active: false })],
      contractContacts: [],
    });
    expect(list).toHaveLength(1);
    expect(list[0].record).toEqual({ type: "lead", leadId: "L1" });
  });

  it("makes a stand-in customer read-only and names it by company", () => {
    const list = buildContacts({ id: "case-1", company: "VO Client", phone: "9000000031" }, false);
    expect(list).toEqual([expect.objectContaining({ name: "VO Client", record: null, source: "Customer record" })]);
  });

  it("is empty when there is nothing on file", () => {
    expect(buildContacts(undefined, false)).toEqual([]);
  });
});

describe("whatsappUrl", () => {
  it("adds the country code to a 10-digit number only", () => {
    expect(whatsappUrl("9000000011")).toBe("https://wa.me/919000000011");
    expect(whatsappUrl("+14155550123")).toBe("https://wa.me/14155550123");
  });
});
