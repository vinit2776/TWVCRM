import { describe, it, expect, vi, beforeEach } from "vitest";
import { recordDeliveryReport, withReminderDelivery } from "@/lib/reminder-delivery";
import { phoneSendRecord } from "@/lib/whatsapp";
import { insertReminderHistory } from "@/lib/payment-link-guard";

type Row = Record<string, unknown>;

/** In-memory whatsapp_messages. `oldSchema` refuses the columns 00856 adds. */
function fakeAdmin(rows: Row[], oldSchema = false) {
  const from = () => {
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const run = () => {
      if (oldSchema && patch && ("delivered_at" in patch || "read_at" in patch)) {
        return { data: null, error: { message: "Could not find the 'delivered_at' column" } };
      }
      const hits = rows.filter((r) => filters.every((f) => f(r)));
      if (patch) hits.forEach((r) => Object.assign(r, patch));
      return { data: hits, error: null };
    };
    const q = {
      select: () => q,
      update: (p: Row) => { patch = p; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      maybeSingle: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; },
      then: (resolve: (v: unknown) => void) => resolve(run()),
    };
    return q;
  };
  return { from } as never;
}

const T1 = "2026-12-31T04:02:00.000Z";
const T2 = "2026-12-31T04:35:00.000Z";
const message = (over: Row = {}): Row => ({
  id: "m1", wa_message_id: "req1", status: "sent", delivered_at: null, read_at: null, error_message: null, ...over,
});
const reminder = (over: Row = {}) => ({ id: "r1", channel: "whatsapp", status: "sent", error: null, provider_message_id: "req1", ...over });

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("recordDeliveryReport", () => {
  it("moves sent to delivered to read, keeping both times", async () => {
    const m = message();
    expect(await recordDeliveryReport(fakeAdmin([m]), "req1", "delivered", null, T1)).toBeTruthy();
    expect(await recordDeliveryReport(fakeAdmin([m]), "req1", "read", null, T2)).toBeTruthy();
    expect(m).toMatchObject({ status: "read", delivered_at: T1, read_at: T2 });
  });

  it("keeps read when delivered arrives late, and still notes the delivery time", async () => {
    const m = message({ status: "read", read_at: T1 });
    expect(await recordDeliveryReport(fakeAdmin([m]), "req1", "delivered", null, T2)).toBeNull();
    expect(m).toMatchObject({ status: "read", read_at: T1, delivered_at: T2 });
  });

  it("ignores repeats and unknown messages, so nothing is logged twice", async () => {
    const m = message({ status: "delivered", delivered_at: T1 });
    expect(await recordDeliveryReport(fakeAdmin([m]), "req1", "delivered", null, T2)).toBeNull();
    expect(await recordDeliveryReport(fakeAdmin([m]), "req1", "failed", "x", T2)).toBeNull();
    expect(await recordDeliveryReport(fakeAdmin([m]), "nope", "read", null, T2)).toBeNull();
    expect(m).toMatchObject({ status: "delivered", delivered_at: T1 });
  });

  it("keeps the failure reason, and clears it if a retry gets through", async () => {
    const m = message();
    await recordDeliveryReport(fakeAdmin([m]), "req1", "failed", { code: 131026 }, T1);
    expect(m).toMatchObject({ status: "failed", error_message: '{"code":131026}' });
    await recordDeliveryReport(fakeAdmin([m]), "req1", "delivered", null, T2);
    expect(m).toMatchObject({ status: "delivered", error_message: null });
  });

  it("still saves the status before the migration", async () => {
    const m = message();
    expect(await recordDeliveryReport(fakeAdmin([m], true), "req1", "read", null, T1)).toBeTruthy();
    expect(m.status).toBe("read");
  });
});

describe("withReminderDelivery", () => {
  it("shows one message's status on every invoice it covered", async () => {
    const m = message({ status: "read", delivered_at: T1, read_at: T2 });
    const out = await withReminderDelivery(fakeAdmin([m]), [reminder(), reminder({ id: "r2" })]);
    expect(out.map((r) => r.status)).toEqual(["read", "read"]);
    expect(out[0].delivery_note).toMatch(/^Delivered 31 Dec, 9:32.am · Read 31 Dec, 10:05.am$/i);
  });

  it("says when WhatsApp failed it, and when no report has come", async () => {
    const [failed] = await withReminderDelivery(fakeAdmin([message({ status: "failed", error_message: "131026" })]), [reminder()]);
    expect(failed).toMatchObject({ status: "failed", error: "Not delivered to this number: 131026", delivery_note: null });
    const [sent] = await withReminderDelivery(fakeAdmin([message()]), [reminder()]);
    expect(sent).toMatchObject({ status: "sent", delivery_note: "No delivery report received" });
  });

  it("leaves emails, unlinked rows and refused sends as logged", async () => {
    const rows = [reminder({ channel: "email", provider_message_id: null }), reminder({ provider_message_id: undefined }), reminder({ status: "failed", error: "HTTP 400" })];
    const out = await withReminderDelivery(fakeAdmin([message({ status: "read" })]), rows);
    expect(out.map((r) => [r.status, r.error, r.delivery_note])).toEqual([["sent", null, null], ["sent", null, null], ["failed", "HTTP 400", null]]);
  });
});

describe("what reminder history keeps", () => {
  it("names the channel that really carried the message", () => {
    expect(phoneSendRecord({ success: true, channel: "sms", requestId: "s1" })).toEqual({ channel: "sms", provider_message_id: "s1" });
    expect(phoneSendRecord({ success: false, channel: "sms", error: "SMS disabled" })).toEqual({ channel: "whatsapp", provider_message_id: null });
    expect(phoneSendRecord(null)).toEqual({ channel: "whatsapp", provider_message_id: null });
  });

  it("is not lost when the database does not have the new column yet", async () => {
    const insert = vi.fn()
      .mockResolvedValueOnce({ error: { message: "Could not find the 'provider_message_id' column" } })
      .mockResolvedValueOnce({ error: null });
    await insertReminderHistory({ from: () => ({ insert }) } as never, "receivable_reminder_sends", [{ channel: "sms", provider_message_id: "s1" }]);
    expect(insert.mock.calls[1][0]).toEqual([{ channel: "whatsapp" }]);
  });
});
