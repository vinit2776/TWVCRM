import { describe, it, expect, vi, beforeEach } from "vitest";

const provisionUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cosec", () => ({
  provisionUser,
  employeeCosecId: (id: string) => `E${id}`,
  generatePin: () => "123456",
}));

import { fakeDb, type Tables } from "./helpers/fake-db";
import { deriveStage, pushEnrollment, retryStaffEnrollments, skipEnrollmentDevice, MAX_AUTO_ATTEMPTS } from "../staff-enrollment";

const D006 = { id: "d6", label: "TWV-D-006", device_ip: "6.6.6.6", device_port: 10600, device_password: "x", is_enabled: true, supports_biometric: true, supports_card: false, supports_pin: false };
const D001 = { id: "d1", label: "TWV-D-001", device_ip: "1.1.1.1", device_port: 80, device_password: "x", is_enabled: true, supports_biometric: false, supports_card: true, supports_pin: true };

function world(over: Partial<Tables> = {}): Tables {
  return {
    staff_enrollments: [{ id: "e1", employee_id: "emp1", access_profile_id: "p1", valid_until: null, pushed_at: null, cancelled_at: null }],
    employees: [{ id: "emp1", full_name: "Priya Raman", cosec_ref_id: 50123, nfc_card_number: null, is_active: true, crm_user_id: null }],
    employee_access_profiles: [{ id: "p1", cosec_user_group: 3 }],
    staff_enrollment_targets: [
      { id: "t6", enrollment_id: "e1", device_id: "d6", state: "pending", attempts: 0, last_error: null, device: D006 },
      { id: "t1", enrollment_id: "e1", device_id: "d1", state: "pending", attempts: 0, last_error: null, device: D001 },
    ],
    cosec_access_users: [],
    staff_enrollment_events: [],
    users: [],
    cosec_devices: [D006, D001],
    ...over,
  };
}

beforeEach(() => { provisionUser.mockReset(); provisionUser.mockResolvedValue(undefined); });

describe("deriveStage", () => {
  const base = { pushed_at: "2026-12-09", cancelled_at: null, targets: [{ state: "done" }], accessStatuses: ["provisioned"] };
  it("walks from not pushed to fingerprint", () => {
    expect(deriveStage({ ...base, pushed_at: null })).toBe("not_pushed");
    expect(deriveStage({ ...base, targets: [{ state: "done" }, { state: "failed" }] })).toBe("partial");
    expect(deriveStage(base)).toBe("on_devices");
    expect(deriveStage({ ...base, accessStatuses: ["provisioned", "card_enrolled"] })).toBe("card_saved");
    expect(deriveStage({ ...base, accessStatuses: ["fully_enrolled"] })).toBe("fingerprint");
    expect(deriveStage({ ...base, accessStatuses: ["provisioned"], verified: true })).toBe("verified");
    expect(deriveStage({ ...base, targets: [{ state: "failed" }], verified: true })).toBe("partial");
    expect(deriveStage({ ...base, cancelled_at: "2026-12-09" })).toBe("cancelled");
  });
  it("treats no targets as partial", () => {
    expect(deriveStage({ ...base, targets: [] })).toBe("partial");
  });
});

describe("pushEnrollment", () => {
  it("issues one PIN, sends it only to doors with a keypad, and uses the profile's group", async () => {
    const t = world();
    const res = await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(res).toMatchObject({ ok: true, done: 2, failed: [] });

    const byIp = (ip: string) => provisionUser.mock.calls.find((c) => c[0].ip === ip)![1];
    expect(byIp("1.1.1.1").pin).toBe("123456");
    expect(byIp("6.6.6.6").pin).toBeUndefined();
    expect(byIp("6.6.6.6").userGroup).toBe(3);
    expect(byIp("6.6.6.6").selfEnrollmentEnable).toBe(false);

    const rows = t.cosec_access_users;
    expect(rows.find((r) => r.device_id === "d6")!.access_pin).toBeNull();
    expect(rows.find((r) => r.device_id === "d1")!.access_pin).toBe("123456");
    expect(t.staff_enrollments[0].pushed_at).toBeTruthy();
    expect(t.staff_enrollment_targets.every((x) => x.state === "done")).toBe(true);
  });

  it("issues no PIN at all when no door has a keypad", async () => {
    const t = world({ staff_enrollment_targets: [{ id: "t6", enrollment_id: "e1", device_id: "d6", state: "pending", attempts: 0, last_error: null, device: D006 }] });
    await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(provisionUser.mock.calls[0][1].pin).toBeUndefined();
    expect(t.cosec_access_users[0].access_pin).toBeNull();
  });

  it("marks a failing device, keeps the others, logs the failure once, and retries only the failed one", async () => {
    provisionUser.mockImplementation(async (d: { ip: string }) => { if (d.ip === "1.1.1.1") throw new Error("timeout"); });
    const t = world();
    const first = await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(first.done).toBe(1);
    expect(first.failed).toEqual([{ deviceId: "d1", label: "TWV-D-001", error: "timeout" }]);
    const failed = t.staff_enrollment_targets.find((x) => x.id === "t1")!;
    expect(failed).toMatchObject({ state: "failed", attempts: 1, last_error: "timeout" });

    await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(t.staff_enrollment_events.filter((e) => e.kind === "device_failed")).toHaveLength(1);
    expect(provisionUser.mock.calls.filter((c) => c[0].ip === "6.6.6.6")).toHaveLength(1);

    provisionUser.mockResolvedValue(undefined);
    const third = await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(third).toMatchObject({ done: 1, failed: [] });
    expect(failed.state).toBe("done");
  });

  it("does not downgrade a device that already has a fingerprint", async () => {
    const t = world({ cosec_access_users: [{ device_id: "d6", cosec_user_id: "Eemp1", entity_id: "emp1", user_type: "employee", enrollment_status: "fully_enrolled", access_pin: null }] });
    await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(t.cosec_access_users.find((r) => r.device_id === "d6")!.enrollment_status).toBe("fully_enrolled");
  });

  it("creates the person inactive and blocked when their linked CRM login is inactive", async () => {
    const t = world({
      employees: [{ id: "emp1", full_name: "Priya Raman", cosec_ref_id: 50123, nfc_card_number: null, is_active: true, crm_user_id: "u1" }],
      users: [{ id: "u1", is_active: false }],
    });
    await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(provisionUser.mock.calls.every((c) => c[1].userActive === false)).toBe(true);
    expect(t.cosec_access_users.every((r) => r.enrollment_status === "blocked" && r.blocked_reason === "crm_user_inactive")).toBe(true);
  });

  it("refuses a cancelled enrollment and an inactive employee", async () => {
    const cancelled = world();
    cancelled.staff_enrollments[0].cancelled_at = "2026-12-09";
    expect(await pushEnrollment(fakeDb(cancelled), "e1", { manual: true, performedBy: null })).toMatchObject({ ok: false });

    const inactive = world();
    inactive.employees[0].is_active = false;
    expect(await pushEnrollment(fakeDb(inactive), "e1", { manual: true, performedBy: null })).toMatchObject({ ok: false, error: "Employee is inactive" });
    expect(provisionUser).not.toHaveBeenCalled();
  });

  it("skips targets past the automatic attempt limit unless pushed manually", async () => {
    const t = world();
    t.staff_enrollment_targets[1].attempts = MAX_AUTO_ATTEMPTS;
    t.staff_enrollment_targets[1].state = "failed";
    await pushEnrollment(fakeDb(t), "e1", { manual: false, performedBy: null });
    expect(provisionUser.mock.calls.map((c) => c[0].ip)).toEqual(["6.6.6.6"]);
    await pushEnrollment(fakeDb(t), "e1", { manual: true, performedBy: null });
    expect(provisionUser.mock.calls.map((c) => c[0].ip)).toContain("1.1.1.1");
  });
});

describe("retryStaffEnrollments", () => {
  it("gives a newly added device to every pushed enrollment and pushes it", async () => {
    const t = world({
      staff_enrollments: [{ id: "e1", employee_id: "emp1", access_profile_id: "p1", valid_until: null, created_at: "2026-12-09T10:00:00Z", pushed_at: "2026-12-09", cancelled_at: null }],
      staff_enrollment_targets: [{ id: "t6", enrollment_id: "e1", device_id: "d6", state: "done", attempts: 1, last_error: null, device: D006 }],
      cosec_devices: [
        { ...D006, device_category: "entry_point", location_id: "L1", created_at: "2026-12-01T00:00:00Z" },
        { ...D001, device_category: "entry_point", location_id: "L1", created_at: "2026-12-10T00:00:00Z" },
      ],
    });
    const db = fakeDb(t);
    const res = await retryStaffEnrollments(db);
    expect(res.backfilled).toBe(1);
    expect(t.staff_enrollment_targets.find((x) => x.device_id === "d1")!.state).toBe("done");
    expect(t.staff_enrollment_events.some((e) => e.kind === "device_added")).toBe(true);
  });

  it("does not add a new door in a location the person is not enrolled at", async () => {
    const t = world({
      staff_enrollments: [{ id: "e1", employee_id: "emp1", access_profile_id: "p1", valid_until: null, created_at: "2026-12-09T10:00:00Z", pushed_at: "2026-12-09", cancelled_at: null }],
      staff_enrollment_targets: [{ id: "t6", enrollment_id: "e1", device_id: "d6", state: "done", attempts: 1, last_error: null, device: D006 }],
      cosec_devices: [
        { ...D006, device_category: "entry_point", location_id: "L1", created_at: "2026-12-01T00:00:00Z" },
        { ...D001, device_category: "entry_point", location_id: "L2", created_at: "2026-12-10T00:00:00Z" },
      ],
    });
    const res = await retryStaffEnrollments(fakeDb(t));
    expect(res.backfilled).toBe(0);
    expect(t.staff_enrollment_targets.map((x) => x.device_id)).toEqual(["d6"]);
  });

  it("never adds a door that was left unticked", async () => {
    const t = world({
      staff_enrollments: [{ id: "e1", employee_id: "emp1", access_profile_id: "p1", valid_until: null, created_at: "2026-12-09T10:00:00Z", pushed_at: "2026-12-09", cancelled_at: null }],
      staff_enrollment_targets: [{ id: "t6", enrollment_id: "e1", device_id: "d6", state: "done", attempts: 1, last_error: null, device: D006 }],
      cosec_devices: [
        { ...D006, device_category: "entry_point", created_at: "2026-12-01T00:00:00Z" },
        { ...D001, device_category: "entry_point", created_at: "2026-12-01T00:00:00Z" },
      ],
    });
    const res = await retryStaffEnrollments(fakeDb(t));
    expect(res.backfilled).toBe(0);
    expect(t.staff_enrollment_targets.map((x) => x.device_id)).toEqual(["d6"]);
    expect(provisionUser).not.toHaveBeenCalled();
  });

  it("does nothing for unpushed or cancelled enrollments", async () => {
    const t = world();
    expect(await retryStaffEnrollments(fakeDb(t))).toEqual({ backfilled: 0, retried: 0, stillFailing: 0 });
    expect(provisionUser).not.toHaveBeenCalled();
  });
});

describe("skipEnrollmentDevice", () => {
  it("drops a door that has not taken the person once another door has, and notes it", async () => {
    const t = world();
    t.staff_enrollment_targets[0].state = "done";
    const r = await skipEnrollmentDevice(fakeDb(t) as never, "e1", "d1", "u1");
    expect(r).toEqual({ ok: true });
    expect(t.staff_enrollment_targets.map((x) => x.device_id)).toEqual(["d6"]);
    expect(t.staff_enrollment_events.some((e) => e.kind === "device_skipped")).toBe(true);
  });
  it("refuses a door the person is already on", async () => {
    const t = world();
    t.staff_enrollment_targets.forEach((x) => { x.state = "done"; });
    expect(await skipEnrollmentDevice(fakeDb(t) as never, "e1", "d1", null)).toMatchObject({ ok: false, status: 422 });
  });
  it("refuses when no other door has the person yet", async () => {
    const t = world();
    expect(await skipEnrollmentDevice(fakeDb(t) as never, "e1", "d1", null)).toMatchObject({ ok: false, status: 422 });
    expect(t.staff_enrollment_targets).toHaveLength(2);
  });
  it("404s for a door not in the enrollment", async () => {
    expect(await skipEnrollmentDevice(fakeDb(world()) as never, "e1", "nope", null)).toMatchObject({ ok: false, status: 404 });
  });
});
