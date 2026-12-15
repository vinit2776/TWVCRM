import { describe, it, expect, vi } from "vitest";
import { fakeDb, type Tables } from "./helpers/fake-db";
import { recordEnrollmentEvent, recordEnrollmentEventFor } from "../enrollment-events";

const world = (): Tables => ({ cosec_access_users: [{ id: "a1", device_id: "d6", cosec_user_id: "Mabc" }], cosec_enrollment_events: [] });

describe("recordEnrollmentEvent", () => {
  it("writes who, what and a note", async () => {
    const t = world();
    await recordEnrollmentEvent(fakeDb(t) as never, { accessUserId: "a1", kind: "card_issued", detail: "Card 04A1", performedBy: "u1" });
    expect(t.cosec_enrollment_events).toMatchObject([{ access_user_id: "a1", kind: "card_issued", detail: "Card 04A1", performed_by: "u1" }]);
  });

  it("with once, notes a repeatable event a single time", async () => {
    const t = world();
    for (let i = 0; i < 3; i++) await recordEnrollmentEvent(fakeDb(t) as never, { accessUserId: "a1", kind: "fingerprint_enrolled", once: true });
    expect(t.cosec_enrollment_events).toHaveLength(1);
  });

  it("finds the row by door and door-side user ID", async () => {
    const t = world();
    await recordEnrollmentEventFor(fakeDb(t) as never, { deviceId: "d6", cosecUserId: "Mabc", kind: "sent_to_door" });
    expect(t.cosec_enrollment_events).toMatchObject([{ access_user_id: "a1", kind: "sent_to_door", performed_by: null }]);
  });

  it("never throws, even when the database misbehaves", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordEnrollmentEvent({ from: () => { throw new Error("boom"); } } as never, { accessUserId: "a1", kind: "re_sent" })).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
