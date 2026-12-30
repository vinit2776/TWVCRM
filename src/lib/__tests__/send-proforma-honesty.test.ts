import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";

const send = vi.fn();
const pdf = vi.fn((_: { dueDate?: string }) => ({ output: () => new ArrayBuffer(8) }));
vi.mock("@/lib/mailer", () => ({ resend: { emails: { send: (p: unknown) => send(p) } }, EMAIL_FROM: "a@x.com", EMAIL_REPLY_TO: "a@x.com" }));
vi.mock("@/lib/gst-invoice-generator", () => ({ generateGstInvoicePDF: (d: { dueDate?: string }) => pdf(d) }));
vi.mock("@/lib/reimbursement-supporting-docs", () => ({ invoiceAttachments: async () => ({ docs: [], strict: false }), mergeSupportingDocuments: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/communications-log", () => ({ logCommunication: vi.fn(async () => null) }));
vi.mock("@/lib/case-auto-activation", () => ({ activateCaseIfReady: vi.fn() }));
vi.mock("@/lib/tally/enqueue", () => ({ routeGstGenerationToTally: vi.fn(), isCrmGstEnabled: vi.fn() }));
vi.mock("@/lib/app-settings-cache", () => ({
  getCachedSettings: async () => ({ razorpay_enabled: "true", razorpay_key_id: "k", razorpay_key_secret: "s" }),
}));

import { dispatchProforma } from "@/lib/send-proforma";

const OLD_LINK = { razorpay_payment_link_id: "plink_old", razorpay_payment_link_url: "https://rzp.io/old" };

function world(extra: Row = {}) {
  const row: Row = {
    id: "s1", statement_number: "TWV-BS-1", statement_type: "usage", period_start: "2026-11-01", period_end: "2026-11-30",
    due_date: "2026-12-07", proforma_sent_at: null, fixed_amount: 150, tax_percentage: 18, line_items: [], usage_charges: [],
    contract: { id: "c1", contract_number: "C-1", title: "Desk", lead: { first_name: "Zz", last_name: "Test", email: "zz@example.com", phone: "9999999999" } },
    ...extra,
  };
  const db = Object.assign(fakeDb({ billing_statements: [row], billing_send_log: [] }) as object, {
    storage: { from: () => ({ upload: async () => ({}) }) },
  }) as never;
  return { row, db };
}
const razorpay = (ok: boolean, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok, status: ok ? 200 : 400, json: async () => body })));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T06:00:00Z") });
  send.mockReset().mockResolvedValue({ data: { id: "m" }, error: null });
  pdf.mockClear();
  razorpay(true, { id: "plink_new", short_url: "https://rzp.io/new" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("dispatchProforma tells the truth", () => {
  it("a clean send has no warnings", async () => {
    const { db } = world();
    const r = await dispatchProforma(db, "s1");
    expect(r.warnings).toEqual([]);
    expect(r.emailedTo).toBe("zz@example.com");
  });

  it("warns with Razorpay's reason when it refuses the link", async () => {
    razorpay(false, { error: { description: "Recurring digits in customer contact are disallowed" } });
    const { db } = world();
    const r = await dispatchProforma(db, "s1");
    expect(r.razorpayLinkUrl).toBeNull();
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings![0]).toContain("went without a payment link");
    expect(r.warnings![0]).toContain("Recurring digits");
  });

  it("does not mark a statement sent when the mailer returns an error and only an old link exists", async () => {
    send.mockResolvedValue({ data: null, error: { message: "SMTP: Timeout", name: "all_transports_failed" } });
    const { db, row } = world(OLD_LINK);
    const r = await dispatchProforma(db, "s1");
    expect(r.emailedTo).toBeNull();
    expect(r.warnings![0]).toContain("The email was not sent (SMTP: Timeout)");
    expect(row.proforma_sent_at).toBeNull();
    expect(row.due_date).toBe("2026-12-07");
  });

  it("still counts as sent when the email fails but Razorpay messaged a new link", async () => {
    send.mockResolvedValue({ data: null, error: { message: "Timeout", name: "x" } });
    for (const [extra, opts] of [[{}, {}], [OLD_LINK, { linkJustMade: true }]] as const) {
      const { db, row } = world(extra);
      const r = await dispatchProforma(db, "s1", null, [], [], opts);
      expect(row.proforma_sent_at).not.toBeNull();
      expect(r.warnings).toHaveLength(1);
    }
  });

  it("prints the same due date in the preview, email and PDF as it saves", async () => {
    const preview = await dispatchProforma(world(OLD_LINK).db, "s1", null, [], [], { preview: true });
    const { db, row } = world(OLD_LINK);
    await dispatchProforma(db, "s1");
    expect(row.due_date).toBe("2027-01-05");
    expect(pdf.mock.calls[0][0].dueDate).toBe("2027-01-05");
    const html = (send.mock.calls[0][0] as { html: string }).html;
    for (const h of [html, preview.preview!.email!.html]) {
      expect(h).toContain("5 Jan 2027");
      expect(h).not.toContain("7 Dec 2026");
    }
  });
});
