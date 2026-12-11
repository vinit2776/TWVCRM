import { describe, it, expect, vi, beforeEach } from "vitest";

const readCardOnce = vi.hoisted(() => vi.fn());
const setCardNumber = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cosec", () => ({
  readCardOnce, setCardNumber, provisionUser: vi.fn(), generatePin: () => "123456", employeeCosecId: (id: string) => `E${id}`,
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));

import { fakeDb, type Row, type Tables } from "./helpers/fake-db";
import { startCardRead, checkCardRead, CARD_WINDOW_SECONDS } from "../staff-card";

const dev = (id: string, over: Row = {}): Row => ({
  id, label: `dev-${id}`, device_ip: `${id}.0.0.1`, device_port: 80, device_password: "x", is_enabled: true,
  supports_biometric: true, supports_card: true, supports_pin: true, ...over,
});
const D6 = dev("d6", { supports_card: false, supports_pin: false }); // fingerprint only, cards off
const D1 = dev("d1", { supports_biometric: false });                 // card + keypad
const D2 = dev("d2", { supports_biometric: false });

function world(over: Partial<Tables> = {}): Tables {
  return {
    staff_enrollments: [{ id: "e1", employee_id: "emp1", pushed_at: "2026-12-09T10:00:00.000Z", cancelled_at: null }],
    employees: [{ id: "emp1", full_name: "Priya Raman", nfc_card_number: null }, { id: "emp2", full_name: "Karthik S", nfc_card_number: "AAAA1111" }],
    cosec_devices: [D6, D1, D2],
    staff_enrollment_targets: [
      { id: "t6", enrollment_id: "e1", device_id: "d6", state: "done", attempts: 1, last_error: null },
      { id: "t1", enrollment_id: "e1", device_id: "d1", state: "done", attempts: 1, last_error: null },
      { id: "t2", enrollment_id: "e1", device_id: "d2", state: "done", attempts: 1, last_error: null },
    ],
    cosec_access_users: [
      { id: "a6", entity_id: "emp1", user_type: "employee", device_id: "d6", enrollment_status: "fully_enrolled" },
      { id: "a1", entity_id: "emp1", user_type: "employee", device_id: "d1", enrollment_status: "provisioned" },
      { id: "a2", entity_id: "emp1", user_type: "employee", device_id: "d2", enrollment_status: "biometric_enrolled" },
    ],
    staff_enrollment_events: [],
    ...over,
  };
}
const db = (t: Tables) => fakeDb(t, { unique: { employees: ["nfc_card_number"] } });

beforeEach(() => { readCardOnce.mockReset(); setCardNumber.mockReset(); readCardOnce.mockResolvedValue(null); setCardNumber.mockResolvedValue(undefined); });

describe("startCardRead", () => {
  it("clears a stale tap, opens a 60 s window and records it", async () => {
    const t = world();
    const res = await startCardRead(db(t), "e1", "d1", "u1");
    expect(res).toMatchObject({ ok: true, windowSeconds: CARD_WINDOW_SECONDS });
    expect(readCardOnce).toHaveBeenCalledTimes(1);
    const ev = t.staff_enrollment_events.find((e) => e.kind === "card_read_started")!;
    expect(ev.data).toMatchObject({ device_id: "d1" });
    expect(new Date((ev.data as { expires_at: string }).expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  it("refuses before the push, for a door with cards off, a target not done, a suspended person, and an unknown device", async () => {
    const unpushed = world(); unpushed.staff_enrollments[0].pushed_at = null;
    expect(await startCardRead(db(unpushed), "e1", "d1", "u1")).toMatchObject({ ok: false, status: 422 });
    expect(await startCardRead(db(world()), "e1", "d6", "u1")).toMatchObject({ ok: false, error: "Cards are switched off at this door" });

    const pending = world(); pending.staff_enrollment_targets[1].state = "failed";
    expect(await startCardRead(db(pending), "e1", "d1", "u1")).toMatchObject({ ok: false, error: "The person is not on that device yet" });

    const blocked = world(); blocked.cosec_access_users[1].enrollment_status = "blocked";
    expect(await startCardRead(db(blocked), "e1", "d1", "u1")).toMatchObject({ ok: false });

    expect(await startCardRead(db(world()), "e1", "nope", "u1")).toMatchObject({ ok: false, status: 404 });
    expect(readCardOnce).not.toHaveBeenCalled();
  });

  it("does not open a window when the device cannot be reached", async () => {
    readCardOnce.mockRejectedValue(new Error("timeout"));
    const t = world();
    const res = await startCardRead(db(t), "e1", "d1", "u1");
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect(t.staff_enrollment_events).toHaveLength(0);
  });
});

describe("checkCardRead", () => {
  const opened = (t: Tables, expiresInMs: number, deviceId = "d1") =>
    t.staff_enrollment_events.push({
      id: "ev", enrollment_id: "e1", kind: "card_read_started", device_id: deviceId,
      data: { device_id: deviceId, expires_at: new Date(Date.now() + expiresInMs).toISOString() }, created_at: "2020-01-01T00:00:00.000Z",
    });

  it("is idle with no window, and keeps waiting while no card is tapped", async () => {
    expect(await checkCardRead(db(world()), "e1", "u1")).toEqual({ state: "idle" });
    const t = world(); opened(t, 30000);
    expect(await checkCardRead(db(t), "e1", "u1")).toMatchObject({ state: "waiting" });
    readCardOnce.mockRejectedValue(new Error("timeout"));
    expect(await checkCardRead(db(t), "e1", "u1")).toMatchObject({ state: "waiting", deviceError: "timeout" });
  });

  it("saves the card on the person and sets it only on doors that use cards, keeping a fingerprint", async () => {
    const t = world(); opened(t, 30000);
    readCardOnce.mockResolvedValue({ cardNumber: "04A37C19", cardType: "x" });
    const res = await checkCardRead(db(t), "e1", "u1");
    expect(res).toMatchObject({ state: "saved", cardLast4: "7C19", devicesSet: 2, devicesFailed: [] });

    expect(t.employees.find((e) => e.id === "emp1")!.nfc_card_number).toBe("04A37C19");
    expect(setCardNumber.mock.calls.map((c) => c[0].ip).sort()).toEqual(["d1.0.0.1", "d2.0.0.1"]);
    const row = (id: string) => t.cosec_access_users.find((r) => r.id === id)!;
    expect(row("a1")).toMatchObject({ enrollment_status: "card_enrolled", nfc_card_number: "04A37C19" });
    expect(row("a2").enrollment_status).toBe("fully_enrolled");
    expect(row("a6")).toMatchObject({ enrollment_status: "fully_enrolled" });
    expect(row("a6").nfc_card_number).toBeUndefined();

    // the window is over once saved
    expect(await checkCardRead(db(t), "e1", "u1")).toEqual({ state: "idle" });
  });

  it("reports a door that could not take the card and queues it for retry", async () => {
    setCardNumber.mockImplementation(async (d: { ip: string }) => { if (d.ip === "d2.0.0.1") throw new Error("offline"); });
    const t = world(); opened(t, 30000);
    readCardOnce.mockResolvedValue({ cardNumber: "04A37C19", cardType: "x" });
    const res = await checkCardRead(db(t), "e1", "u1");
    expect(res).toMatchObject({ state: "saved", devicesSet: 1, devicesFailed: ["dev-d2"] });
    expect(t.staff_enrollment_targets.find((x) => x.device_id === "d2")).toMatchObject({ state: "failed" });
    expect(t.cosec_access_users.find((r) => r.id === "a2")!.enrollment_status).toBe("biometric_enrolled");
  });

  it("refuses a card that already belongs to someone else", async () => {
    const t = world(); opened(t, 30000);
    readCardOnce.mockResolvedValue({ cardNumber: "AAAA1111", cardType: "x" });
    const res = await checkCardRead(db(t), "e1", "u1");
    expect(res).toEqual({ state: "error", error: "This card is already assigned to Karthik S" });
    expect(t.employees.find((e) => e.id === "emp1")!.nfc_card_number).toBeNull();
    expect(setCardNumber).not.toHaveBeenCalled();
  });

  it("expires a window that ran out, once", async () => {
    const t = world(); opened(t, -1000);
    expect(await checkCardRead(db(t), "e1", "u1")).toEqual({ state: "expired" });
    expect(readCardOnce).not.toHaveBeenCalled();
    expect(await checkCardRead(db(t), "e1", "u1")).toEqual({ state: "idle" });
  });
});
