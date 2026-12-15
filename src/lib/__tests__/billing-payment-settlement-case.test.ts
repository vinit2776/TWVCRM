import { describe, it, expect } from "vitest";
import { advanceCaseForPaidStatement } from "@/lib/billing-payment-settlement";

/** Minimal Supabase stub: serves the case status, records updates. */
function makeClient(caseStatus: string) {
  const updates: Record<string, unknown>[] = [];
  const client = {
    from() {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: { status: caseStatus } }),
        update(values: Record<string, unknown>) {
          updates.push(values);
          return { eq: async () => ({ error: null }) };
        },
      };
      return builder;
    },
  };
  return { client: client as never, updates };
}

describe("advanceCaseForPaidStatement", () => {
  it("moves a case to paid when its case invoice is paid", async () => {
    const { client, updates } = makeClient("invoiced");
    await advanceCaseForPaidStatement(client, { case_id: "c1", statement_type: "vo_case" });
    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe("paid");
  });

  it("does nothing for a contract invoice or a statement with no case", async () => {
    const { client, updates } = makeClient("invoiced");
    await advanceCaseForPaidStatement(client, { case_id: null, statement_type: "vo_case" });
    await advanceCaseForPaidStatement(client, { case_id: "c1", statement_type: "monthly" });
    await advanceCaseForPaidStatement(client, null);
    expect(updates).toHaveLength(0);
  });

  it("does not leave the renewal statement to this helper", async () => {
    const { client, updates } = makeClient("active");
    await advanceCaseForPaidStatement(client, { case_id: "c1", statement_type: "vo_renewal" });
    expect(updates).toHaveLength(0);
  });

  it("is safe to run twice: a case already paid or later is left alone", async () => {
    const { client, updates } = makeClient("active");
    await advanceCaseForPaidStatement(client, { case_id: "c1", statement_type: "vo_case" });
    expect(updates).toHaveLength(0);
  });
});
