import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "./helpers/fake-db";

/**
 * GST invoice sends: the preview must be the email that goes out, and asking
 * for it must change nothing. A failed email must not be reported as sent.
 */
interface Mail { to: string[]; subject: string; html: string; attachments?: { filename: string }[] }
const send = vi.fn();
const upload = vi.fn(async () => ({ error: null }));
const gstInvoiceCopy = vi.fn();
const routeToTally = vi.fn(async () => false);
const logged = vi.fn(async () => null);
let crmGst = true;
let tallyIssuing = false;
let db: unknown;
/** What the signed-in user can read, when that is less than the admin client. */
let userDb: unknown = null;

vi.mock("@/lib/mailer", () => ({ resend: { emails: { send: (p: unknown) => send(p) } }, EMAIL_FROM: "a@x.com", EMAIL_REPLY_TO: "a@x.com" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => userDb ?? db, createAdminClient: () => db }));
vi.mock("@/lib/booking-pi-statement-server", () => ({ rejectIfBookingPiStatement: async () => null }));
vi.mock("@/lib/gst-invoice-generator", () => ({ generateGstInvoicePDF: () => ({ output: () => new ArrayBuffer(8) }) }));
vi.mock("@/lib/reimbursement-supporting-docs", () => ({ invoiceAttachments: async () => ({ docs: [], strict: false }), mergeSupportingDocuments: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), logEmailActivity: vi.fn() }));
vi.mock("@/lib/communications-log", () => ({ logCommunication: () => logged(), resolveAttachmentUrl: vi.fn() }));
vi.mock("@/lib/tally-handoff-server", () => ({ isHandoffV2Enabled: async () => true }));
vi.mock("@/lib/tally/enqueue", () => ({
  routeGstGenerationToTally: () => routeToTally(),
  isCrmGstEnabled: async () => crmGst,
  isTallyIssuanceActive: async () => tallyIssuing,
}));
vi.mock("@/lib/whatsapp", () => ({ messaging: { gstInvoiceCopy: (...a: unknown[]) => gstInvoiceCopy(...a) } }));
vi.mock("@/lib/whatsapp-template-text", () => ({
  renderWhatsAppTemplate: async (name: string, p: string[]) => ({ text: [name, ...p].join("|"), approved: true }),
}));

import { POST as generate } from "@/app/api/billing-statements/[id]/generate-gst-invoice/route";
import { POST as gstEmail } from "@/app/api/billing-statements/[id]/gst-invoice-email/route";
import { POST as resendGst } from "@/app/api/billing-statements/[id]/resend-gst-invoice/route";
import { POST as bookingSend } from "@/app/api/booking-gst-tasks/[id]/inbox-send/route";

type Route = (r: never, c: { params: Promise<{ id: string }> }) => Promise<Response>;
const call = async (route: unknown, body: unknown) => {
  const req = new Request("http://x/", { method: "POST", body: JSON.stringify(body) });
  const res = await (route as Route)(req as never, { params: Promise.resolve({ id: "s1" }) });
  return { status: res.status, json: await res.json() };
};

const lead = { first_name: "Zz", last_name: "Test", company: "ZZ-TEST Co", email: "zz@example.com", billing_emails: ["acc@example.com"], phone: "9000000001" };
let tables: Record<string, Row[]>;
function world(statement: Row = {}, task: Row = {}) {
  tables = {
    users: [{ id: "u1", auth_id: "auth", role: "admin", full_name: "Asha", email: "admin@example.com", is_active: true }],
    billing_statements: [{
      id: "s1", status: "finalized", payment_status: "paid", gst_invoice_number: null, gst_invoice_path: null, held_at: null,
      period_start: "2026-12-01", period_end: "2026-12-31", tax_percentage: 18, fixed_amount: 1000, total_amount: 1180, line_items: [], usage_charges: [],
      contract: { id: "c1", contract_number: "C-1", title: "Desk", lead }, proposal: null, invoice: null, ...statement,
    }],
    gst_invoice_uploads: [{ id: "g1", billing_statement_id: "s1", booking_gst_task_id: "s1", superseded_by: null, uploaded_at: "2026-12-02", tally_invoice_number: "TWV/77", invoice_pdf_url: "x.pdf", invoice_amount: 590 }],
    booking_gst_tasks: [{
      id: "s1", handoff_state: "ready_to_send", tally_delivered_at: null, booking_id: "b1", payer: "customer", amount_with_gst: 590,
      booking: { id: "b1", booking_number: "BK-1", total_amount_with_gst: 5900, guest_name: null, guest_email: null, lead }, ...task,
    }],
    billing_send_log: [], audit_trail: [], app_settings: [],
  };
  db = Object.assign(fakeDb(tables) as object, {
    auth: { getUser: async () => ({ data: { user: { id: "auth" } } }) },
    storage: { from: () => ({ upload, download: async () => ({ data: new Blob(["pdf"]), error: null }), createSignedUrl: async () => ({ data: { signedUrl: "https://signed" } }) }) },
  });
  return JSON.stringify(tables);
}
const mail = () => send.mock.calls[0][0] as Mail;

beforeEach(() => {
  crmGst = true; tallyIssuing = false; userDb = null;
  send.mockReset().mockResolvedValue({ data: { id: "m" }, error: null });
  gstInvoiceCopy.mockReset().mockResolvedValue({ success: true });
  for (const f of [upload, routeToTally, logged]) f.mockClear();
});

function expectNoSideEffects(before: string) {
  expect(JSON.stringify(tables)).toBe(before);
  for (const f of [send, upload, routeToTally, logged, gstInvoiceCopy]) expect(f).not.toHaveBeenCalled();
}

describe("preview = the email sent, with no side effects", () => {
  const cases: [string, unknown, Record<string, unknown>, Row, Row][] = [
    ["gst-invoice-email", gstEmail, { recipients: ["zz@example.com"] }, { gst_invoice_number: "TWV/77", gst_invoice_path: "x.pdf" }, {}],
    ["resend-gst-invoice", resendGst, { to: ["zz@example.com"], cc: ["b@example.com"] }, {}, {}],
    ["booking send", bookingSend, {}, {}, {}],
    ["booking resend", bookingSend, { resend: true }, {}, { handoff_state: "complete", tally_delivered_at: "2026-12-03" }],
  ];
  it.each(cases)("%s", async (_name, route, body, statement, task) => {
    const before = world(statement, task);
    const p = await call(route, { ...body, preview: true });
    expect(p.status).toBe(200);
    expectNoSideEffects(before);

    const r = await call(route, body);
    expect(r.status).toBe(200);
    const { email } = p.json.preview;
    expect(email.to).toBe(mail().to.join(", "));
    expect(email.subject).toBe(mail().subject);
    expect(email.html).toBe(mail().html);
    expect(email.attachments).toEqual(mail().attachments!.map((a) => a.filename));
  });

  it("generate: same email apart from the number, which is not taken", async () => {
    const before = world();
    const p = await call(generate, { preview: true });
    expectNoSideEffects(before);
    const r = await call(generate, {});
    const swap = (s: string) => s.replaceAll("(number given when you send)", r.json.invoiceNumber);
    expect(swap(p.json.preview.email.html)).toBe(mail().html);
    expect(swap(p.json.preview.email.subject)).toBe(mail().subject);
    expect(p.json.preview.email.cc).toEqual(["admin@example.com"]);
  });
});

describe("generate says plainly when nothing will be sent", () => {
  it("standby, on hold, and Tally-issued", async () => {
    crmGst = false;
    let before = world();
    expect((await call(generate, { preview: true })).json.preview.blocked).toContain("Tally Inbox");
    expectNoSideEffects(before);

    crmGst = true;
    before = world({ held_at: "2026-12-01", hold_reason: "wrong name" });
    expect((await call(generate, { preview: true })).json.preview.blocked).toContain("wrong name");
    expectNoSideEffects(before);

    tallyIssuing = true;
    before = world();
    expect((await call(generate, { preview: true })).json.previewUnavailable).toContain("Tally");
    expectNoSideEffects(before);
  });
});

describe("a failed send is reported", () => {
  it("generate keeps the invoice but warns, and does not record the email", async () => {
    world();
    send.mockResolvedValue({ data: null, error: { message: "SMTP: Timeout" } });
    const r = await call(generate, {});
    expect(r.json.emailedTo).toBeNull();
    expect(r.json.warnings[0]).toContain("SMTP: Timeout");
    expect(tables.billing_statements[0].emailed_at).toBeNull();
    expect(tables.billing_statements[0].gst_invoice_number).toBe(r.json.invoiceNumber);
  });

  it.each([
    ["CRM copy", gstEmail, { recipients: ["zz@example.com"] }],
    ["Tally upload", resendGst, { to: ["zz@example.com"] }],
  ])("WhatsApp, %s: previews the values it sends, and warns when MSG91 refuses", async (_name, route, who) => {
    world({ gst_invoice_number: "TWV/77", gst_invoice_path: "x.pdf" });
    const body = { ...who, send_via_whatsapp: true };
    const p = await call(route, { ...body, preview: true });
    expect(gstInvoiceCopy).not.toHaveBeenCalled();
    gstInvoiceCopy.mockResolvedValue({ success: false, error: "bad number" });
    const r = await call(route, body);
    expect(p.json.preview.whatsapp.text).toBe(["gst_invoice_copy_doc", ...gstInvoiceCopy.mock.calls[0][1]].join("|"));
    // The approved wording has three values and no payment link.
    expect(gstInvoiceCopy.mock.calls[0][1]).toHaveLength(3);
    expect(p.json.preview.whatsapp.text).toContain("1,180");
    expect(r.json.warnings[0]).toContain("bad number");
  });
});

it("a booking supplement's email states the invoice's amount, not the whole booking", async () => {
  world();
  await call(bookingSend, {});
  expect(mail().subject).toContain("590");
  expect(mail().subject).not.toContain("5,900");
});

describe("who may resend a Tally invoice", () => {
  const as = (role: string) => {
    world();
    tables.users[0].role = role;
    // RLS hides gst_invoice_uploads from a sales rep.
    const readable = role === "sales_rep" ? { ...tables, gst_invoice_uploads: [] } : tables;
    userDb = Object.assign(fakeDb(readable) as object, {
      auth: { getUser: async () => ({ data: { user: { id: "auth" } } }) },
      storage: { from: () => ({ download: async () => ({ data: new Blob(["pdf"]), error: null }) }) },
    });
  };

  it.each(["admin", "accounts", "manager", "sales_rep"])("%s can", async (role) => {
    as(role);
    expect((await call(resendGst, {})).status).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(["office_admin", "fms"])("%s can't", async (role) => {
    as(role);
    expect((await call(resendGst, {})).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
});
