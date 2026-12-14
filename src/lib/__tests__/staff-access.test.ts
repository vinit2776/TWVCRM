import { describe, it, expect, vi, beforeEach } from "vitest";

const setUserActive = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cosec", () => ({ setUserActive }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));

import {
  restoredStatus, suspendEmployeeAccess, restoreEmployeeAccess, applyUserActiveChange, retryPendingSuspensions,
} from "../staff-access";

type Row = Record<string, unknown>;

/** Minimal in-memory stand-in for the supabase client: select/eq/neq/not/in/update/maybeSingle. */
function fakeAdmin(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let patch: Row | null = null;
    const b: Record<string, unknown> = {};
    const apply = () => {
      if (patch) { for (const r of rows) Object.assign(r, patch); }
      return { data: patch ? null : rows, error: null };
    };
    b.select = () => b;
    b.update = (p: Row) => { patch = p; return b; };
    b.eq = (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return b; };
    b.neq = (c: string, v: unknown) => { rows = rows.filter((r) => r[c] !== v); return b; };
    b.not = (c: string, _op: string, v: unknown) => { rows = rows.filter((r) => r[c] !== v); return b; };
    b.in = (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return b; };
    b.maybeSingle = async () => ({ data: rows[0] ?? null });
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(apply()).then(res);
    return b;
  };
  return { from } as never;
}

const dev = (label: string) => ({ label, device_ip: "1.1.1.1", device_port: 80, device_password: "x" });
const access = (id: string, over: Row = {}): Row => ({
  id, entity_id: "emp1", user_type: "employee", cosec_user_id: `E${id}`, enrollment_status: "fully_enrolled",
  biometric_enrolled_at: "2026-01-01", card_enrolled_at: "2026-01-02", blocked_reason: null, suspend_pending_at: null,
  device: dev(`dev-${id}`), ...over,
});

beforeEach(() => { setUserActive.mockReset(); });

describe("restoredStatus", () => {
  it("rebuilds the status from what was recorded", () => {
    expect(restoredStatus({ biometric_enrolled_at: "x", card_enrolled_at: "y" })).toBe("fully_enrolled");
    expect(restoredStatus({ biometric_enrolled_at: "x", card_enrolled_at: null })).toBe("biometric_enrolled");
    expect(restoredStatus({ biometric_enrolled_at: null, card_enrolled_at: "y" })).toBe("card_enrolled");
    expect(restoredStatus({ biometric_enrolled_at: null, card_enrolled_at: null })).toBe("provisioned");
  });
});

describe("suspendEmployeeAccess", () => {
  it("suspends reachable devices and marks an unreachable one pending", async () => {
    setUserActive.mockImplementation(async (d: unknown, id: string) => { if (id === "E2") throw new Error("COSEC HTTP 401"); });
    const rows = [access("1"), access("2")];
    const res = await suspendEmployeeAccess(fakeAdmin({ cosec_access_users: rows }), "emp1", null);
    expect(res.done).toBe(1);
    expect(res.failed).toEqual([{ device: "dev-2", error: "COSEC HTTP 401" }]);
    expect(rows[0]).toMatchObject({ enrollment_status: "blocked", blocked_reason: "crm_user_inactive", suspend_pending_at: null });
    expect(rows[1].enrollment_status).toBe("fully_enrolled");
    expect(rows[1].suspend_pending_at).toBeTruthy();
  });

  it("leaves a manually blocked row alone", async () => {
    const rows = [access("1", { enrollment_status: "blocked", blocked_reason: null })];
    await suspendEmployeeAccess(fakeAdmin({ cosec_access_users: rows }), "emp1", null);
    expect(setUserActive).not.toHaveBeenCalled();
    expect(rows[0].blocked_reason).toBeNull();
  });
});

describe("restoreEmployeeAccess", () => {
  it("restores only CRM suspensions, back to the earlier status, and never a manual block", async () => {
    const rows = [
      access("1", { enrollment_status: "blocked", blocked_reason: "crm_user_inactive" }),
      access("2", { enrollment_status: "blocked", blocked_reason: null }),
    ];
    const res = await restoreEmployeeAccess(fakeAdmin({ cosec_access_users: rows }), "emp1", null);
    expect(res.done).toBe(1);
    expect(setUserActive).toHaveBeenCalledTimes(1);
    expect(rows[0]).toMatchObject({ enrollment_status: "fully_enrolled", blocked_reason: null, blocked_at: null });
    expect(rows[1].enrollment_status).toBe("blocked");
  });

  it("keeps the suspension and reports it when the device cannot be reached", async () => {
    setUserActive.mockRejectedValue(new Error("timeout"));
    const rows = [access("1", { enrollment_status: "blocked", blocked_reason: "crm_user_inactive" })];
    const res = await restoreEmployeeAccess(fakeAdmin({ cosec_access_users: rows }), "emp1", null);
    expect(res.failed).toHaveLength(1);
    expect(rows[0].enrollment_status).toBe("blocked");
  });
});

describe("applyUserActiveChange", () => {
  it("does nothing for a CRM user who is not linked to a staff record", async () => {
    const res = await applyUserActiveChange(fakeAdmin({ employees: [], cosec_access_users: [] }), "u1", false, null);
    expect(res).toBeNull();
    expect(setUserActive).not.toHaveBeenCalled();
  });

  it("suspends the linked staff member when the user is deactivated", async () => {
    const rows = [access("1")];
    const res = await applyUserActiveChange(
      fakeAdmin({ employees: [{ id: "emp1", crm_user_id: "u1" }], cosec_access_users: rows }), "u1", false, null);
    expect(res).toMatchObject({ employeeId: "emp1", action: "suspended", done: 1 });
    expect(rows[0].enrollment_status).toBe("blocked");
  });
});

describe("retryPendingSuspensions", () => {
  it("retries while the user is inactive and clears the mark once the user is active again", async () => {
    const rows = [
      access("1", { suspend_pending_at: "2026-12-09", entity_id: "emp1" }),
      access("2", { suspend_pending_at: "2026-12-09", entity_id: "emp2" }),
    ];
    const admin = fakeAdmin({
      cosec_access_users: rows,
      employees: [{ id: "emp1", crm_user_id: "u1" }, { id: "emp2", crm_user_id: "u2" }],
      users: [{ id: "u1", is_active: false }, { id: "u2", is_active: true }],
    });
    const res = await retryPendingSuspensions(admin);
    expect(res).toEqual({ retried: 1, stillFailing: 0 });
    expect(rows[0]).toMatchObject({ enrollment_status: "blocked", suspend_pending_at: null });
    expect(rows[1]).toMatchObject({ enrollment_status: "fully_enrolled", suspend_pending_at: null });
  });
});
