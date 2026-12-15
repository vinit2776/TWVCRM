import { describe, it, expect, vi, beforeEach } from "vitest";

const provisionUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cosec", () => ({ provisionUser }));

import { fakeDb, type Tables } from "./helpers/fake-db";
import { isMissingUserError, reprovisionOnDevice } from "../cosec-reprovision";

const D006 = { device_ip: "6.6.6.6", device_port: 10600, device_password: "x", supports_biometric: true, supports_card: false, supports_pin: false };
const row = (over = {}) => ({ id: "a1", cosec_user_id: "Mabc", cosec_ref_id: 9291, user_type: "member", entity_id: "m1", access_pin: null, valid_until: null, ...over });
const world = (): Tables => ({
  contract_members: [{ id: "m1", name: "Sakthivel Nagarajan", contract_id: "c1" }],
  contracts: [{ id: "c1", end_date: "2027-03-31" }],
  employees: [{ id: "e1", full_name: "Priya Raman", crm_user_id: "u1" }],
  users: [{ id: "u1", is_active: true }],
  cosec_access_users: [{ id: "a1" }],
});

beforeEach(() => { provisionUser.mockReset(); });

describe("isMissingUserError", () => {
  it("matches only the device's code 13", () => {
    expect(isMissingUserError(new Error("The device does not have this person's user ID (device code 13)"))).toBe(true);
    expect(isMissingUserError(new Error("The device is busy (device code 16)"))).toBe(false);
    expect(isMissingUserError("x")).toBe(false);
  });
});

describe("reprovisionOnDevice", () => {
  it("re-sends a member inactive, with the contract end date and a 15 character name", async () => {
    provisionUser.mockResolvedValue(undefined);
    const err = await reprovisionOnDevice(fakeDb(world()) as never, row(), D006);
    expect(err).toBeNull();
    const p = provisionUser.mock.calls[0][1];
    expect(p).toMatchObject({ cosecUserId: "Mabc", cosecRefId: 9291, name: "Sakthivel Nagar", userActive: false });
    expect(p.validUntil.toISOString().slice(0, 10)).toBe("2027-03-31");
  });

  it("re-sends staff active unless the CRM login is inactive", async () => {
    provisionUser.mockResolvedValue(undefined);
    await reprovisionOnDevice(fakeDb(world()) as never, row({ user_type: "employee", entity_id: "e1" }), D006);
    expect(provisionUser.mock.calls[0][1]).toMatchObject({ userActive: true, byPassFinger: true });
    provisionUser.mockClear();
    const w = world(); w.users = [{ id: "u1", is_active: false }];
    await reprovisionOnDevice(fakeDb(w) as never, row({ user_type: "employee", entity_id: "e1" }), D006);
    expect(provisionUser.mock.calls[0][1]).toMatchObject({ userActive: false });
  });

  it("returns the device's message when the re-send fails", async () => {
    provisionUser.mockImplementation(() => Promise.reject(new Error("device offline")));
    const r = await reprovisionOnDevice(fakeDb(world()) as never, row(), D006);
    expect(r).toBe("device offline");
  });

  it("refuses other user types", async () => {
    expect(await reprovisionOnDevice(fakeDb(world()) as never, row({ user_type: "contract" }), D006)).toMatch(/Only members and staff/);
  });
});
