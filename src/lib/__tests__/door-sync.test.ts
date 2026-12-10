import { describe, it, expect, vi, beforeEach } from "vitest";

const setUserActive = vi.fn();
vi.mock("@/lib/cosec", () => ({ setUserActive: (...a: unknown[]) => setUserActive(...a) }));

import { applyDoorChange, isDoorUnreachable, isSuperseded } from "../door-sync";

const updates: Record<string, unknown>[] = [];
// Minimal stand-in for the one chain door-sync uses on writes.
const admin = {
  from: () => ({
    update: (patch: Record<string, unknown>) => ({
      eq: async () => {
        updates.push(patch);
        return { error: null };
      },
    }),
  }),
} as never;

const args = { rowId: "r1", device: { ip: "x", port: 1, password: "p" }, cosecUserId: "U1", active: false };

beforeEach(() => {
  updates.length = 0;
  setUserActive.mockReset();
});

describe("isDoorUnreachable", () => {
  it("network failures are unreachable; device answers are not", () => {
    expect(isDoorUnreachable(new Error("fetch failed"))).toBe(true);
    expect(isDoorUnreachable(new Error("The operation was aborted due to timeout"))).toBe(true);
    expect(isDoorUnreachable(new Error("COSEC HTTP 401 for users"))).toBe(false);
    expect(isDoorUnreachable(new Error("COSEC error 14 in setUserActive"))).toBe(false);
  });
});

describe("applyDoorChange", () => {
  it("clears any queued change when the door accepts", async () => {
    setUserActive.mockImplementation(async () => {});
    expect(await applyDoorChange(admin, args)).toEqual({ synced: true, queued: false, error: null });
    expect(updates[0]).toMatchObject({ device_sync_pending_at: null });
  });

  it("queues when the door does not answer", async () => {
    setUserActive.mockImplementation(async () => { throw new Error("fetch failed"); });
    const r = await applyDoorChange(admin, args);
    expect(r.queued).toBe(true);
    expect(updates[0]).toMatchObject({ device_sync_active: false });
  });

  it("does not queue a refusal unless it is a revocation", async () => {
    setUserActive.mockImplementation(async () => { throw new Error("COSEC error 14 in x"); });
    expect((await applyDoorChange(admin, args)).queued).toBe(false);
    expect((await applyDoorChange(admin, { ...args, queueRejected: true })).queued).toBe(true);
  });
});

describe("isSuperseded", () => {
  it("drops a queued block once the person is no longer blocked, and the reverse", () => {
    expect(isSuperseded({ enrollment_status: "blocked", device_sync_active: false })).toBe(false);
    expect(isSuperseded({ enrollment_status: "biometric_enrolled", device_sync_active: false })).toBe(true);
    expect(isSuperseded({ enrollment_status: "biometric_enrolled", device_sync_active: true })).toBe(false);
    expect(isSuperseded({ enrollment_status: "blocked", device_sync_active: true })).toBe(true);
    expect(isSuperseded({ enrollment_status: "deleted", device_sync_active: false })).toBe(true);
  });
});
