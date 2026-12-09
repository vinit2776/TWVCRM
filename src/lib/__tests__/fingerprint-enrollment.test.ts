/**
 * Fingerprint enrollment started from the CRM, for doors with no keypad:
 * the device call, who may start it, and how its completion is detected.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const m = vi.hoisted(() => ({
  role: "admin" as string,
  active: true,
  row: null as Record<string, unknown> | null,
  startFingerEnrollment: vi.fn(async () => undefined),
  getUserDetailsByRefId: vi.fn(),
  setUserActive: vi.fn(async () => undefined),
  updates: [] as Record<string, unknown>[],
  audit: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({ logAudit: m.audit }));
vi.mock("@/lib/cosec", async () => {
  const actual = await vi.importActual<typeof import("../cosec")>("../cosec");
  return {
    ...actual,
    startFingerEnrollment: m.startFingerEnrollment,
    getUserDetailsByRefId: m.getUserDetailsByRefId,
    setUserActive: m.setUserActive,
  };
});
vi.mock("@/lib/supabase/server", () => {
  const chain = (data: unknown, onUpdate?: (p: Record<string, unknown>) => void) => {
    const b: Record<string, unknown> = {};
    for (const k of ["select", "eq", "neq", "in", "not"]) b[k] = () => b;
    b.update = (p: Record<string, unknown>) => { onUpdate?.(p); return b; };
    b.single = async () => ({ data });
    b.maybeSingle = async () => ({ data });
    b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data }).then(res);
    return b;
  };
  return {
    createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "auth-1" } } }) } }),
    createAdminClient: () => ({
      from: (table: string) => {
        if (table === "users") return chain({ id: "u1", role: m.role, is_active: m.active });
        if (table === "cosec_access_users") return chain(m.row, (p) => m.updates.push(p));
        if (table === "contract_members") return chain({ contract_id: "c1" });
        return chain(null);
      },
    }),
  };
});

import { startFingerEnrollment, parseUserDetails } from "../cosec";
import { statusAfterFingerprint } from "../fingerprint-enrollment";
import { POST as start } from "@/app/api/cosec/start-fingerprint-enrollment/route";
import { GET as status } from "@/app/api/cosec/fingerprint-enrollment-status/route";
import type { NextRequest } from "next/server";

const ID = "7b0f5a1e-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
const post = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;
const get = (id: string | null) => ({ nextUrl: { searchParams: { get: () => id } } }) as unknown as NextRequest;
const noKeypadDoor = { label: "Main Entrance", device_ip: "1.1.1.1", device_port: 10600, device_password: "x", is_enabled: true, supports_biometric: true, supports_card: false, supports_pin: false };
const accessRow = (over: Record<string, unknown> = {}) => ({
  id: ID, cosec_user_id: "Mabc", cosec_ref_id: 123, enrollment_status: "provisioned", user_type: "member", entity_id: "mem1",
  card_enrolled_at: null, biometric_enrolled_at: null, device: noKeypadDoor, ...over,
});

beforeEach(() => {
  m.role = "admin"; m.active = true; m.row = accessRow(); m.updates.length = 0;
  m.startFingerEnrollment.mockClear(); m.getUserDetailsByRefId.mockReset(); m.setUserActive.mockClear(); m.audit.mockClear();
});

describe("startFingerEnrollment (device call)", () => {
  const device = { ip: "1.2.3.4", port: 10600, password: "p" };
  afterEach(() => vi.unstubAllGlobals());

  // The real function, not the route mock.
  async function realStart(body: string, status = 200) {
    const actual = await vi.importActual<typeof import("../cosec")>("../cosec");
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { urls.push(url); return new Response(body, { status }); }));
    const run = () => actual.startFingerEnrollment(device, "Mabc");
    return { run, urls };
  }

  it("calls enrolluser for a fingerprint and accepts code 0", async () => {
    const { run, urls } = await realStart("Response-Code=0");
    await expect(run()).resolves.toBeUndefined();
    expect(urls[0]).toContain("/device.cgi/enrolluser?");
    expect(urls[0]).toContain("action=enroll");
    expect(urls[0]).toContain("user-id=Mabc");
    expect(urls[0]).toContain("type=2");
  });

  it("turns a device refusal into plain words that keep the code", async () => {
    await expect((await realStart("Response-Code=16")).run()).rejects.toThrow("The device is busy, try again in a moment (device code 16)");
    await expect((await realStart("Response-Code=22")).run()).rejects.toThrow(/device code 22/);
    await expect((await realStart("Response-Code=99")).run()).rejects.toThrow("The device refused the request (device code 99)");
  });

  it("is exported (the route mock hides it above)", () => {
    expect(typeof startFingerEnrollment).toBe("function");
  });
});

describe("parseUserDetails finger count", () => {
  it("is null when the firmware reports none, a number when it does", () => {
    expect(parseUserDetails("<user-id>E1</user-id>")?.fingerCount).toBeNull();
    expect(parseUserDetails("<user-id>E1</user-id><no-of-finger>1</no-of-finger>")?.fingerCount).toBe(1);
  });
});

describe("statusAfterFingerprint", () => {
  it("keeps a card the person already has", () => {
    expect(statusAfterFingerprint({ enrollment_status: "provisioned", card_enrolled_at: null })).toBe("biometric_enrolled");
    expect(statusAfterFingerprint({ enrollment_status: "card_enrolled", card_enrolled_at: null })).toBe("fully_enrolled");
    expect(statusAfterFingerprint({ enrollment_status: "provisioned", card_enrolled_at: "2026-12-01" })).toBe("fully_enrolled");
  });
});

describe("POST start-fingerprint-enrollment", () => {
  it("refuses a role that may not start an enrollment", async () => {
    m.role = "sales_rep";
    expect((await start(post({ access_user_id: ID, confirm_present: true }))).status).toBe(403);
    expect(m.startFingerEnrollment).not.toHaveBeenCalled();
  });

  it("requires confirmation that the person is at the reader", async () => {
    const res = await start(post({ access_user_id: ID }));
    expect(res.status).toBe(400);
    expect(m.startFingerEnrollment).not.toHaveBeenCalled();
  });

  it("refuses a door with no fingerprint reader and a blocked person", async () => {
    m.row = accessRow({ device: { ...noKeypadDoor, supports_biometric: false } });
    expect((await start(post({ access_user_id: ID, confirm_present: true }))).status).toBe(422);
    m.row = accessRow({ enrollment_status: "blocked" });
    expect((await start(post({ access_user_id: ID, confirm_present: true }))).status).toBe(422);
    expect(m.startFingerEnrollment).not.toHaveBeenCalled();
  });

  it("starts the enrollment, audits it against the contract, and returns the window", async () => {
    const res = await start(post({ access_user_id: ID, confirm_present: true }));
    expect(res.status).toBe(200);
    expect((await res.json()).windowSeconds).toBe(60);
    expect(m.startFingerEnrollment).toHaveBeenCalledTimes(1);
    expect(m.audit.mock.calls[0][1]).toMatchObject({ entityType: "contract", entityId: "c1", performedBy: "u1" });
  });

  it("passes the device's refusal back as a 422", async () => {
    m.startFingerEnrollment.mockRejectedValueOnce(new Error("The device is busy, try again in a moment (device code 16)"));
    const res = await start(post({ access_user_id: ID, confirm_present: true }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/busy/);
  });
});

describe("GET fingerprint-enrollment-status", () => {
  it("answers from the record without touching the device when already enrolled", async () => {
    m.row = accessRow({ biometric_enrolled_at: "2026-12-09" });
    expect(await (await status(get(ID))).json()).toMatchObject({ enrolled: true, source: "recorded" });
    expect(m.getUserDetailsByRefId).not.toHaveBeenCalled();
  });

  it("asks the device, and on a finger activates the person and records it", async () => {
    m.getUserDetailsByRefId.mockResolvedValue({ cosecUserId: "Mabc", fingerCount: 1 });
    expect(await (await status(get(ID))).json()).toMatchObject({ enrolled: true, source: "device" });
    expect(m.setUserActive).toHaveBeenCalledWith(expect.anything(), "Mabc", true);
    expect(m.updates[0]).toMatchObject({ enrollment_status: "biometric_enrolled" });
  });

  it("keeps waiting when the device shows no finger yet", async () => {
    m.getUserDetailsByRefId.mockResolvedValue({ cosecUserId: "Mabc", fingerCount: 0 });
    expect(await (await status(get(ID))).json()).toEqual({ enrolled: false, liveCheckAvailable: true });
    expect(m.setUserActive).not.toHaveBeenCalled();
  });

  it("says so when this firmware reports no finger count, and when the device cannot be reached", async () => {
    m.getUserDetailsByRefId.mockResolvedValue({ cosecUserId: "Mabc", fingerCount: null });
    expect(await (await status(get(ID))).json()).toEqual({ enrolled: false, liveCheckAvailable: false });
    m.getUserDetailsByRefId.mockRejectedValue(new Error("COSEC HTTP 401 for users"));
    expect(await (await status(get(ID))).json()).toMatchObject({ enrolled: false, deviceError: "COSEC HTTP 401 for users" });
  });

  it("rejects a missing or malformed id", async () => {
    expect((await status(get(null))).status).toBe(400);
    expect((await status(get("nope"))).status).toBe(400);
  });
});
