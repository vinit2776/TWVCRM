import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { agreementNextSteps } from "@/lib/agreement-next-steps";
import { pendingBeforeStamp } from "@/lib/agreement-readiness";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";
import { agreementPrintGate } from "@/lib/agreement-print-gate";
import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";

vi.mock("@/lib/agreement-readiness", () => ({ pendingBeforeStamp: vi.fn() }));
vi.mock("@/lib/vo-execution-gate", () => ({ checkVoExecutionPaymentGate: vi.fn() }));
vi.mock("@/lib/agreement-print-gate", () => ({ agreementPrintGate: vi.fn() }));
vi.mock("@/lib/agreement-signing-gate", () => ({ agreementInvoiceGate: vi.fn() }));

const db = {} as SupabaseClient;
const draft = { status: "draft" };

describe("agreementNextSteps", () => {
  beforeEach(() => {
    vi.mocked(pendingBeforeStamp).mockResolvedValue("papers");
    vi.mocked(checkVoExecutionPaymentGate).mockResolvedValue(null);
    vi.mocked(agreementPrintGate).mockResolvedValue("print");
    vi.mocked(agreementInvoiceGate).mockResolvedValue(null);
  });
  it("lists only what is outstanding, in the order to do it", async () => {
    expect((await agreementNextSteps(db, "c", draft)).map((s) => s.message)).toEqual(["print", "papers"]);
  });
  it("lists nothing once executed or signed by either side", async () => {
    expect(await agreementNextSteps(db, "c", { status: "executed" })).toEqual([]);
    expect(await agreementNextSteps(db, "c", { status: "draft", customer_signed_at: "2027-01-01" })).toEqual([]);
  });
});
