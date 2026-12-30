import { beforeEach, expect, it, vi } from "vitest";
import { fakeDb } from "./helpers/fake-db";

/** Sales reps open the Tally invoice itself, not a 404 or the older CRM copy. */
const download = vi.fn(async (path: string) => ({ data: new Blob([path]), error: null }));
let userDb: unknown;
let adminDb: unknown;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => userDb, createAdminClient: () => adminDb }));

import { GET } from "@/app/api/billing-statements/[id]/gst-invoice-pdf/route";

const open = async (role: string | null, rlsShowsUpload: boolean, oldCopy: string | null = "old.pdf") => {
  const tables = {
    users: role ? [{ id: "u1", auth_id: "auth", role }] : [],
    billing_statements: [{ id: "s1", gst_invoice_number: "SD/1", gst_invoice_path: oldCopy }],
    gst_invoice_uploads: [{ id: "g1", billing_statement_id: "s1", superseded_by: null, uploaded_at: "2026-12-02", tally_invoice_number: "SD/1", invoice_pdf_url: "tally.pdf" }],
  };
  adminDb = Object.assign(fakeDb(tables) as object, { storage: { from: () => ({ download }) } });
  userDb = Object.assign(fakeDb(rlsShowsUpload ? tables : { ...tables, gst_invoice_uploads: [] }) as object, {
    auth: { getUser: async () => ({ data: { user: role ? { id: "auth" } : null } }) },
  });
  const req = { nextUrl: new URL("http://x/") } as never;
  return (await GET(req, { params: Promise.resolve({ id: "s1" }) })).status;
};

beforeEach(() => download.mockClear());

it("opens the Tally invoice for a sales rep, with or without an older copy", async () => {
  expect(await open("sales_rep", false)).toBe(200);
  expect(download).toHaveBeenLastCalledWith("tally.pdf");
  expect(await open("sales_rep", false, null)).toBe(200);
  expect(download).toHaveBeenLastCalledWith("tally.pdf");
});

it("still opens it for accounts", async () => {
  expect(await open("accounts", true)).toBe(200);
  expect(download).toHaveBeenLastCalledWith("tally.pdf");
});

it("gives no other role more than the database allows", async () => {
  expect(await open("fms", false, null)).toBe(404);
  expect(await open(null, false)).toBe(401);
  expect(download).not.toHaveBeenCalled();
});
