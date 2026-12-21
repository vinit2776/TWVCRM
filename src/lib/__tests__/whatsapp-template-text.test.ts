import { describe, it, expect } from "vitest";
import { fillTemplate } from "@/lib/whatsapp-template-text";
import { sendChannelsLabel } from "@/lib/send-preview";

describe("fillTemplate", () => {
  it("fills positional placeholders in order", () => {
    expect(fillTemplate("Hi {{1}}, invoice {{2}} of Rs.{{3}}", ["Asha", "INV-0083", "50,000"]))
      .toBe("Hi Asha, invoice INV-0083 of Rs.50,000");
  });

  it("fills named placeholders, with or without MSG91's body_ prefix", () => {
    const body = "Hi {{customer_name}}, please find attached proposal {{proposal_number}} from The Work Villa.";
    expect(fillTemplate(body, { customer_name: "Noushadali", proposal_number: "PROP-0223" }))
      .toBe("Hi Noushadali, please find attached proposal PROP-0223 from The Work Villa.");
    expect(fillTemplate(body, { body_customer_name: "N", body_proposal_number: "P" }))
      .toBe("Hi N, please find attached proposal P from The Work Villa.");
  });

  it("leaves a placeholder visible when no value is given, rather than hiding it", () => {
    expect(fillTemplate("Hi {{1}}, due {{2}}", ["Asha"])).toBe("Hi Asha, due {{2}}");
  });
});

describe("sendChannelsLabel", () => {
  it("names the channels the send will use", () => {
    expect(sendChannelsLabel({ email: { to: "a@b.c", cc: [], subject: "", html: "", attachments: [] } })).toBe("Send by email");
    expect(sendChannelsLabel({
      email: { to: "a@b.c", cc: [], subject: "", html: "", attachments: [] },
      whatsapp: { to: "9", text: "x", approved: true },
    })).toBe("Send by email + WhatsApp");
  });
});
