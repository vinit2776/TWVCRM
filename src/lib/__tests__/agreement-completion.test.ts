import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const download = vi.fn();
const gate = vi.fn();
const advance = vi.fn();
vi.mock("@/lib/leegality", () => ({ downloadStampedDocument: (...a: unknown[]) => download(...a) }));
vi.mock("@/lib/vo-execution-gate", () => ({ checkVoExecutionPaymentGate: (...a: unknown[]) => gate(...a) }));
vi.mock("@/lib/case-status-events", () => ({ advanceCaseOnAgreementExecuted: (...a: unknown[]) => advance(...a) }));

import { completeESignedAgreement, executeIfBothSigned } from "@/lib/agreement-completion";

type Row = Record<string, unknown>;

/** Just enough of the client: one agreement row, plus what gets written. */
function fakeDb(agreement: Row) {
  const row = { ...agreement };
  const caseUpdates: Row[] = [];
  const documents: Row[] = [];
  const client = {
    storage: { from: () => ({ upload: async () => ({ error: null }) }) },
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...row }, error: null }) }) }),
      update: (patch: Row) => ({
        eq: async () => {
          if (table === "cases") caseUpdates.push(patch);
          else Object.assign(row, patch);
          return { error: null };
        },
      }),
      insert: (doc: Row) => {
        documents.push(doc);
        return { select: () => ({ single: async () => ({ data: { id: `doc-${documents.length}` }, error: null }) }) };
      },
    }),
  } as unknown as SupabaseClient;
  return { client, row, caseUpdates, documents };
}

const waiting = {
  id: "ag", case_id: "case", type: "leave_license", status: "signing",
  leegality_document_id: "lg", leegality_status: "SENT", signed_document_id: null,
  generated_document_id: "draft-doc", company_stamped_at: null, customer_signed_at: null,
  customer_signed_document_id: null,
};

describe("completeESignedAgreement", () => {
  beforeEach(() => {
    download.mockReset().mockResolvedValue({ pdfBase64: "JVBERg==", fileName: "signed.pdf" });
    gate.mockReset().mockResolvedValue(null);
    advance.mockReset();
  });

  it("stores the signed copy, records both signatures and executes", async () => {
    const db = fakeDb(waiting);
    expect((await completeESignedAgreement(db.client, "ag")).outcome).toBe("executed");
    expect(db.row).toMatchObject({ status: "executed", signed_document_id: "doc-1", customer_signed_document_id: "doc-1" });
    expect(db.row.customer_signed_at).toBeTruthy();
    expect(db.row.company_stamped_at).toBeTruthy();
    expect(db.documents[0].parent_document_id).toBe("draft-doc");
    expect(db.caseUpdates).toEqual([{ ll_agreement_status: "executed" }]);
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it("stores no second copy when Leegality sends the same event again", async () => {
    const db = fakeDb(waiting);
    await completeESignedAgreement(db.client, "ag");
    expect((await completeESignedAgreement(db.client, "ag")).outcome).toBe("already_executed");
    expect(db.documents).toHaveLength(1);
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it("does not execute without a copy of the signed document", async () => {
    download.mockResolvedValue({ pdfBase64: "", fileName: "x.pdf" });
    const db = fakeDb(waiting);
    expect((await completeESignedAgreement(db.client, "ag")).outcome).toBe("no_document");
    expect(db.row.status).toBe("signing");
    expect(db.row.leegality_status).toBe("COMPLETED");
    expect(advance).not.toHaveBeenCalled();
  });

  it("holds an unpaid case, then executes it after payment without downloading again", async () => {
    gate.mockResolvedValueOnce("Invoice not paid");
    const db = fakeDb(waiting);
    expect(await completeESignedAgreement(db.client, "ag")).toEqual({ outcome: "held_unpaid", detail: "Invoice not paid" });
    expect(db.row.status).toBe("signing");
    expect(db.caseUpdates).toEqual([]);

    expect((await completeESignedAgreement(db.client, "ag")).outcome).toBe("executed");
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("leaves the case alone for an agreement that is not Leave & License", async () => {
    const db = fakeDb({ ...waiting, type: "virtual_office" });
    expect((await completeESignedAgreement(db.client, "ag")).outcome).toBe("executed");
    expect(gate).not.toHaveBeenCalled();
    expect(db.caseUpdates).toEqual([]);
    expect(advance).not.toHaveBeenCalled();
  });
});

describe("executeIfBothSigned", () => {
  const paper = { id: "ag", case_id: "case", status: "sent_to_client", stamp_reference: null, company_stamped_at: null, customer_signed_at: null, leegality_status: null };

  beforeEach(() => {
    gate.mockReset().mockResolvedValue(null);
    advance.mockReset();
  });

  it("holds a copy the customer signed until our stamp is recorded", async () => {
    const db = fakeDb({ ...paper, customer_signed_at: "2026-12-01" });
    expect((await executeIfBothSigned(db.client, "ag")).outcome).toBe("awaiting_company");
    expect(db.row.status).toBe("sent_to_client");
    expect(advance).not.toHaveBeenCalled();
  });

  it("does not execute on our stamp alone", async () => {
    const db = fakeDb({ ...paper, stamp_reference: "S-1" });
    expect((await executeIfBothSigned(db.client, "ag")).outcome).toBe("awaiting_customer");
    expect(db.row.status).toBe("sent_to_client");
  });

  it("executes once both are on file and the case is paid", async () => {
    const db = fakeDb({ ...paper, company_stamped_at: "2026-12-01", customer_signed_at: "2026-12-02" });
    expect((await executeIfBothSigned(db.client, "ag")).outcome).toBe("executed");
    expect(db.row.status).toBe("executed");
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it("holds an unpaid case", async () => {
    gate.mockResolvedValue("Invoice not paid");
    const db = fakeDb({ ...paper, company_stamped_at: "x", customer_signed_at: "y" });
    expect((await executeIfBothSigned(db.client, "ag")).outcome).toBe("held_unpaid");
    expect(db.row.status).toBe("sent_to_client");
  });
});
