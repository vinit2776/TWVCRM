import { describe, it, expect, vi, beforeEach } from "vitest";

const pushEnrollment = vi.hoisted(() => vi.fn());
const createEmployeeRecord = vi.hoisted(() => vi.fn());
vi.mock("@/lib/staff-enrollment", () => ({ pushEnrollment, logEnrollmentEvent: vi.fn() }));
vi.mock("@/lib/employee-record", () => ({ createEmployeeRecord }));

import { fakeDb, type Tables } from "./helpers/fake-db";
import { enrollPersonOnDoor } from "../staff-enroll-on-door";

const door = (id: string, loc: string, over = {}) => ({ id, location_id: loc, is_enabled: true, device_category: "entry_point", ...over });
const world = (): Tables => ({
  cosec_devices: [door("d6", "perungudi"), door("d1", "lgf"), door("d2", "lgf"), door("d9", "lgf", { device_category: "business_centre" })],
  employees: [{ id: "e1", is_active: true, crm_user_id: null }, { id: "e2", is_active: true, crm_user_id: "u2" }],
  users: [{ id: "u3", full_name: "Meera Nair", email: "m@x.in", phone: "999" }],
  employee_access_profiles: [{ id: "p1", is_default: true }],
  staff_enrollments: [],
  staff_enrollment_targets: [],
});
const run = (t: Tables, over = {}) => enrollPersonOnDoor(fakeDb(t) as never, { deviceId: "d6", alsoAtLocation: false, userId: "me", who: { employee_id: "e1" }, ...over });

beforeEach(() => {
  pushEnrollment.mockReset().mockResolvedValue({ ok: true, done: 1, failed: [] });
  createEmployeeRecord.mockReset().mockResolvedValue({ ok: true, employee: { id: "new1" } });
});

describe("enrollPersonOnDoor", () => {
  it("enrolls on the chosen door only, and pushes only that door", async () => {
    const t = world();
    const r = await run(t);
    expect(r).toMatchObject({ ok: true, added: 1 });
    expect(t.staff_enrollment_targets.map((x) => x.device_id)).toEqual(["d6"]);
    expect(pushEnrollment.mock.calls[0][2]).toMatchObject({ deviceIds: ["d6"], manual: true });
  });

  it("with the location tick, adds every entry door there but not conference rooms or other locations", async () => {
    const t = world();
    await run(t, { deviceId: "d1", alsoAtLocation: true });
    expect(t.staff_enrollment_targets.map((x) => x.device_id).sort()).toEqual(["d1", "d2"]);
  });

  it("adds a door to the person's live enrollment instead of making a second one, and never twice", async () => {
    const t = world();
    await run(t);
    await run(t, { deviceId: "d1" });
    expect(t.staff_enrollments).toHaveLength(1);
    expect(t.staff_enrollment_targets.map((x) => x.device_id).sort()).toEqual(["d1", "d6"]);
    const again = await run(t, { deviceId: "d1" });
    expect(again).toMatchObject({ ok: true, added: 0 });
    expect(t.staff_enrollment_targets).toHaveLength(2);
  });

  it("creates a linked staff record from a CRM user, or reuses the one already linked", async () => {
    const t = world();
    await run(t, { who: { crm_user_id: "u3" } });
    expect(createEmployeeRecord.mock.calls[0][1]).toMatchObject({ full_name: "Meera Nair", crm_user_id: "u3" });
    createEmployeeRecord.mockClear();
    const r = await run(t, { who: { crm_user_id: "u2" } });
    expect(createEmployeeRecord).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: true, employeeId: "e2" });
  });

  it("refuses a door that is disabled or not an entry point, and an inactive employee", async () => {
    const t = world();
    expect(await run(t, { deviceId: "d9" })).toMatchObject({ ok: false, status: 400 });
    t.employees[0].is_active = false;
    expect(await run(t)).toMatchObject({ ok: false, status: 400 });
  });
});
