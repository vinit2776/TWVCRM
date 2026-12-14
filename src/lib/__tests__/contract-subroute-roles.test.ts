import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Write handlers under api/contracts/[id]/. Several use the service role, so the handler's check is
// the guard.
// Each handler is called against a stub database: nothing real is read, written or sent.

const state = vi.hoisted(() => ({ role: "viewer", serviceClients: 0 }));

vi.mock("@/lib/supabase/server", () => {
  // Every query answers "nothing found", except the caller's own user row.
  const query = (table: string): unknown => {
    const result = table === "users"
      ? { data: { id: "u1", role: state.role, full_name: "Test" }, error: null }
      : { data: null, error: { message: "stub" } };
    const proxy: unknown = new Proxy(function () {}, {
      get: (_t, key) => key === "then" ? (ok: (v: unknown) => unknown) => ok(result) : () => proxy,
    });
    return proxy;
  };
  const client = { auth: { getUser: async () => ({ data: { user: { id: "auth-1" } } }) }, from: query, rpc: () => query("rpc") };
  return { createClient: async () => client, createAdminClient: () => { state.serviceClients++; return client; } };
});
vi.mock("@/lib/mailer", () => ({ resend: { emails: { send: vi.fn() } }, EMAIL_FROM: "x@example.com", EMAIL_REPLY_TO: "x@example.com" }));

const ALL = ["admin", "manager", "sales_rep", "floor_manager", "accounts", "fms", "office_admin", "it_manager", "it_technician", "viewer", "enquiry_viewer", "coordinator"];
const MONEY = ["admin", "manager", "sales_rep"];
const PAPERWORK = [...MONEY, "accounts"];
const ACCESS = [...MONEY, "floor_manager", "office_admin", "coordinator", "it_manager", "it_technician"];

type Method = "POST" | "PUT" | "PATCH" | "DELETE";
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const ROUTES: Record<string, () => Promise<unknown>> = {
  "addons": () => import("@/app/api/contracts/[id]/addons/route"),
  "moratoriums": () => import("@/app/api/contracts/[id]/moratoriums/route"),
  "contacts": () => import("@/app/api/contracts/[id]/contacts/route"),
  "documents": () => import("@/app/api/contracts/[id]/documents/route"),
  "documents/init": () => import("@/app/api/contracts/[id]/documents/init/route"),
  "space-allocations": () => import("@/app/api/contracts/[id]/space-allocations/route"),
  "members": () => import("@/app/api/contracts/[id]/members/route"),
  "people": () => import("@/app/api/contracts/[id]/people/route"),
  "people/[contactId]": () => import("@/app/api/contracts/[id]/people/[contactId]/route"),
  "seat-occupants": () => import("@/app/api/contracts/[id]/seat-occupants/route"),
  "seat-occupants/[occupantId]": () => import("@/app/api/contracts/[id]/seat-occupants/[occupantId]/route"),
  "seat-occupants/[occupantId]/transfer": () => import("@/app/api/contracts/[id]/seat-occupants/[occupantId]/transfer/route"),
  "vouchers": () => import("@/app/api/contracts/[id]/vouchers/route"),
  "vouchers/[issuanceId]": () => import("@/app/api/contracts/[id]/vouchers/[issuanceId]/route"),
  "vouchers/[issuanceId]/replace": () => import("@/app/api/contracts/[id]/vouchers/[issuanceId]/replace/route"),
  "vouchers/email": () => import("@/app/api/contracts/[id]/vouchers/email/route"),
  "vouchers/link-ruijie": () => import("@/app/api/contracts/[id]/vouchers/link-ruijie/route"),
};

const HANDLERS: [string, Method, string[]][] = [
  ["addons", "POST", MONEY],
  ["addons", "PATCH", MONEY],
  ["moratoriums", "POST", MONEY],
  ["contacts", "POST", PAPERWORK],
  ["contacts", "PATCH", PAPERWORK],
  ["contacts", "DELETE", PAPERWORK],
  ["documents", "POST", PAPERWORK],
  ["documents/init", "POST", PAPERWORK],
  ["space-allocations", "POST", PAPERWORK],
  ["members", "POST", ACCESS],
  ["members", "DELETE", ACCESS],
  ["people", "POST", ACCESS],
  ["people/[contactId]", "POST", ACCESS],
  ["people/[contactId]", "PATCH", ACCESS],
  ["seat-occupants", "POST", ACCESS],
  ["seat-occupants/[occupantId]", "PUT", ACCESS],
  ["seat-occupants/[occupantId]", "DELETE", ACCESS],
  ["seat-occupants/[occupantId]/transfer", "POST", ACCESS],
  ["vouchers", "POST", ACCESS],
  ["vouchers/[issuanceId]", "PATCH", ACCESS],
  ["vouchers/[issuanceId]/replace", "POST", ACCESS],
  ["vouchers/email", "POST", ACCESS],
  ["vouchers/link-ruijie", "POST", ACCESS],
];

async function call(route: string, method: Method, role: string) {
  state.role = role;
  state.serviceClients = 0;
  const mod = (await ROUTES[route]()) as Record<Method, Handler>;
  const req = new NextRequest("http://test.local/api", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  try {
    return (await mod[method](req, { params: Promise.resolve({ id: "x", contactId: "x", occupantId: "x", issuanceId: "x" }) })).status;
  } catch {
    return 500; // got past the check and tripped over the stub
  }
}

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe.each(HANDLERS)("contracts/[id]/%s %s", (route, method, allowed) => {
  it.each(ALL.filter((r) => !allowed.includes(r)))("refuses %s without touching the service client", async (role) => {
    expect(await call(route, method, role)).toBe(403);
    expect(state.serviceClients).toBe(0);
  }, 30_000);

  it.each(allowed)("lets %s through", async (role) => {
    expect(await call(route, method, role)).not.toBe(403);
  }, 30_000);
});
