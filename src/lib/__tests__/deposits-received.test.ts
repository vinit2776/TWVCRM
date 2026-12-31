import { describe, it, expect } from "vitest";
import { matchDepositsReceived, type DepositReceivedRow } from "@/lib/deposits-received";

const row = (id: string, party: string, received_at: string | null): DepositReceivedRow => ({
  id, kind: "deposit", party_name: party, contact_name: null, proposal_number: `PROP-${id}`, contract_number: null,
  href: "/", amount: 1000, received_at, mode: null, reference: null, recorded_by: null, has_receipt: false,
});

describe("matchDepositsReceived", () => {
  const rows = [row("1", "Acko", "2026-12-01"), row("2", "Chennai Runners", "2026-12-29"), row("3", "Zed", null)];

  it("lists the newest first, undated last", () => {
    expect(matchDepositsReceived(rows, "").map((r) => r.id)).toEqual(["2", "1", "3"]);
  });

  it("searches customer and proposal number", () => {
    expect(matchDepositsReceived(rows, "chennai").map((r) => r.id)).toEqual(["2"]);
    expect(matchDepositsReceived(rows, "PROP-1").map((r) => r.id)).toEqual(["1"]);
  });
});
