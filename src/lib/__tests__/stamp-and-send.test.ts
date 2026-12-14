import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pendingBeforeStamp } from "@/lib/agreement-readiness";
import { buildAgreementEmail } from "@/lib/case-agreement-email";

const db = (documents: unknown[], checks: unknown[], error: { message: string } | null = null) => ({
  from: (table: string) => ({
    select: () => ({ eq: async () => ({ data: error ? null : table === "case_documents" ? documents : checks, error }) }),
  }),
}) as unknown as SupabaseClient;

describe("pendingBeforeStamp", () => {
  it("passes when required documents and checks are approved or waived", async () => {
    expect(await pendingBeforeStamp(db(
      [{ is_required: true, status: "approved" }, { is_required: false, status: "pending" }],
      [{ status: "passed" }, { status: "waived" }],
    ), "c")).toBeNull();
  });
  it("names what is outstanding", async () => {
    const message = await pendingBeforeStamp(db([{ is_required: true, status: "uploaded" }], [{ status: "pending" }, { status: "failed" }]), "c");
    expect(message).toContain("1 required document not approved and 2 compliance checks not passed");
  });
  it("fails rather than pass when it can't read the case", async () => {
    await expect(pendingBeforeStamp(db([], [], { message: "down" }), "c")).rejects.toThrow("Could not check");
  });
});

describe("the email with a stamped copy", () => {
  const kase = { client_name: "Asha", client_email: "a@x.test", aggregator_id: null };
  it("says we have signed it and drops the draft wording", () => {
    const html = buildAgreementEmail(kase, { stamped: true, printFormat: "stamp" }).html;
    expect(html).toContain("signed and sealed");
    expect(html).toContain("page 1 on your stamp paper");
    expect(html).not.toContain("watermarked");
  });
  it("keeps the draft wording before we stamp", () => {
    expect(buildAgreementEmail(kase).html).toContain("watermarked as a draft");
  });
});

describe("stamping routes", () => {
  it.each(["preview-stamp", "stamp-sign-seal"])("%s refuses while papers are open", (route) => {
    const src = readFileSync(join(process.cwd(), "src/app/api/cases/[id]/leave-license", route, "route.ts"), "utf8");
    expect(src).toContain("pendingBeforeStamp(");
  });
  it("sends only after the stamp is saved", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/cases/[id]/leave-license/stamp-sign-seal/route.ts"), "utf8");
    expect(src.indexOf("signed_document_id: docRecord.id")).toBeLessThan(src.indexOf("sendAgreementToCustomer(supabase"));
  });
});
