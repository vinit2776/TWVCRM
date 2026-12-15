import { describe, it, expect } from "vitest";
import { repairStage, canRaiseRepairBill, currentRepairBill } from "@/lib/procurement/amc-repair-bill";

const b = (approval_status: string, payment_status = "unpaid", id = "x") => ({ id, bill_number: id, approval_status, payment_status });

describe("repairStage", () => {
  it("needs a bill until a live one exists", () => {
    expect(repairStage([])).toBe("needed");
    expect(repairStage(null)).toBe("needed");
    expect(repairStage([b("rejected"), b("withdrawn")])).toBe("needed");
  });
  it("follows the bill through approval and payment", () => {
    expect(repairStage([b("pending")])).toBe("approval");
    expect(repairStage([b("approved")])).toBe("payment");
    expect(repairStage([b("approved", "partially_paid")])).toBe("payment");
    expect(repairStage([b("approved", "paid")])).toBe("paid");
  });
  it("ignores a rejected bill when a replacement is further along", () => {
    expect(repairStage([b("rejected"), b("approved", "paid")])).toBe("paid");
    expect(repairStage([b("rejected"), b("pending")])).toBe("approval");
  });
});

describe("currentRepairBill", () => {
  it("picks the furthest-along live bill", () => {
    expect(currentRepairBill([b("rejected", "unpaid", "a"), b("pending", "unpaid", "b")])?.id).toBe("b");
    expect(currentRepairBill([b("pending", "unpaid", "a"), b("approved", "paid", "c")])?.id).toBe("c");
    expect(currentRepairBill([b("rejected")])).toBeNull();
  });
});

describe("canRaiseRepairBill", () => {
  it("matches who may create any vendor bill", () => {
    expect(canRaiseRepairBill("office_admin")).toBe(true);
    expect(canRaiseRepairBill("admin")).toBe(true);
    expect(canRaiseRepairBill("floor_manager")).toBe(false);
    expect(canRaiseRepairBill(undefined)).toBe(false);
  });
});
