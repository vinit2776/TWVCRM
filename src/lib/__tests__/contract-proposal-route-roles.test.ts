import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { canEditContractFields } from "../contract-proposal-roles";

// These routes write with the service role, so the role check in the handler is the only guard.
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
const CONTRACT = ["admin", "manager", "sales_rep"];
const PROPOSAL = [...CONTRACT, "coordinator"];
const SEND = [...PROPOSAL, "accounts"];

type Method = "POST" | "PATCH" | "DELETE";
type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

const ROUTES: Record<string, () => Promise<unknown>> = {
  "contracts": () => import("@/app/api/contracts/route"),
  "contracts/[id]": () => import("@/app/api/contracts/[id]/route"),
  "contracts/[id]/email": () => import("@/app/api/contracts/[id]/email/route"),
  "leads/[id]/proposals": () => import("@/app/api/leads/[id]/proposals/route"),
  "proposals": () => import("@/app/api/proposals/route"),
  "proposals/[id]": () => import("@/app/api/proposals/[id]/route"),
  "proposals/[id]/accept": () => import("@/app/api/proposals/[id]/accept/route"),
  "proposals/[id]/deposit-link": () => import("@/app/api/proposals/[id]/deposit-link/route"),
  "proposals/[id]/deposit-payment-link": () => import("@/app/api/proposals/[id]/deposit-payment-link/route"),
  "proposals/[id]/deposit-waiver-otp": () => import("@/app/api/proposals/[id]/deposit-waiver-otp/route"),
  "proposals/[id]/email": () => import("@/app/api/proposals/[id]/email/route"),
  "proposals/[id]/monthly-link": () => import("@/app/api/proposals/[id]/monthly-link/route"),
  "proposals/[id]/payment-link": () => import("@/app/api/proposals/[id]/payment-link/route"),
  "proposals/[id]/send-invoice": () => import("@/app/api/proposals/[id]/send-invoice/route"),
};

const HANDLERS: [string, Method, string[]][] = [
  ["contracts", "POST", CONTRACT],
  ["contracts/[id]", "PATCH", CONTRACT],
  ["contracts/[id]", "DELETE", CONTRACT],
  ["contracts/[id]/email", "POST", CONTRACT],
  ["proposals", "POST", PROPOSAL],
  ["leads/[id]/proposals", "POST", PROPOSAL],
  ["proposals/[id]", "PATCH", PROPOSAL],
  ["proposals/[id]/accept", "POST", PROPOSAL],
  ["proposals/[id]/deposit-waiver-otp", "POST", PROPOSAL],
  ["proposals/[id]/email", "POST", SEND],
  ["proposals/[id]/deposit-link", "POST", SEND],
  ["proposals/[id]/deposit-payment-link", "POST", SEND],
  ["proposals/[id]/monthly-link", "POST", SEND],
  ["proposals/[id]/payment-link", "POST", SEND],
  ["proposals/[id]/send-invoice", "POST", SEND],
];

async function call(route: string, method: Method, role: string, body: unknown = { status: "sent" }) {
  state.role = role;
  state.serviceClients = 0;
  const mod = (await ROUTES[route]()) as Record<Method, Handler>;
  const req = new NextRequest("http://test.local/api", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  try {
    return (await mod[method](req, { params: Promise.resolve({ id: "x" }) })).status;
  } catch {
    return 500; // got past the check and tripped over the stub
  }
}

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe.each(HANDLERS)("%s %s", (route, method, allowed) => {
  it.each(ALL.filter((r) => !allowed.includes(r)))("refuses %s without touching the service client", async (role) => {
    expect(await call(route, method, role)).toBe(403);
    expect(state.serviceClients).toBe(0);
  }, 30_000);

  it.each(allowed)("lets %s through", async (role) => {
    expect(await call(route, method, role)).not.toBe(403);
  }, 30_000);
});

describe("contract edit, field by field", () => {
  it.each(["billing_mode", "po_number"])("lets accounts change %s only through its own list", async (field) => {
    expect(await call("contracts/[id]", "PATCH", "accounts", { [field]: "proforma_first" })).not.toBe(403);
    expect(await call("contracts/[id]", "PATCH", "office_admin", { [field]: "proforma_first" })).toBe(403);
  });

  it.each(["accounts", "office_admin", "floor_manager", "it_manager", "it_technician"])("lets %s set the Department ID", async (role) => {
    expect(await call("contracts/[id]", "PATCH", role, { department_id: "D1" })).not.toBe(403);
  });

  it("refuses a mixed edit when any field is outside the role", () => {
    expect(canEditContractFields("accounts", ["po_number", "end_date"])).toBe(false);
    expect(canEditContractFields("it_manager", ["department_id", "billing_mode"])).toBe(false);
    expect(canEditContractFields("sales_rep", ["department_id", "billing_mode", "status"])).toBe(true);
    expect(canEditContractFields(undefined, ["status"])).toBe(false);
  });
});
