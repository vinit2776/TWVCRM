/** Saved proofs point at a private bucket, so they open only through a signed link. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  signedIn: true,
  role: "accounts",
  saved: null as string | null,
  read: [] as string[],
  signed: [] as [string, number][],
}));

vi.mock("@/lib/supabase/server", () => {
  const from = (table: string) => {
    let column = "";
    const q = {
      select: (c: string) => ((column = c), q),
      eq: () => q,
      single: async () => ({ data: { role: state.role } }),
      maybeSingle: async () => {
        state.read.push(`${table}.${column}`);
        return { data: { [column]: state.saved } };
      },
    };
    return q;
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: state.signedIn ? { id: "auth-1" } : null } }) },
    from,
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, seconds: number) => {
          state.signed.push([`${bucket}/${path}`, seconds]);
          return { data: { signedUrl: "https://x.supabase.co/signed" }, error: null };
        },
      }),
    },
  };
  return { createClient: async () => client, createAdminClient: () => client };
});

import { GET } from "@/app/api/payment-proofs/[kind]/[id]/route";
import { PROOF_COLUMN, paymentProofHref, type PaymentProofKind } from "@/lib/payment-proof-files";

const open = (kind: string) => GET(new Request("http://localhost/x"), { params: Promise.resolve({ kind, id: "row-1" }) });
const publicUrl = "https://x.supabase.co/storage/v1/object/public/crm-documents/proposals/1/deposit-proof-2.jpg";

beforeEach(() => {
  Object.assign(state, { signedIn: true, role: "accounts", saved: publicUrl, read: [], signed: [] });
});

describe("GET /api/payment-proofs/[kind]/[id]", () => {
  it.each(Object.keys(PROOF_COLUMN) as PaymentProofKind[])("opens a saved %s proof from its own column", async (kind) => {
    const res = await open(kind);
    expect(res.headers.get("location")).toBe("https://x.supabase.co/signed");
    expect(state.read).toEqual([`${PROOF_COLUMN[kind].table}.${PROOF_COLUMN[kind].column}`]);
    expect(state.signed).toEqual([["crm-documents/proposals/1/deposit-proof-2.jpg", 300]]);
  });

  it("opens a bare storage path too", async () => {
    state.saved = "contracts/1/deposit-topup-proof-2.pdf";
    expect((await open("topup")).status).toBe(307);
    expect(state.signed[0][0]).toBe("crm-documents/contracts/1/deposit-topup-proof-2.pdf");
  });

  it("refuses a visitor who is not signed in", async () => {
    state.signedIn = false;
    expect((await open("deposit")).status).toBe(401);
    expect(state.signed).toEqual([]);
  });

  it("refuses a role that does not handle deposits", async () => {
    state.role = "floor_manager";
    expect((await open("deposit")).status).toBe(403);
    expect(state.signed).toEqual([]);
  });

  it("follows the settlement page's access for an exit transfer file", async () => {
    state.role = "floor_manager";
    expect((await open("transfer")).status).toBe(307);
    state.role = "office_admin";
    expect((await open("transfer")).status).toBe(403);
    expect((await open("credit")).status).toBe(307);
  });

  it("opens a usage charge photo for any signed-in staff member", async () => {
    Object.assign(state, { role: "floor_manager", saved: "usage/1/photo.jpg" });
    expect((await open("usage")).status).toBe(307);
    state.signedIn = false;
    expect((await open("usage")).status).toBe(401);
  });

  it("says so when nothing was uploaded", async () => {
    state.saved = null;
    expect((await open("part")).status).toBe(404);
  });

  it("rejects an unknown kind", async () => {
    expect((await open("toString")).status).toBe(400);
  });

  it("points links at this route", () => {
    expect(paymentProofHref("proposal", "abc")).toBe("/api/payment-proofs/proposal/abc");
  });
});
