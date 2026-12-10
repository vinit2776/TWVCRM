import { describe, it, expect, vi, beforeEach } from "vitest";

// Every collaborator is mocked so a request that gets past the auth gate by mistake
// cannot query the database or send mail — it just trips the assertions below.
const createAdminClient = vi.fn();
const send = vi.fn();
let sessionUser: { id: string } | null = null;
let profile: { role: string; is_active: boolean } | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => createAdminClient(),
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: sessionUser } }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: profile }) }) }) }),
  }),
}));
vi.mock("@/lib/mailer", () => ({
  resend: { emails: { send: (...a: unknown[]) => send(...a) } },
  EMAIL_FROM: "from@example.com",
  EMAIL_REPLY_TO: "reply@example.com",
}));
vi.mock("@/lib/cron-ping", () => ({ pingCronHealth: vi.fn() }));

import { GET } from "../route";

const call = (query = "", authorization?: string) =>
  GET(new Request(`http://localhost/api/digest${query}`, { headers: authorization ? { authorization } : {} }));

async function expectRefused(res: Response) {
  expect(res.status).toBe(401);
  expect(createAdminClient).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
}

describe("GET /api/digest auth", () => {
  beforeEach(() => {
    createAdminClient.mockReset();
    // Throwing proves the gate opened without needing a full query mock.
    createAdminClient.mockImplementation(() => {
      throw new Error("reached-db");
    });
    send.mockReset();
    sessionUser = null;
    profile = null;
    process.env.CRON_SECRET = "test-secret";
  });

  it("rejects a request with no authorization header", async () => {
    await expectRefused(await call());
    await expectRefused(await call("?preview=1"));
  });

  it("rejects a wrong secret", async () => {
    await expectRefused(await call("?date=2026-10-01", "Bearer nope"));
  });

  it("rejects everything when the secret is not configured", async () => {
    delete process.env.CRON_SECRET;
    await expectRefused(await call("", "Bearer undefined"));
    await expectRefused(await call("", "Bearer "));
  });

  it("lets the correct secret through", async () => {
    await expect(call("", "Bearer test-secret")).rejects.toThrow("reached-db");
  });

  it("lets a signed-in admin preview", async () => {
    sessionUser = { id: "auth-1" };
    profile = { role: "admin", is_active: true };
    await expect(call("?preview=1")).rejects.toThrow("reached-db");
  });

  it("does not let a signed-in admin send without the secret", async () => {
    sessionUser = { id: "auth-1" };
    profile = { role: "admin", is_active: true };
    await expectRefused(await call());
  });

  it("refuses preview to other roles and inactive admins", async () => {
    sessionUser = { id: "auth-1" };
    profile = { role: "manager", is_active: true };
    await expectRefused(await call("?preview=1"));
    profile = { role: "admin", is_active: false };
    await expectRefused(await call("?preview=1"));
  });
});
