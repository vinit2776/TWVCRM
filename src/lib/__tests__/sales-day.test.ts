import { describe, it, expect } from "vitest";
import {
  buildSalesDayRows,
  countBuckets,
  isSalesAction,
  stillWaiting,
  workByPerson,
  type SalesDayActivity,
  type SalesDayEnquiry,
  type SalesDayLead,
} from "../sales-day";

const DAY = "2026-12-29";
const lead = (id: string, over: Partial<SalesDayLead> = {}): SalesDayLead => ({
  id,
  name: id,
  source: "meta_ads",
  status: "new",
  junk_reason: null,
  created_at: "2026-12-29T05:00:00Z",
  ...over,
});
const act = (lead_id: string, over: Partial<SalesDayActivity> = {}): SalesDayActivity => ({
  lead_id,
  type: "call",
  subject: "Spoke",
  call_outcome: "connected",
  created_at: "2026-12-29T06:00:00Z",
  created_by: "u1",
  ...over,
});
const enquiry = (lead_id: string, over: Partial<SalesDayEnquiry> = {}): SalesDayEnquiry => ({
  id: `e-${lead_id}`,
  lead_id,
  source: "website",
  received_at: "2026-12-29T07:00:00Z",
  resolved_by: null,
  resolution_outcome: null,
  ...over,
});
const build = (leads: SalesDayLead[], activities: SalesDayActivity[] = [], enquiries: SalesDayEnquiry[] = []) =>
  buildSalesDayRows({ leads, activities, enquiries, touches: [] }, DAY, DAY);

describe("isSalesAction", () => {
  it("ignores automatic and desk entries", () => {
    for (const subject of ["Claimed", "Follow-up closed", "WhatsApp Delivered — x", "Conference Room Booking — A", "Checked In — B1", "Payment link sent for TWV-B-0360"]) {
      expect(isSalesAction({ subject, created_by: "u1" })).toBe(false);
    }
    expect(isSalesAction({ subject: "WhatsApp reply received", created_by: null })).toBe(false);
    expect(isSalesAction({ subject: "No answer", created_by: "u1" })).toBe(true);
  });
});

describe("buildSalesDayRows", () => {
  it("puts every lead in exactly one bucket, junk first", () => {
    const rows = build(
      [lead("called"), lead("quiet"), lead("spam", { status: "junk", junk_reason: "spam_or_test" })],
      [act("called"), act("spam", { type: "note", subject: "Not interested" })],
    );
    expect(countBuckets(rows)).toEqual({ total: 3, acted: 1, notActed: 1, junk: 1 });
    expect(rows.find((r) => r.leadId === "spam")?.junkReason).toBe("spam_or_test");
  });

  it("names a call saved with only an outcome", () => {
    expect(build([lead("a")], [act("a", { subject: null, call_outcome: "no_answer" })])[0].done?.label).toBe("Call: no answer");
  });

  it("counts a room booking as acted upon", () => {
    const [row] = buildSalesDayRows(
      { leads: [lead("walkin")], activities: [], enquiries: [], touches: [{ lead_id: "walkin", at: "2026-12-29T05:00:00Z", label: "Room booking" }] },
      DAY,
      DAY,
    );
    expect(row).toMatchObject({ bucket: "acted", done: { label: "Room booking" } });
  });

  it("uses the IST day", () => {
    // 00:30 IST on the 29th is the 28th in UTC.
    expect(build([lead("early", { created_at: "2026-12-28T19:00:00Z" })])).toHaveLength(1);
    expect(build([lead("late", { created_at: "2026-12-29T19:00:00Z" })])).toHaveLength(0);
  });

  it("counts a repeat enquiry only for what was done after it", () => {
    const old = lead("old", { created_at: "2026-12-01T05:00:00Z" });
    const before = act("old", { created_at: "2026-12-02T05:00:00Z" });
    const [row] = build([old], [before], [enquiry("old")]);
    expect(row).toMatchObject({ repeat: true, bucket: "not_acted", source: "website" });
    expect(build([old], [before, act("old", { created_at: "2026-12-29T08:00:00Z" })], [enquiry("old")])[0].bucket).toBe("acted");
  });

  it("gives one row when a new lead also has an enquiry that day", () => {
    const rows = build([lead("a")], [], [enquiry("a")]);
    expect(rows).toHaveLength(1);
    expect(rows[0].repeat).toBe(false);
  });

  it("treats a day's enquiries all marked spam as junk", () => {
    const old = lead("old", { created_at: "2026-12-01T05:00:00Z", status: "contacted" });
    expect(build([old], [], [enquiry("old", { resolution_outcome: "spam", resolved_by: "u1" })])[0].bucket).toBe("junk");
  });
});

describe("stillWaiting", () => {
  it("drops closed leads and lists a lead once", () => {
    const leads = [lead("open"), lead("lost", { status: "lost" })];
    const rows = build(leads);
    expect(stillWaiting([...rows, ...rows], leads).map((r) => r.leadId)).toEqual(["open"]);
  });
});

describe("workByPerson", () => {
  it("counts calls, leads and follow-ups a person logged", () => {
    const base = { follow_up_date: null, meeting_start_at: null, tour_outcome: null };
    const [p] = workByPerson(
      [
        { ...act("a"), ...base, follow_up_date: "2026-12-30T05:00:00Z" },
        { ...act("a", { subject: null, call_outcome: null }), ...base },
        { ...act("b", { subject: "Claimed" }), ...base },
      ],
      [{ created_by: "u1" }],
    );
    expect(p).toMatchObject({ calls: 2, callsNoOutcome: 1, leadsWorked: 1, followUpsSet: 1, proposals: 1 });
  });
});
