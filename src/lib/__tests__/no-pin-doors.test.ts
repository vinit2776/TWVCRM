/**
 * A door with no keypad (no display) never gets a PIN: not generated, not pushed to the
 * device, not stored, not emailed. Doors that have a keypad behave exactly as before.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  provisionUser: vi.fn(async () => undefined),
  setUserPin: vi.fn(async () => undefined),
  sendDoorPinEmail: vi.fn(async () => ({ sent: true as const })),
  accessRows: [] as Record<string, unknown>[],
  deviceRows: [] as Record<string, unknown>[],
  upserts: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/cosec", () => ({
  provisionUser: m.provisionUser,
  setUserPin: m.setUserPin,
  memberCosecId: (id: string) => `M${id}`,
  uuidToRefId: () => 123,
  generatePin: () => "4821",
}));
vi.mock("@/lib/door-pin-email", () => ({
  sendDoorPinEmail: m.sendDoorPinEmail,
  doorPinEmailProblem: () => "problem",
}));
vi.mock("@/lib/contract-people", () => ({ FRESH_DOOR_RECORD_RESET: {} }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => {
  const thenable = (data: unknown) => {
    const b: Record<string, unknown> = {};
    for (const k of ["select", "eq", "neq", "not", "in"]) b[k] = () => b;
    b.single = async () => ({ data: Array.isArray(data) ? data[0] : data });
    b.maybeSingle = async () => ({ data: Array.isArray(data) ? data[0] ?? null : data });
    b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data }).then(res);
    return b;
  };
  return {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: "auth-1" } } }) },
      from: () => thenable({ id: "u1" }),
    }),
    createAdminClient: () => ({
      from: (table: string) => {
        if (table === "cosec_devices") return thenable(m.deviceRows);
        if (table === "contract_members") return thenable({ name: "Anita Rao", email: "anita@x.test", contract_id: "c1" });
        if (table === "cosec_access_users") {
          const b = thenable(m.accessRows) as Record<string, unknown>;
          b.upsert = async (row: Record<string, unknown>) => { m.upserts.push(row); return { error: null }; };
          return b;
        }
        return thenable([]);
      },
    }),
  };
});

import { provisionMemberDoor } from "../contract-member-door";
import { POST as generatePin } from "@/app/api/cosec/generate-pin/route";
import { POST as sendEnrollmentPin } from "@/app/api/cosec/send-enrollment-pin/route";
import type { NextRequest } from "next/server";

const dev = (id: string, label: string, flags: Record<string, boolean> = {}) => ({
  id, label, device_ip: "1.1.1.1", device_port: 80, device_password: "x", ...flags,
});
const contract = { id: "c1", location_id: "loc1", end_date: "2027-01-01" };
const member = { id: "mem1", name: "Anita Rao", email: "anita@x.test" };
const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

beforeEach(() => {
  m.provisionUser.mockClear(); m.sendDoorPinEmail.mockClear(); m.setUserPin.mockClear();
  m.upserts.length = 0; m.accessRows = []; m.deviceRows = [];
});

describe("provisionMemberDoor", () => {
  it("issues no PIN and sends no email when the only door has no keypad", async () => {
    m.deviceRows = [dev("d6", "Main Entrance", { supports_biometric: true, supports_card: false, supports_pin: false })];
    const res = await provisionMemberDoor({ from: (await import("@/lib/supabase/server")).createAdminClient().from } as never, contract, member);
    expect(res).toMatchObject({ devices: 1, provisioned: 1, pinEmail: null });
    expect(m.provisionUser).toHaveBeenCalledTimes(1);
    const params = (m.provisionUser.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(params.pin).toBeUndefined();
    expect(params.selfEnrollmentEnable).toBe(false);
    expect(m.upserts[0].access_pin).toBeNull();
    expect(m.sendDoorPinEmail).not.toHaveBeenCalled();
  });

  it("keeps today's behaviour for doors with a keypad", async () => {
    m.deviceRows = [dev("d1", "LGF Front")]; // flags missing: all on
    const res = await provisionMemberDoor({ from: (await import("@/lib/supabase/server")).createAdminClient().from } as never, contract, member);
    expect(res.pinEmail).toEqual({ sent: true });
    const params = (m.provisionUser.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(params.pin).toBe("4821");
    expect(params.selfEnrollmentEnable).toBe(true);
    expect(m.upserts[0].access_pin).toBe("4821");
    expect((m.sendDoorPinEmail.mock.calls[0] as unknown[])[0]).toMatchObject({ purpose: "enrollment", noPinDoors: [] });
  });

  it("with a keypad door and a no-keypad door: one PIN, pushed only to the keypad door, email names the other", async () => {
    m.deviceRows = [dev("d1", "LGF Front"), dev("d6", "Main Entrance", { supports_pin: false, supports_card: false })];
    await provisionMemberDoor({ from: (await import("@/lib/supabase/server")).createAdminClient().from } as never, contract, member);
    const pins = m.provisionUser.mock.calls.map((c) => ((c as unknown[])[1] as Record<string, unknown>).pin);
    expect(pins).toEqual(["4821", undefined]);
    expect(m.upserts.map((u) => u.access_pin)).toEqual(["4821", null]);
    expect((m.sendDoorPinEmail.mock.calls[0] as unknown[])[0]).toMatchObject({ noPinDoors: ["Main Entrance"] });
  });

  it("uses fallback wording when the keypad door has no fingerprint scanner", async () => {
    m.deviceRows = [dev("d1", "LGF Front", { supports_biometric: false })];
    await provisionMemberDoor({ from: (await import("@/lib/supabase/server")).createAdminClient().from } as never, contract, member);
    expect((m.sendDoorPinEmail.mock.calls[0] as unknown[])[0]).toMatchObject({ purpose: "fallback" });
  });
});

describe("generate-pin", () => {
  it("refuses a door with no keypad", async () => {
    m.accessRows = [{ id: "a1", enrollment_status: "provisioned", cosec_user_id: "M1", user_type: "member", entity_id: "mem1",
      device: dev("d6", "Main Entrance", { supports_pin: false }) }];
    const res = await generatePin(req({ access_user_id: "7b0f5a1e-2c3d-4e5f-8a9b-0c1d2e3f4a5b" }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/no keypad/i);
    expect(m.setUserPin).not.toHaveBeenCalled();
  });
});

describe("send-enrollment-pin", () => {
  const memberId = "7b0f5a1e-2c3d-4e5f-8a9b-0c1d2e3f4a5b";

  it("refuses when none of the person's doors has a keypad", async () => {
    m.accessRows = [{ access_pin: null, valid_until: null, device: dev("d6", "Main Entrance", { supports_pin: false }) }];
    const res = await sendEnrollmentPin(req({ member_id: memberId }));
    expect(res.status).toBe(422);
    expect(m.sendDoorPinEmail).not.toHaveBeenCalled();
  });

  it("sends the PIN and names the doors where it does not work", async () => {
    m.accessRows = [
      { access_pin: "4821", valid_until: null, device: dev("d1", "LGF Front") },
      { access_pin: null, valid_until: null, device: dev("d6", "Main Entrance", { supports_pin: false }) },
    ];
    const res = await sendEnrollmentPin(req({ member_id: memberId }));
    expect(res.status).toBe(200);
    expect((m.sendDoorPinEmail.mock.calls[0] as unknown[])[0]).toMatchObject({ pin: "4821", purpose: "enrollment", noPinDoors: ["Main Entrance"] });
  });
});
