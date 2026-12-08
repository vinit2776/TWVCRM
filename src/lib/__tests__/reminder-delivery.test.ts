import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/whatsapp", () => ({
  normalisePhone: (raw: string) => {
    const d = raw.replace(/\D/g, "");
    return d.length === 10 ? `91${d}` : d;
  },
}));

import { syncReminderDelivery, WHATSAPP_UNDELIVERED_NOTE } from "@/lib/reminder-delivery";

type Row = Record<string, unknown>;

/** In-memory stand-in for the handful of query methods the module uses. */
function fakeAdmin(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const run = () => {
      const hits = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (patch) hits.forEach((r) => Object.assign(r, patch));
      return { data: hits, error: null };
    };
    const q = {
      select: () => q,
      update: (p: Row) => { patch = p; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      gt: (c: string, v: string) => { filters.push((r) => Date.parse(r[c] as string) > Date.parse(v)); return q; },
      gte: (c: string, v: string) => { filters.push((r) => Date.parse(r[c] as string) >= Date.parse(v)); return q; },
      lt: (c: string, v: string) => { filters.push((r) => Date.parse(r[c] as string) < Date.parse(v)); return q; },
      order: () => q,
      limit: () => q,
      then: (resolve: (v: unknown) => void) => resolve(run()),
    };
    return q;
  };
  return { from } as never;
}

const at = (s: number) => new Date(Date.UTC(2026, 11, 5, 4, 0, s)).toISOString();
const message = { channel: "whatsapp", template_name: "payment_reminder", to_number: "919800000001", created_at: at(0) };
const row = (id: string, over: Row = {}): Row => ({
  id, channel: "whatsapp", status: "sent", error: null, recipient: "98000 00001", sent_at: at(1), created_at: at(1), ...over,
});

describe("syncReminderDelivery", () => {
  it("fails every row of the undelivered send, in both history tables", async () => {
    const billing = [row("a"), row("b")];
    const receivable = [row("c")];
    await syncReminderDelivery(fakeAdmin({ billing_reminder_sends: billing, receivable_reminder_sends: receivable }), message, "failed");
    for (const r of [...billing, ...receivable]) {
      expect(r).toMatchObject({ status: "failed", error: WHATSAPP_UNDELIVERED_NOTE });
    }
  });

  it("leaves email, other numbers and rows outside the window alone", async () => {
    const billing = [
      row("email", { channel: "email" }),
      row("other", { recipient: "9800000002" }),
      row("old", { sent_at: at(-30) }),
      row("late", { sent_at: at(90) }),
    ];
    await syncReminderDelivery(fakeAdmin({ billing_reminder_sends: billing }), message, "failed");
    expect(billing.every((r) => r.status === "sent")).toBe(true);
  });

  it("stops at the next reminder to the same number", async () => {
    const billing = [row("first"), row("second", { sent_at: at(11) })];
    const messages = [{ template_name: "payment_reminder", to_number: "919800000001", direction: "outbound", created_at: at(10) }];
    await syncReminderDelivery(fakeAdmin({ billing_reminder_sends: billing, whatsapp_messages: messages }), message, "failed");
    expect(billing.map((r) => r.status)).toEqual(["failed", "sent"]);
  });

  it("restores only its own failures when a retry is delivered", async () => {
    const billing = [
      row("mine", { status: "failed", error: WHATSAPP_UNDELIVERED_NOTE }),
      row("rejected", { status: "failed", error: "whatsapp: HTTP 400" }),
    ];
    await syncReminderDelivery(fakeAdmin({ billing_reminder_sends: billing }), message, "delivered");
    expect(billing.map((r) => r.status)).toEqual(["sent", "failed"]);
  });

  it("ignores other templates", async () => {
    const billing = [row("a")];
    await syncReminderDelivery(fakeAdmin({ billing_reminder_sends: billing }), { ...message, template_name: "booking_confirmation" }, "failed");
    expect(billing[0].status).toBe("sent");
  });
});
