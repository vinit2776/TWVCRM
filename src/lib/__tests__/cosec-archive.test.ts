import { describe, it, expect, vi, beforeEach } from "vitest";

const pollEvents = vi.fn();
vi.mock("@/lib/cosec", () => ({ pollEvents: (...a: unknown[]) => pollEvents(...a) }));

import { anchorStillValid, toRawRow, archiveDeviceEvents, cursorAheadOfDoor, ARCHIVE_PAGE } from "../cosec-archive";

type Ev = {
  rollOverCount: number; seqNumber: number; date: string; time: string; eventId: number;
  refUserId: number; detail1: number; detail2: number; detail3: number; detail4: number;
  detail5: string; raw: string; eventTime: Date;
};

const ev = (seq: number, over: Partial<Ev> = {}): Ev => ({
  rollOverCount: 0, seqNumber: seq, date: "16/12/2026", time: `14:0:${seq}`, eventId: 402,
  refUserId: 0, detail1: 0, detail2: 0, detail3: 0, detail4: 0, detail5: "",
  raw: `<Events>${seq}</Events>`, eventTime: new Date(Date.UTC(2026, 11, 16, 8, 30, seq)), ...over,
});

/** Minimal in-memory stand-in for the two tables the archive touches. */
function fakeAdmin(initial: { epoch: number; roc: number; seq: number }) {
  const device = { archive_epoch: initial.epoch, archive_roll_over_count: initial.roc, archive_seq_number: initial.seq };
  const rows: Record<string, unknown>[] = [];
  const admin = {
    from(table: string) {
      if (table === "cosec_devices") {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...device }, error: null }) }) }),
          update: (patch: Record<string, number>) => ({
            eq: async () => {
              Object.assign(device, patch);
              return { error: null };
            },
          }),
        };
      }
      return {
        select: () => {
          const filters: Record<string, unknown> = {};
          const q: Record<string, unknown> = {};
          q.eq = (k: string, v: unknown) => { filters[k] = v; return q; };
          q.maybeSingle = async () => ({
            data: rows.find((r) => Object.entries(filters).every(([k, v]) => r[k] === v)) ?? null,
            error: null,
          });
          return q;
        },
        upsert: async (batch: Record<string, unknown>[]) => {
          for (const b of batch) {
            const dup = rows.some((r) => ["device_id", "epoch", "roll_over_count", "seq_number"].every((k) => r[k] === b[k]));
            if (!dup) rows.push(b);
          }
          return { error: null };
        },
      };
    },
  };
  return { admin: admin as never, device, rows };
}

const dev = { ip: "1.2.3.4", port: 80, password: "x" };

beforeEach(() => pollEvents.mockReset());

describe("anchorStillValid", () => {
  const anchor = { roll_over_count: 0, seq_number: 5, event_id: 402, device_date: "16/12/2026", device_time: "14:0:5" };
  it("accepts the same event", () => expect(anchorStillValid(ev(5) as never, anchor)).toBe(true));
  it("rejects an empty answer", () => expect(anchorStillValid(undefined, anchor)).toBe(false));
  it("rejects a different event at the same sequence number", () =>
    expect(anchorStillValid(ev(5, { time: "9:9:9" }) as never, anchor)).toBe(false));
});

describe("toRawRow", () => {
  it("keeps every field and the raw record", () => {
    const r = toRawRow("d1", 2, ev(7) as never);
    expect(r).toMatchObject({ device_id: "d1", epoch: 2, seq_number: 7, event_id: 402, raw: "<Events>7</Events>" });
  });
});

describe("archiveDeviceEvents", () => {
  it("retries with a smaller page when the door stalls on a large answer, and keeps going", async () => {
    const { admin, rows } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ events: [ev(1), ev(2), ev(3), ev(4), ev(5), ev(6), ev(7), ev(8), ev(9), ev(10), ev(11), ev(12), ev(13), ev(14), ev(15), ev(16), ev(17), ev(18), ev(19), ev(20), ev(21), ev(22), ev(23), ev(24), ev(25)] })
      .mockResolvedValue({ events: [] });
    const r = await archiveDeviceEvents(admin, "d1", dev);
    expect(pollEvents.mock.calls[0][3]).toBe(ARCHIVE_PAGE);
    expect(pollEvents.mock.calls[1][3]).toBeLessThan(ARCHIVE_PAGE);
    expect(r.stored).toBe(25);
    expect(rows).toHaveLength(25);
  });

  it("tries 100, then 10, then 5 events before giving up for the run", async () => {
    const { admin } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockRejectedValueOnce(new Error("t")).mockRejectedValueOnce(new Error("t")).mockRejectedValueOnce(new Error("t"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await archiveDeviceEvents(admin, "d1", dev);
    spy.mockRestore();
    expect(pollEvents.mock.calls.map((c) => c[3])).toEqual([100, 10, 5]);
  });

  it("gives up for this run after repeated failures but keeps what it stored", async () => {
    const { admin, device } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: Array.from({ length: ARCHIVE_PAGE }, (_, i) => ev(i + 1)) });
    pollEvents.mockRejectedValueOnce(new Error("timeout")).mockRejectedValueOnce(new Error("timeout")).mockRejectedValueOnce(new Error("timeout"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await archiveDeviceEvents(admin, "d1", dev);
    spy.mockRestore();
    expect(r.stored).toBe(ARCHIVE_PAGE);
    expect(device.archive_seq_number).toBe(ARCHIVE_PAGE);
  });

  it("stores every event type, including ones the access log ignores", async () => {
    const { admin, device, rows } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: [ev(1, { eventId: 457 }), ev(2, { eventId: 402 }), ev(3, { eventId: 101 })] });
    const r = await archiveDeviceEvents(admin, "d1", dev);
    expect(r).toMatchObject({ stored: 3, reset: false });
    expect(rows.map((x) => x.event_id)).toEqual([457, 402, 101]);
    expect(device.archive_seq_number).toBe(3);
  });

  it("starts from the first event when nothing is archived yet", async () => {
    const { admin } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: [] });
    await archiveDeviceEvents(admin, "d1", dev);
    expect(pollEvents).toHaveBeenCalledWith(dev, 0, 1, ARCHIVE_PAGE);
  });

  it("asks from the last stored event and stores only newer ones", async () => {
    const { admin, rows } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: [ev(1), ev(2)] });
    await archiveDeviceEvents(admin, "d1", dev);
    pollEvents.mockResolvedValueOnce({ events: [ev(2), ev(3)] });
    const r = await archiveDeviceEvents(admin, "d1", dev);
    expect(pollEvents).toHaveBeenLastCalledWith(dev, 0, 2, ARCHIVE_PAGE);
    expect(r.stored).toBe(1);
    expect(rows.map((x) => x.seq_number)).toEqual([1, 2, 3]);
  });

  it("detects a door that restarted its numbering and keeps both histories", async () => {
    const { admin, device, rows } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: [ev(1), ev(2)] });
    await archiveDeviceEvents(admin, "d1", dev);

    // After a reset the door holds different, shorter history starting again at 1.
    pollEvents
      .mockResolvedValueOnce({ events: [] }) // asked from seq 2: gone
      .mockResolvedValueOnce({ events: [ev(1, { time: "10:0:0" })] }); // re-read from seq 1
    const r = await archiveDeviceEvents(admin, "d1", dev);
    expect(r.reset).toBe(true);
    expect(device.archive_epoch).toBe(1);
    expect(rows.filter((x) => x.epoch === 0)).toHaveLength(2);
    expect(rows.filter((x) => x.epoch === 1)).toHaveLength(1);
  });

  it("detects a reset when the door still has the same sequence number but different history", async () => {
    const { admin, device } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: [ev(1), ev(2)] });
    await archiveDeviceEvents(admin, "d1", dev);
    pollEvents
      .mockResolvedValueOnce({ events: [ev(2, { time: "11:11:11" }), ev(3)] })
      .mockResolvedValueOnce({ events: [] });
    const r = await archiveDeviceEvents(admin, "d1", dev);
    expect(r.reset).toBe(true);
    expect(device.archive_epoch).toBe(1);
  });

  it("never throws when the door cannot be reached", async () => {
    const { admin } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockRejectedValueOnce(new Error("timeout"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(archiveDeviceEvents(admin, "d1", dev)).resolves.toMatchObject({ stored: 0, reset: false });
    spy.mockRestore();
  });
});

describe("cursorAheadOfDoor", () => {
  it("flags a cursor past the newest event the door holds", () => {
    expect(cursorAheadOfDoor({ rollOverCount: 0, seqNumber: 111 }, { rollOverCount: 0, seqNumber: 79 })).toBe(true);
    expect(cursorAheadOfDoor({ rollOverCount: 1, seqNumber: 5 }, { rollOverCount: 0, seqNumber: 900 })).toBe(true);
  });
  it("leaves a cursor that is level with or behind the door alone", () => {
    expect(cursorAheadOfDoor({ rollOverCount: 0, seqNumber: 79 }, { rollOverCount: 0, seqNumber: 79 })).toBe(false);
    expect(cursorAheadOfDoor({ rollOverCount: 0, seqNumber: 50 }, { rollOverCount: 0, seqNumber: 79 })).toBe(false);
  });
  it("ignores a cursor that has not started", () => {
    expect(cursorAheadOfDoor({ rollOverCount: 0, seqNumber: 0 }, { rollOverCount: 0, seqNumber: 0 })).toBe(false);
  });
});

describe("archiveDeviceEvents end of door", () => {
  it("reports it reached the end and where", async () => {
    const { admin } = fakeAdmin({ epoch: 0, roc: 0, seq: 0 });
    pollEvents.mockResolvedValueOnce({ events: [ev(1), ev(2)] });
    const r = await archiveDeviceEvents(admin, "d1", dev);
    expect(r).toMatchObject({ reachedEnd: true, rollOverCount: 0, seqNumber: 2 });
  });
});
