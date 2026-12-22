import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { getActor } from "@/lib/addendum/server";
import { careOfInText, CARE_OF_MESSAGE, findPlaceholders, isEditable, type ChangeOfNameParams } from "@/lib/addendum/change-of-name";
import {
  FEE_REASON_MIN, applyCaseChanges, approvalBlockedReason, canAuthorCaseAddendum, canSealCaseAddendum, canWaiveCaseAddendumFee,
  caseAddendumReference, feeGate, snapshotClientFields, type CaseClientFields,
} from "@/lib/addendum/case-addendum";
import { cancelFeeInvoice, loadFeeFacts, raiseFeeInvoice, reviseFeeInvoice } from "@/lib/addendum/case-fee";
import { describeAddendum } from "@/lib/addendum/case-describe";
import { generateDocumentChecklist } from "@/lib/compliance";
import type { EntityType, VoPurpose } from "@/types";

type Ctx = { params: Promise<{ id: string; aid: string }> };

const CASE_CLIENT_SELECT =
  "id, case_number, purpose, client_name, client_company_name, client_entity_type, client_gst_number, client_pan_number, client_cin_number, represented_by_name, represented_by_designation";

/** GET: one addendum with its revisions, its fee and bar, and, for the apply step, what would change on the case. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id, aid } = await params;
  const supabase = await createClient();
  const who = await getActor(supabase);
  if ("error" in who) return who.error;

  const { data: addendum } = await supabase.from("case_addenda").select("*").eq("id", aid).eq("case_id", id).single();
  if (!addendum) return NextResponse.json({ error: "Addendum not found" }, { status: 404 });
  const { data: revisions } = await supabase
    .from("case_addendum_revisions")
    .select("revision, source, created_at, created_by_user:users!case_addendum_revisions_created_by_fkey(full_name)")
    .eq("addendum_id", aid)
    .order("revision", { ascending: false });

  const { data: kase } = await supabase.from("cases").select(CASE_CLIENT_SELECT).eq("id", id).single();
  if (!kase) return NextResponse.json({ error: "Case not found" }, { status: 404 });
  const preview = applyCaseChanges(addendum.params as ChangeOfNameParams, kase as CaseClientFields).rows;
  const described = await describeAddendum(createAdminClient(), addendum, kase.case_number);

  return NextResponse.json({ data: { addendum, revisions: revisions ?? [], applyPreview: preview, ...described } });
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), text: z.string().trim().min(50, "The wording is too short") }),
  z.object({ action: z.literal("submit") }),
  z.object({ action: z.literal("approve"), note: z.string().trim().optional() }),
  z.object({ action: z.literal("send_back"), note: z.string().trim().min(5, "Say what to change") }),
  z.object({ action: z.literal("withdraw") }),
  z.object({ action: z.literal("apply") }),
  z.object({ action: z.literal("set_fee"), amount: z.number().min(0, "The fee cannot be negative").max(100000, "That fee looks too high") }),
  z.object({ action: z.literal("raise_fee") }),
  z.object({ action: z.literal("waive_fee"), reason: z.string().trim().min(FEE_REASON_MIN, `Give a reason of at least ${FEE_REASON_MIN} characters`) }),
  z.object({ action: z.literal("override_fee_gate"), reason: z.string().trim().min(FEE_REASON_MIN, `Give a reason of at least ${FEE_REASON_MIN} characters`) }),
]);

/** PATCH: one state change per call, each guarded by role and by the current status. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id, aid } = await params;
  const supabase = await createClient();
  const who = await getActor(supabase);
  if ("error" in who) return who.error;
  const { actor } = who;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const body = parsed.data;

  const admin = createAdminClient();
  const { data: a } = await admin.from("case_addenda").select("*").eq("id", aid).eq("case_id", id).single();
  if (!a) return NextResponse.json({ error: "Addendum not found" }, { status: 404 });
  const { data: caseRow } = await admin.from("cases").select("case_number").eq("id", id).single();
  const ref = caseAddendumReference(caseRow?.case_number ?? "", a.addendum_number);

  const now = new Date().toISOString();
  const audit = (action: string, extra?: Record<string, { old: unknown; new: unknown }>) =>
    logAudit(admin, { entityType: "case", entityId: id, action: "update", performedBy: actor.id, changes: { addendum_action: { old: null, new: `ADD-${a.addendum_number} ${action}` }, ...extra } });

  // Moves status only if it still is what we read, so two people cannot act on the same stage.
  const move = async (from: string[], patch: Record<string, unknown>) => {
    const { data, error } = await admin
      .from("case_addenda")
      .update({ ...patch, updated_at: now })
      .eq("id", aid)
      .in("status", from)
      .select("*")
      .maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "This addendum was just changed by someone else. Reload and try again." }, { status: 409 });
    return NextResponse.json({ data });
  };
  /** Changes a fee column without moving the status. */
  const patchFee = async (patch: Record<string, unknown>, notIn: string[]) => {
    const { data, error } = await admin
      .from("case_addenda")
      .update({ ...patch, updated_at: now })
      .eq("id", aid)
      .not("status", "in", `(${notIn.join(",")})`)
      .select("*")
      .maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "This addendum was just changed by someone else. Reload and try again." }, { status: 409 });
    return NextResponse.json({ data });
  };

  switch (body.action) {
    case "save": {
      if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Your role cannot edit an addendum" }, { status: 403 });
      if (!isEditable(a.status)) return NextResponse.json({ error: "The wording is locked once it is submitted." }, { status: 409 });
      const revision = a.revision + 1;
      const res = await move(["draft", "changes_requested"], { current_text: body.text, revision });
      if (res.status !== 200) return res;
      await admin.from("case_addendum_revisions").insert({ addendum_id: aid, revision, text: body.text, source: "edit", created_by: actor.id });
      audit("edited");
      return res;
    }
    case "submit": {
      if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Your role cannot submit an addendum" }, { status: 403 });
      const open = findPlaceholders(a.current_text);
      if (open.length) return NextResponse.json({ error: `Fill in ${open.join(", ")} before submitting.`, placeholders: open }, { status: 400 });
      if (careOfInText(a.current_text, a.params as ChangeOfNameParams)) return NextResponse.json({ error: CARE_OF_MESSAGE }, { status: 400 });
      const res = await move(["draft", "changes_requested"], { status: "pending_approval", decision_note: null });
      if (res.status === 200) audit("submitted");
      return res;
    }
    case "approve": {
      const blocked = approvalBlockedReason(actor, a.created_by);
      if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });
      const res = await move(["pending_approval"], { status: "approved", decided_by: actor.id, decided_at: now, decision_note: body.note || null });
      if (res.status !== 200) return res;
      audit("approved");
      // The fee invoice is raised on approval. If it cannot be, the approval stands and "Raise fee" retries it.
      let warning: string | null = null;
      if (Number(a.fee_amount) > 0 && !a.fee_waived_at) {
        const fee = await raiseFeeInvoice(admin, a, actor.id);
        if (!fee.ok) warning = `Approved, but the fee invoice could not be raised: ${fee.error} Use Raise fee to try again.`;
      }
      const { data } = await res.json();
      return NextResponse.json({ data, ...(warning ? { warning } : {}) });
    }
    case "send_back": {
      if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Only a sales rep, manager or admin can send it back" }, { status: 403 });
      const res = await move(["pending_approval"], { status: "changes_requested", decided_by: actor.id, decided_at: now, decision_note: body.note });
      if (res.status === 200) audit("sent back");
      return res;
    }
    case "withdraw": {
      if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Your role cannot withdraw an addendum" }, { status: 403 });
      const res = await move(["draft", "pending_approval", "changes_requested", "approved", "signed"], { status: "withdrawn" });
      if (res.status !== 200) return res;
      audit("withdrawn");
      // An unpaid fee invoice goes with it. A paid one stays: accounts decides on a refund.
      let warning: string | null = null;
      if (a.fee_invoice_id) {
        const c = await cancelFeeInvoice(admin, a.fee_invoice_id, actor.id, `Addendum ${ref} withdrawn`);
        if (!c.ok) warning = `Withdrawn. ${c.error}`;
      }
      const { data } = await res.json();
      return NextResponse.json({ data, ...(warning ? { warning } : {}) });
    }
    case "set_fee": {
      if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Your role cannot change the fee" }, { status: 403 });
      if (a.fee_invoice_id) {
        if (["applied", "withdrawn", "sealed"].includes(a.status)) return NextResponse.json({ error: "The fee can no longer be changed." }, { status: 409 });
        if (!(body.amount > 0)) return NextResponse.json({ error: "Waive the fee instead of setting it to 0 once the invoice is raised." }, { status: 409 });
        const rev = await reviseFeeInvoice(admin, a.fee_invoice_id, body.amount, actor.id);
        if (!rev.ok) return NextResponse.json({ error: rev.error }, { status: 409 });
      }
      const res = await patchFee({ fee_amount: body.amount }, ["applied", "withdrawn", "sealed"]);
      if (res.status === 200) audit("fee changed", { fee_amount: { old: Number(a.fee_amount), new: body.amount } });
      return res;
    }
    case "raise_fee": {
      if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Your role cannot raise the fee" }, { status: 403 });
      if (!["approved", "signed", "sealed"].includes(a.status)) return NextResponse.json({ error: "The fee is raised once the addendum is approved." }, { status: 409 });
      if (a.fee_waived_at) return NextResponse.json({ error: "The fee was waived." }, { status: 409 });
      const fee = await raiseFeeInvoice(admin, a, actor.id);
      if (!fee.ok) return NextResponse.json({ error: fee.error }, { status: 400 });
      if (!fee.existing) audit("fee invoice raised", { fee_invoice: { old: null, new: fee.invoiceNumber } });
      return NextResponse.json({ data: { invoiceId: fee.invoiceId, invoiceNumber: fee.invoiceNumber, existing: fee.existing } });
    }
    case "waive_fee": {
      if (!canWaiveCaseAddendumFee(actor.role)) return NextResponse.json({ error: "Only a manager or admin can waive the fee" }, { status: 403 });
      if (["applied", "withdrawn"].includes(a.status)) return NextResponse.json({ error: "This addendum is closed." }, { status: 409 });
      if (a.fee_waived_at) return NextResponse.json({ error: "The fee is already waived." }, { status: 409 });
      if (a.fee_invoice_id) {
        const c = await cancelFeeInvoice(admin, a.fee_invoice_id, actor.id, `Fee waived: ${body.reason}`);
        if (!c.ok) return NextResponse.json({ error: c.error }, { status: 409 });
      }
      const res = await patchFee({ fee_waived_by: actor.id, fee_waived_at: now, fee_waive_reason: body.reason }, ["applied", "withdrawn"]);
      if (res.status === 200) audit("fee waived", { fee_waive_reason: { old: null, new: body.reason } });
      return res;
    }
    case "override_fee_gate": {
      if (!canSealCaseAddendum(actor.role)) return NextResponse.json({ error: "Only an admin can let Apply go ahead before the fee is confirmed" }, { status: 403 });
      if (!["approved", "signed", "sealed"].includes(a.status)) return NextResponse.json({ error: "Nothing to override yet." }, { status: 409 });
      const res = await patchFee({ fee_override_by: actor.id, fee_override_at: now, fee_override_reason: body.reason }, ["applied", "withdrawn"]);
      if (res.status === 200) audit("fee check overridden", { fee_override_reason: { old: null, new: body.reason } });
      return res;
    }
    case "apply": {
      if (!canSealCaseAddendum(actor.role)) return NextResponse.json({ error: "Only an admin can apply the change" }, { status: 403 });
      if (a.status !== "sealed") return NextResponse.json({ error: "Apply is available once the signed copy is stamped and sealed." }, { status: 409 });

      const facts = await loadFeeFacts(admin, a);
      const gate = feeGate(facts);
      if (!gate.open) return NextResponse.json({ error: gate.reason, code: "FEE_NOT_CONFIRMED" }, { status: 409 });

      const { data: kase } = await admin.from("cases").select(CASE_CLIENT_SELECT).eq("id", id).single();
      if (!kase) return NextResponse.json({ error: "Case not found" }, { status: 404 });
      const before = snapshotClientFields(kase as CaseClientFields);
      const { next, rows } = applyCaseChanges(a.params as ChangeOfNameParams, kase as CaseClientFields);

      // Claim the status first so a double click cannot apply twice.
      const res = await move(["sealed"], { status: "applied", applied_by: actor.id, applied_at: now, applied_before: before });
      if (res.status !== 200) return res;
      const { error: caseErr } = await admin.from("cases").update(next).eq("id", id);
      if (caseErr) {
        await admin.from("case_addenda").update({ status: "sealed", applied_by: null, applied_at: null, applied_before: null }).eq("id", aid);
        return NextResponse.json({ error: `Could not update the case: ${caseErr.message}` }, { status: 500 });
      }

      // A different party needs its own KYC papers. Additive only: nothing already uploaded is touched.
      const params = a.params as ChangeOfNameParams;
      let kycAdded = 0;
      if (params.kind === "new_entity" && next.client_entity_type) {
        const checklist = generateDocumentChecklist(kase.purpose as VoPurpose, next.client_entity_type as EntityType);
        if (checklist.length > 0) {
          const { data: existing } = await admin.from("case_documents").select("document_type").eq("case_id", id);
          const have = new Set((existing ?? []).map((d) => d.document_type));
          const missing = checklist.filter((d) => !have.has(d.type));
          if (missing.length > 0) {
            const { error: docErr } = await admin.from("case_documents").insert(
              missing.map((d) => ({ case_id: id, document_type: d.type, label: d.label, is_required: d.required, status: "pending" as const })),
            );
            if (!docErr) kycAdded = missing.length;
          }
        }
      }

      const changes = Object.fromEntries(rows.map((r) => [r.field, { old: r.before, new: r.after }]));
      logAudit(admin, { entityType: "case", entityId: id, action: "update", performedBy: actor.id, changes });
      audit("applied", { ...(kycAdded ? { kyc_documents_added: { old: null, new: kycAdded } } : {}) });
      const { data } = await res.json();
      return NextResponse.json({ data, kycAdded });
    }
  }
}
