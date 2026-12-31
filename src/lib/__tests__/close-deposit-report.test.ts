import { describe, it, expect } from "vitest";
import { pickDepositReportToClose } from "@/lib/queries/close-report-on-payment";

const r = (amount: number, created_at: string) => ({ amount, created_at });

describe("pickDepositReportToClose", () => {
  it("closes a report the recorded money covers", () => {
    expect(pickDepositReportToClose([r(63000, "2026-12-30")], 63000)?.amount).toBe(63000);
  });

  it("leaves it open when less arrived than was reported", () => {
    expect(pickDepositReportToClose([r(63000, "2026-12-30")], 30000)).toBeNull();
  });

  it("takes the oldest one covered, and only one", () => {
    const open = [r(5000, "2026-12-30"), r(4000, "2026-12-20"), r(90000, "2026-12-01")];
    expect(pickDepositReportToClose(open, 5000)?.amount).toBe(4000);
  });
});
