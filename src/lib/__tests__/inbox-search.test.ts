import { describe, expect, it } from "vitest";
import { depositHit, inboxMatches } from "@/lib/inbox-search";
import type { DepositInboxRow } from "@/types";

describe("inboxMatches", () => {
  it("matches any field, whatever the case", () => {
    expect(inboxMatches([null, "Rajesh Prasath"], "prasath")).toBe(true);
    expect(inboxMatches(["Kultura"], "acko")).toBe(false);
  });
  it("matches a phone number however it was typed", () => {
    expect(inboxMatches(["+91 98765-43210"], "9876543210")).toBe(true);
  });
});

describe("depositHit", () => {
  it("sends an accounted deposit to the accounted list, searched by proposal", () => {
    const row = { id: "1", kind: "deposit", party_name: "Kultura", proposal_number: "PROP-0209", amount: 16500 } as DepositInboxRow;
    expect(depositHit(row, true).target).toEqual({ tab: "deposits", status: "closed", search: "PROP-0209" });
  });
});
