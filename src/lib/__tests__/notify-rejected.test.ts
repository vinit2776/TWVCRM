import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));

import { rejectNoticeText } from "../notify-rejected";

describe("rejectNoticeText", () => {
  it("names the approver and quotes the reason", () => {
    expect(rejectNoticeText({ actorName: "Asha", thing: "Material request", reference: "MR-0042", reason: " Wrong vendor " })).toEqual({
      title: "Material request rejected — MR-0042",
      body: 'Asha rejected it: "Wrong vendor". You can raise it again.',
    });
  });

  it("reads well for the automatic expiry reason", () => {
    const { body } = rejectNoticeText({
      actorName: "System", thing: "Vendor bill", reference: "BILL-9",
      reason: "Expired: not acted on in 14 days, please raise again",
    });
    expect(body).toBe('System rejected it: "Expired: not acted on in 14 days, please raise again". You can raise it again.');
  });

  it("handles no reason, no name, and a custom verb", () => {
    expect(rejectNoticeText({ actorName: null, thing: "Addendum", reference: "ADD-3", reason: "", verb: "sent back", nextStep: "Fix it." })).toEqual({
      title: "Addendum sent back — ADD-3",
      body: "An approver sent it back. Fix it.",
    });
  });
});
