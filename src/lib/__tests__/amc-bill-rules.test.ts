import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkAmcBillReopen, checkAmcInvoiceNumber, isAmcOrRepairBill } from "@/lib/procurement/amc-bill-rules";

type Row = Record<string, unknown>;

/** Just enough of the query builder: eq, neq, "not in" and "not null" over in-memory tables. */
function fakeDb(tables: Record<string, Row[]>): SupabaseClient {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    const q = {
      select: () => q,
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] !== v); return q; },
      not: (c: string, op: string, v: string | null) => {
        rows = rows.filter((r) => (op === "in" ? !v!.slice(1, -1).split(",").includes(r[c] as string) : r[c] != null));
        return q;
      },
      limit: () => q,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (done: (r: unknown) => unknown) => done({ data: rows, count: rows.length, error: null }),
    };
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

const bill = (id: string, approval_status: string, extra: Row = {}): Row => ({
  id, approval_status, vendor_id: "v1", bill_number: id.toUpperCase(), invoice_number: null,
  total_amount: 100, po_id: "po1", service_report_id: null, amc_event_id: null, ...extra,
});
const po = { id: "po1", po_type: "service", status: "ordered", cycle_count: 2 };
const rejected = { id: "old", po_id: "po1", service_report_id: "sr1", amc_event_id: null };

describe("isAmcOrRepairBill", () => {
  it("covers contract invoices and repair bills only", () => {
    expect(isAmcOrRepairBill({ poType: "service" })).toBe(true);
    expect(isAmcOrRepairBill({ amcEventId: "e1" })).toBe(true);
    expect(isAmcOrRepairBill({ poType: "goods" })).toBe(false);
    expect(isAmcOrRepairBill({})).toBe(false);
  });
});

describe("checkAmcInvoiceNumber", () => {
  const db = fakeDb({ vendor_bills: [bill("a", "approved", { invoice_number: "BS/101" }), bill("b", "rejected", { invoice_number: "BS/102" })] });
  const check = (invoiceNumber: string | null, excludeBillId?: string) =>
    checkAmcInvoiceNumber(db, { vendorId: "v1", invoiceNumber, excludeBillId });

  it("requires a number", async () => {
    expect(await check(null)).toMatchObject({ ok: false, status: 422 });
    expect(await check(" / ")).toMatchObject({ ok: false, status: 422 });
  });
  it("refuses a repeat written differently", async () => {
    expect(await check("bs 101")).toMatchObject({ ok: false, status: 409 });
  });
  it("lets a bill keep its own number, and reuses a rejected one's", async () => {
    expect(await check("BS/101", "a")).toEqual({ ok: true });
    expect(await check("BS/102")).toEqual({ ok: true });
  });
});

describe("checkAmcBillReopen", () => {
  const check = (bills: Row[], input = rejected, tables: Record<string, Row[]> = {}) =>
    checkAmcBillReopen(fakeDb({ purchase_orders: [po], vendor_bills: bills, ...tables }), input);

  it("allows it while the payment is still free", async () => {
    expect(await check([bill("old", "rejected", { service_report_id: "sr1" })])).toEqual({ ok: true });
  });
  it("refuses once a replacement took the same report", async () => {
    expect(await check([bill("new", "pending", { service_report_id: "sr1" })])).toMatchObject({ ok: false });
  });
  it("refuses once every payment has an invoice", async () => {
    expect(await check([bill("x", "approved"), bill("y", "pending")])).toMatchObject({ ok: false });
    expect(await check([bill("x", "approved"), bill("y", "withdrawn")])).toEqual({ ok: true });
  });
  it("refuses on an ended contract", async () => {
    const tables = { purchase_orders: [{ ...po, amc_terminated_at: "2026-12-01" }] };
    expect(await check([], rejected, tables)).toMatchObject({ ok: false });
  });
  it("refuses a second live repair bill, or a breakdown that is now covered", async () => {
    const repair = { id: "old", po_id: null as unknown as string, service_report_id: null as unknown as string, amc_event_id: "e1" as unknown as null };
    const open = { id: "e1", cover_status: "not_covered", voided_at: null };
    expect(await check([], repair, { amc_service_events: [open] })).toEqual({ ok: true });
    expect(await check([bill("r2", "pending", { amc_event_id: "e1" })], repair, { amc_service_events: [open] })).toMatchObject({ ok: false });
    expect(await check([], repair, { amc_service_events: [{ ...open, cover_status: "covered" }] })).toMatchObject({ ok: false });
  });
});
