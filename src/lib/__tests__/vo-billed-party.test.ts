import { describe, expect, it } from "vitest";
import { billedPartyForStatement, clientPartyKey, type BilledPartyCase } from "../vo-billed-party";

const agg = { id: "A1", name: "Agg", billing_method: "postpaid", primary_email: "pay@agg.in", gst_number: "27AAAAA0000A1Z5" };
const c = (o: Partial<BilledPartyCase> = {}): BilledPartyCase => ({
  id: "C1", client_name: "Asha", client_company_name: "Asha Pvt Ltd", client_email: "Asha@X.com", client_gst_number: "29BBBBB1111B1Z5",
  aggregator_id: null, bill_to: null, aggregator: null, ...o,
});
const st = { statement_type: "vo_case", case_id: "C1" };

describe("billedPartyForStatement", () => {
  it("postpaid aggregator case bills the aggregator whatever bill_to says", () => {
    const p = billedPartyForStatement(st, c({ aggregator_id: "A1", aggregator: agg, bill_to: "client" }));
    expect(p).toMatchObject({ key: "agg:A1", kind: "aggregator", heldReason: null });
  });
  it("prepaid bill_to decides, each way", () => {
    const prepaid = { ...agg, billing_method: "prepaid" };
    expect(billedPartyForStatement(st, c({ aggregator_id: "A1", aggregator: prepaid, bill_to: "aggregator" })).key).toBe("agg:A1");
    expect(billedPartyForStatement(st, c({ aggregator_id: "A1", aggregator: prepaid, bill_to: "client" })).kind).toBe("client");
  });
  it("prepaid with no bill_to is held", () => {
    const p = billedPartyForStatement(st, c({ aggregator_id: "A1", aggregator: { ...agg, billing_method: "prepaid" } }));
    expect(p.key).toBeNull();
    expect(p.heldReason).toMatch(/bill_to/);
  });
  it("direct clients: same email and GSTIN group, same email different company do not", () => {
    const a = billedPartyForStatement(st, c());
    const same = billedPartyForStatement(st, c({ id: "C2", client_email: "asha@x.com" }));
    const other = billedPartyForStatement(st, c({ id: "C3", client_gst_number: "07CCCCC2222C1Z5" }));
    expect(same.key).toBe(a.key);
    expect(other.key).not.toBe(a.key);
  });
  it("falls back to the company name when there is no GSTIN", () => {
    expect(clientPartyKey({ email: "a@x.com", gstin: null, name: " Asha Pvt ", caseId: "C1" })).toBe("client:a@x.com|asha pvt");
  });
  it("a client with no email is keyed by case", () => {
    expect(billedPartyForStatement(st, c({ client_email: null })).key).toBe("case:C1");
  });
  it("legacy consolidated statement belongs to its aggregator", () => {
    const p = billedPartyForStatement({ statement_type: "vo_aggregator_consolidated", aggregator_id: "A1" }, null, { id: "A1", name: "Agg", primary_email: "pay@agg.in" });
    expect(p).toMatchObject({ key: "agg:A1", kind: "aggregator", email: "pay@agg.in" });
  });
  it("a statement tied to nothing is held", () => {
    expect(billedPartyForStatement({ statement_type: "vo_case" }, null).heldReason).toBeTruthy();
  });
  it("holds an invoice whose GSTIN no longer matches the party", () => {
    const p = billedPartyForStatement({ ...st, buyer_gstin: "27AAAAA0000A1Z5" }, c());
    expect(p.heldReason).toMatch(/different GSTIN/);
    expect(billedPartyForStatement({ ...st, buyer_gstin: "29bbbbb1111b1z5" }, c()).heldReason).toBeNull();
  });
});
