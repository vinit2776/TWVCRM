import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { PROPOSAL_MANAGE_ROLES } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";
import { loadFirstPaymentPosition } from "@/lib/proposal-first-payment-server";
import { logAudit, diffChanges, logView } from "@/lib/audit";
import { updateProposalSchema } from "@/lib/validations";
import { PROPOSAL_EDITABLE_STATUSES } from "@/lib/constants";
import { validateCommitmentTerms } from "@/lib/proposal-terms";
import { CYCLE_FIXED_LINES_ERROR } from "@/lib/escalation-cycle-server";
import { completeHandoverTasksForProposal } from "@/lib/handover-proposal-server";

const CONTENT_FIELDS = [
  "items",
  "recurring_addons",
  "escalation_percentage",
  "escalation_cycle_months",
  "tax_percentage",
  "discount_percentage",
  "title",
  "description",
  "terms_and_conditions",
  "notes",
  "valid_until",
  "service_quotas",
  "complimentary_items",
  "security_deposit_months",
  "security_deposit_amount",
  "tenure_months",
  "lock_in_months",
  "notice_period_months",
] as const;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("proposals")
    .select("*, lead:leads!proposals_lead_id_fkey(id, first_name, last_name, company, email, phone, mobile, location_id, entity_type, billing_emails), location:locations!proposals_location_id_fkey(id, name, code, proposal_amenity_icons), deposit_payment_recorded_by_user:users!proposals_deposit_payment_recorded_by_fkey(id, full_name), deposit_waiver_verified_by_user:users!proposals_deposit_waiver_verified_by_fkey(id, full_name)")
    .eq("id", id)
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Proposal not found" }, { status: 404 });

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (dbUser?.id) {
    await logView(supabase, { entityType: "proposal", entityId: id, performedBy: dbUser.id });
  }

  // The first-month proforma, so the page can offer Report paid against it to
  // people who can't record. Id and amount only; the proposal itself was
  // already readable by this user.
  const { data: piStatement } = await createAdminClient()
    .from("billing_statements")
    .select("id, total_amount, created_at, proforma_sent_at")
    .eq("proposal_id", id)
    .eq("created_via", "proposal_pi")
    .neq("status", "voided")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // The contract made from it, for the "what's left" bar. Number and status only.
  const { data: linkedContract } = await createAdminClient()
    .from("contracts")
    .select("id, contract_number, status, created_at")
    .eq("proposal_id", id)
    .neq("status", "rejected")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return NextResponse.json({
    data: {
      ...data,
      pi_statement_id: piStatement?.id ?? null,
      pi_statement_total: piStatement ? Number(piStatement.total_amount) : null,
      pi_sent_at: piStatement ? (piStatement.proforma_sent_at ?? piStatement.created_at) : null,
      linked_contract: linkedContract ?? null,
      first_payment: await loadFirstPaymentPosition(createAdminClient(), id, Number(data.total_amount || 0)),
    },
  });
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, PROPOSAL_MANAGE_ROLES, "Only admins, managers, sales reps and coordinators can edit a proposal");
  if (denied) return denied;

  const body = await request.json();

  const { data: oldProposal } = await supabase.from("proposals").select("*").eq("id", id).single();
  if (!oldProposal) return NextResponse.json({ error: "Proposal not found" }, { status: 404 });

  const allowedFields: Record<string, unknown> = {};

  // `superseded` is only ever set by POST /api/proposals/[id]/revise, which also
  // cancels the payment links. Setting or leaving it here would skip that.
  if (body.status === "superseded" || oldProposal.status === "superseded") {
    return NextResponse.json({ error: "A superseded proposal can't be changed." }, { status: 400 });
  }
  // `withdrawn` is only set by POST /api/proposals/[id]/withdraw (which cancels
  // the links), and it is final: no edits, no reviving.
  if (body.status === "withdrawn" || oldProposal.status === "withdrawn") {
    return NextResponse.json({ error: "A withdrawn proposal can't be changed. Make a new proposal instead." }, { status: 400 });
  }

  if (body.status) allowedFields.status = body.status;
  if (body.location_id !== undefined) allowedFields.location_id = body.location_id || null;
  if (body.sent_at) allowedFields.sent_at = body.sent_at;
  if (body.viewed_at) allowedFields.viewed_at = body.viewed_at;
  if (body.accepted_at) allowedFields.accepted_at = body.accepted_at;
  if (body.rejected_at) allowedFields.rejected_at = body.rejected_at;
  if (body.rejection_reason !== undefined) allowedFields.rejection_reason = body.rejection_reason || null;
  // Allow clearing razorpay links for regeneration
  if (body.razorpay_payment_link_id !== undefined) allowedFields.razorpay_payment_link_id = body.razorpay_payment_link_id;
  if (body.razorpay_payment_link_url !== undefined) allowedFields.razorpay_payment_link_url = body.razorpay_payment_link_url;
  if (body.deposit_razorpay_link_id !== undefined) allowedFields.deposit_razorpay_link_id = body.deposit_razorpay_link_id;
  if (body.deposit_razorpay_link_url !== undefined) allowedFields.deposit_razorpay_link_url = body.deposit_razorpay_link_url;
  if (body.occupation_start_date !== undefined) allowedFields.occupation_start_date = body.occupation_start_date;

  const contentFieldsInBody = CONTENT_FIELDS.filter((f) => body[f] !== undefined);
  if (contentFieldsInBody.length > 0) {
    if (!PROPOSAL_EDITABLE_STATUSES.includes(oldProposal.status)) {
      return NextResponse.json(
        {
          error: ["sent", "viewed"].includes(oldProposal.status)
            ? "This proposal has been sent, so its terms are locked. Use Revise proposal to create a new version."
            : `Only draft or rejected proposals can be edited. This proposal is "${oldProposal.status}".`,
        },
        { status: 400 }
      );
    }

    const contentBody: Record<string, unknown> = {};
    for (const f of contentFieldsInBody) contentBody[f] = body[f];
    const result = updateProposalSchema.safeParse(contentBody);
    if (!result.success) {
      const fieldErrors = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      return NextResponse.json({ error: `Validation failed: ${fieldErrors}`, details: result.error.issues }, { status: 400 });
    }

    // service_quotas lives in proposal_service_quotas, not a proposals column
    // (same split POST /api/proposals makes) — pulled out and persisted below.
    // Commitment terms are validated against the merged result, not the partial
    // body. Any content edit must leave the proposal with a complete, consistent
    // set — this is how a legacy proposal (created before these fields existed)
    // gets them the next time it's edited, before it can be re-sent.
    const commitmentError = validateCommitmentTerms({
      tenure_months: result.data.tenure_months ?? oldProposal.tenure_months,
      lock_in_months: result.data.lock_in_months ?? oldProposal.lock_in_months,
      notice_period_months: result.data.notice_period_months ?? oldProposal.notice_period_months,
    });
    if (commitmentError) {
      return NextResponse.json({ error: commitmentError }, { status: 400 });
    }

    // The cycle steps one combined fee, so it can't sit beside a line that must stay fixed.
    const mergedCycle = result.data.escalation_cycle_months !== undefined
      ? result.data.escalation_cycle_months
      : oldProposal.escalation_cycle_months;
    const mergedItems = (result.data.items ?? oldProposal.items ?? []) as Array<{ escalates?: boolean }>;
    if (mergedCycle && mergedItems.some((i) => i.escalates === false)) {
      return NextResponse.json({ error: CYCLE_FIXED_LINES_ERROR }, { status: 400 });
    }

    const { service_quotas, ...contentUpdates } = result.data;
    Object.assign(allowedFields, contentUpdates);

    // Pricing is derived server-side, never trusted from the client — same
    // formula as POST /api/proposals so create and edit stay in sync.
    if ("items" in result.data || "tax_percentage" in result.data || "discount_percentage" in result.data) {
      const items = (result.data.items ?? oldProposal.items) as { total: number }[];
      const taxPercentage = result.data.tax_percentage ?? oldProposal.tax_percentage;
      const discountPercentage = result.data.discount_percentage ?? oldProposal.discount_percentage;
      const subtotal = items.reduce((sum, item) => sum + item.total, 0);
      const taxAmount = subtotal * (taxPercentage / 100);
      const discountAmount = subtotal * (discountPercentage / 100);
      allowedFields.subtotal = subtotal;
      allowedFields.total_amount = subtotal + taxAmount - discountAmount;
    }

    if (service_quotas) {
      await supabase.from("proposal_service_quotas").delete().eq("proposal_id", id);
      if (service_quotas.length > 0) {
        const quotaRows = service_quotas.map((q) => ({
          proposal_id: id,
          service_id: q.service_id,
          monthly_quota: q.monthly_quota,
          overage_rate: q.overage_rate,
        }));
        await supabase.from("proposal_service_quotas").insert(quotaRows);
      }
    }
  }

  if (Object.keys(allowedFields).length === 0) {
    return NextResponse.json({ error: "No valid fields" }, { status: 400 });
  }

  const { data, error } = await createAdminClient(user.id)
    .from("proposals")
    .update(allowedFields)
    .eq("id", id)
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (dbUser?.id && oldProposal) {
    logAudit(supabase, {
      entityType: "proposal",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: diffChanges(oldProposal as Record<string, unknown>, allowedFields),
    });
  }

  // Marked sent by hand: only a real change to "sent" finishes a hand-over job for this proposal.
  if (allowedFields.status === "sent" && oldProposal.status !== "sent") {
    await completeHandoverTasksForProposal(createAdminClient(), id, dbUser?.id ?? null, oldProposal.proposal_number).catch((e) => console.error("[handover] finish failed:", e));
  }

  return NextResponse.json({ data });
}
