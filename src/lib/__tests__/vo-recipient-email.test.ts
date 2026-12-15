import { describe, it, expect } from "vitest";
import { recipientEmail } from "@/lib/vo-recipient-email";

const partner = {
  bill_to: "aggregator",
  client_name: "End Client",
  client_email: "client@example.com",
  aggregator: { name: "Partner", primary_email: "", email_domain: "billing@partner.example" },
};

describe("recipientEmail", () => {
  it("offers an address typed into the domain field, without using it", () => {
    expect(recipientEmail(partner)).toEqual({ email: null, saveTo: "aggregator", suggestion: "billing@partner.example" });
  });
  it("does not offer a real domain", () => {
    expect(recipientEmail({ ...partner, aggregator: { name: "Partner", email_domain: "partner.example" } }).suggestion).toBeNull();
  });
  it("does not offer to change an address the billing profile sets", () => {
    const r = recipientEmail({ ...partner, billing_profile: { invoice_email: "accounts@partner.example" } });
    expect(r).toEqual({ email: "accounts@partner.example", saveTo: null, suggestion: null });
  });
  it("saves to the case when the client is billed", () => {
    expect(recipientEmail({ ...partner, bill_to: "client" })).toEqual({ email: "client@example.com", saveTo: "client", suggestion: null });
  });
});
