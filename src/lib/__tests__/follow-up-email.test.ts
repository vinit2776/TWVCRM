import { describe, it, expect } from "vitest";
import { draftFollowUp, followUpHtml, FOLLOW_UP_MARKER, FOLLOW_UP_TEMPLATES, type FollowUpTemplate } from "@/lib/follow-up-email";

const o = { name: "Asha", amount: 1000, reference: "C-0101", promiseDate: "2027-01-03" };
const item = { number: "TWV-BS-0001", dueDate: "2026-12-07", balance: 1000, payLinkUrl: "https://rzp.example/a", partPaid: false };

describe("draftFollowUp", () => {
  it("writes every template to the named person", () => {
    for (const key of Object.keys(FOLLOW_UP_TEMPLATES) as FollowUpTemplate[]) {
      const d = draftFollowUp(key, o);
      expect(d.body.startsWith("Dear Asha,")).toBe(true);
      expect(d.subject).toContain("C-0101");
    }
  });
});

describe("followUpHtml", () => {
  it("escapes the typed message and carries the marker", () => {
    const html = followUpHtml("<script>x</script>\nline two", [item]);
    expect(html.startsWith(FOLLOW_UP_MARKER)).toBe(true);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;<br>line two");
    expect(html).toContain('href="https://rzp.example/a"');
  });

  it("explains a missing pay link on a part-paid invoice", () => {
    const html = followUpHtml("hi", [{ ...item, payLinkUrl: null, partPaid: true }]);
    expect(html).toContain("bank transfer or UPI");
    expect(html).not.toContain(">Pay</a>");
  });
});
