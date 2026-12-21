import { NextRequest, NextResponse } from "next/server";
import { applyDoorChange } from "@/lib/door-sync";
import { loadDepositCollection } from "@/lib/deposit-instalment-server";
import { partialDepositWarning } from "@/lib/deposit-activation";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { CONTRACT_MANAGE_ROLES, canEditContractFields } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";
import { syncAddonsToContractTerm } from "@/lib/contract-addon-sync";
import { autoUpdateLeadStatus } from "@/lib/auto-status";
import { reconcileLeadEnquiries } from "@/lib/enquiry-progress-load";
import { logAudit, diffChanges, logView } from "@/lib/audit";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { CONTRACT_STATUS_TRANSITIONS, ACTIVATION_UNBLOCKING_PURPOSE, CONTRACT_PRE_ACTIVATION_STATUSES, canWithdrawContract } from "@/lib/constants";
import { unbilledMonths, type RentCoverage } from "@/lib/billing-months";
import { renewalChainContractIds, fetchProrataCoverageByProposal } from "@/lib/renewal-chain";
import { getRenewalProrataGate, PRORATA_UNSENT_ERROR } from "@/lib/renewal-prorata";
import { loadProrataShortfall, type ProrataShortfall } from "@/lib/prorata-shortfall-server";
import {
  PRORATA_SHORTFALL_REASON_MIN_LENGTH,
  canAcceptProrataShortfall,
  prorataShortfallWarning,
} from "@/lib/prorata-shortfall";
import { createUnifiVoucher, revokeUnifiVoucher, calcVoucherMinutes, siteConfigFromLocation, siteConfigForStoredVoucher, buildVoucherNote, isUnifiLocation } from "@/lib/unifi";
import { buildContractDepositSnapshot } from "@/lib/proposal-deposit-claim";
import { resolveContractCommitment } from "@/lib/contract-commitment";
import { hasCommitmentTerms } from "@/lib/proposal-terms";
import { canCompleteOn } from "@/lib/contract-exit";
import { isEscalationCycle } from "@/lib/escalation-cycle";
import { syncCyclePhases, CYCLE_FIXED_LINES_ERROR } from "@/lib/escalation-cycle-server";
import { hasFixedLines } from "@/lib/line-item-escalation";
import { completeExitOnTerminate, getLiveExit, openExitForEndedContract } from "@/lib/contract-exit-server";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("contracts")
    .select("*, lead:leads!contracts_lead_id_fkey(id, first_name, last_name, company, email, phone, mobile, pan_number, gst_number, street, city, state, zip_code, country, entity_type), proposal:proposals!contracts_proposal_id_fkey(id, proposal_number, title, location_id, payment_status, deposit_payment_status, payment_received_at, deposit_payment_received_at, security_deposit_months, tenure_months, lock_in_months, notice_period_months), commitment_overridden_by_user:users!contracts_commitment_overridden_by_fkey(full_name), location:locations!contracts_location_id_fkey(id, name, code, address, city, state, proposal_amenity_icons, agreement_terms), signed_document:documents!contracts_signed_document_id_fkey(id, title, file_name, file_path, mime_type, size_bytes, created_at), sent_by_user:users!contracts_sent_by_fkey(full_name), viewed_by_user:users!contracts_viewed_by_fkey(full_name), accepted_by_user:users!contracts_accepted_by_fkey(full_name), rejected_by_user:users!contracts_rejected_by_fkey(full_name), activated_by_user:users!contracts_activated_by_fkey(full_name), terminated_by_user:users!contracts_terminated_by_fkey(full_name), renewed_by_user:users!contracts_renewed_by_fkey(full_name), created_by_user:users!contracts_created_by_fkey(full_name), rate_phases:contract_rate_phases(*), recurring_addons:contract_addons(*)")
    .eq("id", id)
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Contract not found" }, { status: 404 });

  // Flatten actor names for the lifecycle component
  const actorNames: Record<string, string | null> = {};
  for (const key of ["sent", "viewed", "accepted", "rejected", "activated", "terminated", "renewed", "created"] as const) {
    const joined = (data as Record<string, unknown>)[`${key}_by_user`] as { full_name: string } | null;
    actorNames[`${key}_by_name`] = joined?.full_name || null;
    delete (data as Record<string, unknown>)[`${key}_by_user`];
  }

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (dbUser?.id) {
    await logView(supabase, { entityType: "contract", entityId: id, performedBy: dbUser.id });
  }

  // Parent contract number for the renewal-chain link — fetched separately
  // rather than embedded in the select() above: PostgREST's self-referencing
  // embed for contracts!contracts_parent_contract_id_fkey doesn't resolve
  // against this project's schema cache (confirmed directly, not just a
  // stale-cache blip), so a plain follow-up query sidesteps it entirely.
  let parentContract: { id: string; contract_number: string } | null = null;
  if (data.parent_contract_id) {
    const { data: parent } = await supabase
      .from("contracts")
      .select("id, contract_number")
      .eq("id", data.parent_contract_id)
      .maybeSingle();
    parentContract = parent;
  }

  // The renewal made from this contract, for the "what's left" bar: once Renew
  // is pressed the work moves to that contract, so the bar links there.
  let renewalChild: { id: string; contract_number: string; status: string; created_at: string } | null = null;
  if (["renewal_in_progress", "renewed"].includes(data.status)) {
    const { data: child, error: childError } = await supabase
      .from("contracts")
      .select("id, contract_number, status, created_at")
      .eq("parent_contract_id", id)
      .not("status", "in", "(rejected,terminated)")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (childError) console.error("[contracts GET] renewal child lookup failed:", childError.message);
    renewalChild = child;
  }

  // Who decided the negotiated escalation, and when — shown on the renewal's
  // approval banner. Read through the user client: approval_requests is readable
  // by any signed-in user, and the name comes from the same join the rest of
  // this route uses.
  let escalationDecision: { acted_by_name: string | null; acted_at: string | null; rejection_reason: string | null } | null = null;
  if (data.escalation_approval_id && data.escalation_approval_status && data.escalation_approval_status !== "pending") {
    const { data: ar } = await supabase
      .from("approval_requests")
      .select("acted_at, rejection_reason, acted_by_user:users!approval_requests_acted_by_fkey(full_name)")
      .eq("id", data.escalation_approval_id)
      .maybeSingle();
    if (ar) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const actor = (ar as any).acted_by_user as { full_name: string } | null;
      escalationDecision = { acted_by_name: actor?.full_name ?? null, acted_at: ar.acted_at ?? null, rejection_reason: ar.rejection_reason ?? null };
    }
  }

  const renewalProrataGate = data.is_renewal && data.status !== "active"
    ? await getRenewalProrataGate(createAdminClient(), data)
    : null;

  // A part-paid first invoice the contract could still activate on (shown on the contract page).
  const proposalPaymentStatus = (data.proposal as { payment_status?: string } | null)?.payment_status;
  const prorataShortfall = data.proposal_id && !data.deposit_carried_from && data.status === "accepted" && proposalPaymentStatus !== "paid"
    ? await loadProrataShortfall(createAdminClient(), data.proposal_id)
    : null;

  return NextResponse.json({
    data: {
      ...data,
      ...actorNames,
      prorata_shortfall: prorataShortfall,
      parent_contract: parentContract,
      renewal_child: renewalChild,
      escalation_decision: escalationDecision,
      renewal_prorata_blocking: renewalProrataGate?.blocking ?? false,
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

  const body = await request.json();
  const allowedFields: Record<string, unknown> = {};

  if (body.status) allowedFields.status = body.status;
  if (body.start_date) allowedFields.start_date = body.start_date;
  if (body.location_id !== undefined) allowedFields.location_id = body.location_id || null;
  if (body.notes !== undefined) allowedFields.notes = body.notes;
  if (body.termination_reason) allowedFields.termination_reason = body.termination_reason;
  if (body.next_billing_date) allowedFields.next_billing_date = body.next_billing_date;
  if (body.end_date) allowedFields.end_date = body.end_date;
  if (body.tenure_months) allowedFields.tenure_months = body.tenure_months;
  if (body.lock_in_months !== undefined) allowedFields.lock_in_months = body.lock_in_months ?? null;
  if (body.renewed_at) allowedFields.renewed_at = body.renewed_at;
  if (body.signed_document_id !== undefined) allowedFields.signed_document_id = body.signed_document_id;
  if (body.billing_mode !== undefined && ["proforma_first", "gst_direct"].includes(body.billing_mode as string)) {
    allowedFields.billing_mode = body.billing_mode;
  }

  // Department ID — printer-side identifier mapped to this contract.
  // Empty string is normalised to NULL so unique-per-location stays clean.
  // Accepts both `department_id` (current) and the legacy `printer_department_id`
  // alias for backwards-compat with any older callers.
  const rawDept = body.department_id ?? body.printer_department_id;
  if (rawDept !== undefined) {
    const trimmed = (typeof rawDept === "string" ? rawDept.trim() : rawDept) || null;
    allowedFields.department_id = trimmed;
  }

  // Customer PO number — the annual purchase order the customer's own
  // invoice processing requires on every statement for this contract.
  if (body.po_number !== undefined) {
    const trimmed = (typeof body.po_number === "string" ? body.po_number.trim() : body.po_number) || null;
    allowedFields.po_number = trimmed;
  }

  if (body.escalation_cycle_months !== undefined) {
    if (body.escalation_cycle_months !== null && !isEscalationCycle(body.escalation_cycle_months)) {
      return NextResponse.json({ error: "Escalation cycle must be 11 or 12 months, or off" }, { status: 400 });
    }
    allowedFields.escalation_cycle_months = body.escalation_cycle_months;
  }

  if (Object.keys(allowedFields).length === 0) {
    return NextResponse.json({ error: "No valid fields" }, { status: 400 });
  }

  // Resolve the CRM user ID early — needed for _by actor columns and audit log
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!canEditContractFields(dbUser?.role, Object.keys(allowedFields))) {
    return NextResponse.json({ error: "Your role cannot make this change to a contract" }, { status: 403 });
  }

  const { data: oldContract } = await supabase.from("contracts").select("*").eq("id", id).single();
  if (!oldContract) {
    return NextResponse.json({ error: "Contract not found" }, { status: 404 });
  }

  // The cycle is part of the agreement the customer signs: it can only be
  // changed while the contract is still a draft. After that it is locked, like
  // the stepped fees generated from it.
  if (
    "escalation_cycle_months" in allowedFields &&
    (allowedFields.escalation_cycle_months ?? null) !== (oldContract.escalation_cycle_months ?? null)
  ) {
    if (oldContract.status !== "draft") {
      return NextResponse.json(
        { error: "The escalation cycle can only be changed while the contract is a draft. It is part of the agreement once sent." },
        { status: 409 }
      );
    }
    if (allowedFields.escalation_cycle_months && hasFixedLines(oldContract.items)) {
      return NextResponse.json({ error: CYCLE_FIXED_LINES_ERROR }, { status: 400 });
    }
  }
  // The cycle's steps count from the phase anchor. While it still follows the
  // start date, moving the start date moves it too (activation does the same).
  if (
    oldContract.escalation_cycle_months &&
    allowedFields.start_date &&
    allowedFields.start_date !== oldContract.start_date &&
    oldContract.phase_start_date === oldContract.start_date
  ) {
    allowedFields.phase_start_date = allowedFields.start_date;
  }

  // Preserve document history when the signed document is swapped through
  // this general-purpose route (e.g. the "Signed Contract → Replace" button)
  // rather than the dedicated reupload-agreement flow — otherwise the
  // previous executed document is silently discarded with no trace, which is
  // exactly what reupload-agreement/route.ts exists to prevent. Chaining it
  // here means every caller that changes signed_document_id gets history for
  // free, not just the one dedicated route.
  if (
    allowedFields.signed_document_id &&
    oldContract.signed_document_id &&
    allowedFields.signed_document_id !== oldContract.signed_document_id
  ) {
    const adminSupabase = await createAdminClient();
    const { data: oldDoc } = await adminSupabase
      .from("documents")
      .select("version")
      .eq("id", oldContract.signed_document_id)
      .single();
    if (oldDoc) {
      await adminSupabase
        .from("documents")
        .update({
          version: (oldDoc.version || 1) + 1,
          parent_document_id: oldContract.signed_document_id,
        })
        .eq("id", allowedFields.signed_document_id as string);
    }
  }

  // Department ID rules:
  //   - A contract must have a location to receive a department ID (printers
  //     are physical, tied to a building). Setting an ID on a location-less
  //     contract is rejected with 400.
  //   - The ID is unique per location; the same ID can exist at different
  //     locations (each location has its own print server / printer cards).
  if (allowedFields.department_id != null && allowedFields.department_id !== oldContract.department_id) {
    const locId = (allowedFields.location_id as string | null) ?? oldContract.location_id;
    if (!locId) {
      return NextResponse.json({
        error: "Assign a location to the contract before mapping a Department ID",
      }, { status: 400 });
    }

    const { data: clash } = await supabase
      .from("contracts")
      .select("contract_number")
      .eq("location_id", locId)
      .eq("department_id", allowedFields.department_id)
      .neq("id", id)
      .maybeSingle();
    if (clash) {
      return NextResponse.json({
        error: `Department ID "${allowedFields.department_id}" is already used by ${clash.contract_number} at this location`,
      }, { status: 409 });
    }
  }

  // Term / lock-in agreed on the proposal stay locked after creation too —
  // same gate as POST /api/contracts. Contracts from proposals that predate
  // structured terms (and renewals, which have no proposal) are unaffected.
  if (("tenure_months" in allowedFields || "lock_in_months" in allowedFields) && oldContract.proposal_id) {
    const { data: linkedProposal } = await supabase
      .from("proposals")
      .select("proposal_number, tenure_months, lock_in_months, notice_period_months")
      .eq("id", oldContract.proposal_id)
      .single();
    if (linkedProposal && hasCommitmentTerms(linkedProposal)) {
      const commitment = resolveContractCommitment({
        proposal: linkedProposal,
        submitted: {
          tenure_months: (allowedFields.tenure_months as number | undefined) ?? oldContract.tenure_months,
          lock_in_months: (allowedFields.lock_in_months as number | null | undefined) ?? oldContract.lock_in_months ?? undefined,
          notice_period_months: oldContract.notice_period_months ?? undefined,
        },
        overrideReason: body.commitment_override_reason,
        isAdmin: dbUser?.role === "admin",
      });
      if (!commitment.ok) {
        return NextResponse.json({ error: commitment.error }, { status: commitment.status });
      }
      if (commitment.overridden) {
        allowedFields.commitment_override_reason = String(body.commitment_override_reason).trim();
        allowedFields.commitment_overridden_by = dbUser?.id ?? null;
        allowedFields.commitment_overridden_at = new Date().toISOString();
      }
    }
  }

  // Only admins may bypass the proposal payment gate
  if (body.payment_override_reason && dbUser?.role !== "admin") {
    return NextResponse.json(
      { error: "Only admins can override the payment requirement" },
      { status: 403 }
    );
  }

  // start_date is a placeholder until the linked proposal's pro-rata invoice
  // is paid — editable while start_date_confirmed is false, locked once true
  // (always true after activation). The admin payment_override_reason path
  // (already gated to admin role above) can still push it through when
  // locked, but only as part of the same request that activates the
  // contract — it must not become a general-purpose bypass for editing
  // start_date on a contract that's already active. (allowedFields.start_date
  // was staged earlier, before oldContract was available to check.)
  if (allowedFields.start_date !== undefined) {
    const overrideUnlocksThisRequest = !!body.payment_override_reason && body.status === "active";
    if (oldContract.start_date_confirmed && !overrideUnlocksThisRequest) {
      return NextResponse.json({
        error: "Start date is locked — the linked proposal's pro-rata invoice has already been paid. Use the admin override while activating to change it.",
      }, { status: 400 });
    }
  }

  // Set when an attributed ad-hoc invoice stands in for the proposal's own
  // pro-rata payment at activation. Merged into the audit entry below, which is
  // built after this block.
  let prorataSatisfiedByInvoice: string | null = null;
  // Set when the contract activates with a part-paid deposit (see the snapshot below).
  let partialDepositClaimed: { paid: number; required: number; pending: number } | null = null;
  // Set when the contract activates while the proposal's first invoice is a little short.
  let prorataShortfallAccepted: { shortfall: ProrataShortfall; reason: string | null } | null = null;
  // Set when a never-activated contract is closed via Withdraw (stored as
  // `terminated`), so the audit trail distinguishes it from a live termination.
  let withdrawnBeforeActivation = false;

  // Handle special status transitions
  if (body.status && body.status !== oldContract.status) {
    // Validate transition is allowed
    const allowed = CONTRACT_STATUS_TRANSITIONS[oldContract.status];
    if (!allowed || !allowed.includes(body.status)) {
      return NextResponse.json({
        error: `Cannot move contract from "${oldContract.status}" to "${body.status}". Allowed transitions: ${(allowed || []).join(", ") || "none (terminal status)"}`,
      }, { status: 400 });
    }

    const now = new Date().toISOString();
    const actorId = dbUser?.id || null;
    if (body.status === "sent") {
      allowedFields.sent_at = body.sent_at || now;
      allowedFields.sent_by = actorId;
    } else if (body.status === "viewed") {
      allowedFields.viewed_at = body.viewed_at || now;
      allowedFields.viewed_by = actorId;
    } else if (body.status === "accepted") {
      // draft → accepted (skipping sent/viewed) is only for a draft that
      // already has a signed agreement attached — e.g. a customer-signed
      // scan uploaded off-band before Send Agreement was ever clicked.
      // "Send Agreement" only renders while signed_document is unset (see
      // the contract detail page), so once a document is attached there's
      // otherwise no way to move the contract past draft at all. Restricted
      // to admin/manager since it bypasses the normal send/view
      // acknowledgement steps — same roles as contract termination.
      if (oldContract.status === "draft") {
        if (!oldContract.signed_document_id) {
          return NextResponse.json({
            error: "Cannot mark a draft contract accepted without a signed agreement attached first.",
          }, { status: 400 });
        }
        if (!["admin", "manager"].includes(dbUser?.role ?? "")) {
          return NextResponse.json(
            { error: "Only admins and managers can mark a draft contract accepted directly." },
            { status: 403 }
          );
        }
      }
      allowedFields.accepted_at = body.accepted_at || now;
      allowedFields.accepted_by = actorId;
    } else if (body.status === "rejected") {
      allowedFields.rejected_at = body.rejected_at || now;
      allowedFields.rejected_by = actorId;
    } else if (body.status === "active") {
      // Block activation if escalation approval is pending. The request itself
      // is authoritative: the contract's status flag can be missing while a
      // request is still open.
      const { count: openEscalationRequests } = await createAdminClient()
        .from("approval_requests")
        .select("id", { count: "exact", head: true })
        .eq("entity_type", "contract")
        .eq("entity_id", id)
        .eq("status", "pending")
        .in("approval_type", ["escalation_reduction", "escalation_waiver"]);
      if (oldContract.escalation_approval_status === "pending" || (openEscalationRequests ?? 0) > 0) {
        return NextResponse.json({
          error: "Cannot activate: escalation rate approval is pending. Ask your admin to approve the negotiated rate first.",
        }, { status: 400 });
      }
      // A rejected escalation does not block activation: the reject already put
      // the renewal back on the standard rate, which needs no approval. Asking
      // for a lower rate again opens a new request (renew route), which blocks
      // above while it is pending.

      // Renewal contracts carry the deposit forward — skip the proposal
      // payment gate when deposit_carried_from is set.
      const isRenewal = !!oldContract.deposit_carried_from;
      // Set when the deposit is part-paid but over the activation threshold (see below).
      let partialDepositAtActivation: Awaited<ReturnType<typeof loadDepositCollection>> | null = null;

      // Payment gate — skipped for renewals (deposit carried forward)
      if (!isRenewal && !body.payment_override_reason) {
        // Hard gate: proposal must be linked before any new contract can be activated.
        // This ensures deposit + pro-rata are always collected before occupancy begins.
        if (!oldContract.proposal_id) {
          return NextResponse.json({
            error: "Cannot activate: no proposal is linked to this contract. Link the corresponding proposal (which must have deposit + pro-rata collected) before activating.",
          }, { status: 400 });
        }

        const { data: proposal } = await supabase
          .from("proposals")
          .select("payment_status, deposit_payment_status, security_deposit_months, security_deposit_amount, deposit_exception_amount, deposit_credit_amount, deposit_waiver_verified_at, deposit_claimed_by_contract_id")
          .eq("id", oldContract.proposal_id)
          .single();

        if (!proposal) {
          return NextResponse.json({
            error: "Cannot activate: linked proposal could not be retrieved. Verify the proposal exists and is accessible.",
          }, { status: 400 });
        }

        // The pro-rata / first invoice isn't always collected through the
        // proposal's own Razorpay link — NEFT, a delta-seat expansion, or a
        // corrected amount often gets billed through an ad-hoc invoice instead.
        // A paid ad-hoc invoice explicitly attributed to this contract as the
        // first invoice settles the same obligation, so it satisfies the gate.
        // Only ACTIVATION_UNBLOCKING_PURPOSE counts: an unrelated paid ad-hoc
        // charge attributed to the contract must never open this gate.
        let prorataInvoice: { invoice_number: string; total_amount: number } | null = null;
        if (proposal.payment_status !== "paid") {
          const { data: attributed } = await supabase
            .from("proforma_invoices")
            .select("invoice_number, total_amount")
            .eq("contract_id", id)
            .eq("attribution_purpose", ACTIVATION_UNBLOCKING_PURPOSE)
            .eq("status", "paid")
            .limit(1)
            .maybeSingle();
          prorataInvoice = attributed ?? null;
        }

        // A part-paid first invoice within the agreed bands may still activate
        // (see src/lib/prorata-shortfall.ts); the balance stays open on the statement.
        const shortfall = proposal.payment_status !== "paid" && !prorataInvoice
          ? await loadProrataShortfall(createAdminClient(), oldContract.proposal_id)
          : null;
        const shortfallAcceptable = !!shortfall && (shortfall.tier === "small" || shortfall.tier === "wide");

        const missing: string[] = [];
        if (proposal.payment_status !== "paid" && !prorataInvoice && !shortfallAcceptable) {
          missing.push("pro-rata / first invoice payment");
        }
        const depositRequired = Number(proposal.security_deposit_months || 0) > 0;
        // A proposal's collected deposit belongs to whichever contract first
        // claims it (see the snapshot block below) — if a different contract
        // already claimed it, this proposal's "paid" status doesn't cover
        // this contract too. It needs its own separate deposit collection.
        const depositClaimedByOther = !!proposal.deposit_claimed_by_contract_id
          && proposal.deposit_claimed_by_contract_id !== id;
        // Staff can cover this contract's deposit from the customer's pooled,
        // already-collected deposit (Apply button → apply-pooled-deposit route)
        // instead of collecting it again or asking an admin for an override.
        const depositCoveredByPool = Number(oldContract.deposit_pool_applied_amount || 0) > 0;
        // Deposit collected in parts: more than half received lets the contract
        // activate with a pending-balance warning (the pro-rata invoice is still
        // required above). The caller must acknowledge the warning.
        const partial = depositRequired && !depositCoveredByPool && proposal.deposit_payment_status !== "paid" && !depositClaimedByOther
          ? await loadDepositCollection(createAdminClient(), { id: oldContract.proposal_id, ...proposal })
          : null;
        if (depositRequired && !depositCoveredByPool && (proposal.deposit_payment_status !== "paid" || depositClaimedByOther)) {
          if (partial?.allowsActivation) {
            partialDepositAtActivation = partial;
          } else {
            missing.push(depositClaimedByOther
              ? "security deposit (already claimed by another contract activated from this same proposal — apply the customer's available deposit to this contract, or collect a separate one)"
              : "security deposit");
          }
        }
        if (!depositRequired && !proposal.deposit_waiver_verified_at) missing.push("admin deposit waiver OTP approval");
        if (missing.length > 0) {
          return NextResponse.json({
            error: `Cannot activate: ${missing.join(" and ")} not yet collected on the linked proposal`,
          }, { status: 400 });
        }
        if (shortfall && shortfallAcceptable) {
          if (!canAcceptProrataShortfall(shortfall.tier, dbUser?.role)) {
            return NextResponse.json({
              error: `${prorataShortfallWarning(shortfall)} Only an admin or manager can activate with a shortfall this size.`,
              code: "PRORATA_SHORTFALL_APPROVER_REQUIRED",
              shortfall,
            }, { status: 403 });
          }
          if (body.acknowledge_prorata_shortfall !== true) {
            return NextResponse.json({
              error: `${prorataShortfallWarning(shortfall)} Confirm to activate with this balance still to collect (do this from the contract page).`,
              code: "PRORATA_SHORTFALL_ACK_REQUIRED",
              shortfall,
            }, { status: 409 });
          }
          const shortfallReason = typeof body.prorata_shortfall_reason === "string" ? body.prorata_shortfall_reason.trim() : "";
          if (shortfall.tier === "wide" && shortfallReason.length < PRORATA_SHORTFALL_REASON_MIN_LENGTH) {
            return NextResponse.json({
              error: `Say why this can start before the invoice is nearly paid (at least ${PRORATA_SHORTFALL_REASON_MIN_LENGTH} characters).`,
              code: "PRORATA_SHORTFALL_REASON_REQUIRED",
              shortfall,
            }, { status: 400 });
          }
          prorataShortfallAccepted = { shortfall, reason: shortfallReason || null };
        }
        if (partialDepositAtActivation && body.acknowledge_partial_deposit !== true) {
          return NextResponse.json({
            error: `${partialDepositWarning(partialDepositAtActivation)} Confirm to activate with the deposit pending (do this from the contract page).`,
            code: "PARTIAL_DEPOSIT_ACK_REQUIRED",
            deposit: partialDepositAtActivation,
          }, { status: 409 });
        }

        // Record which invoice stood in for the proposal payment, so the
        // activation is explainable later without re-deriving it.
        if (prorataInvoice) {
          prorataSatisfiedByInvoice = `${prorataInvoice.invoice_number} (${prorataInvoice.total_amount})`;
        }
      }
      // Renewals carry the deposit forward, but a mid-month start still owes a
      // pro-rata invoice for the balance of that month. Nothing else raises it:
      // activation raises no invoice (see below) and the monthly rent run opens
      // at the FOLLOWING month. So the pro-rata must be sent (or admin-waived)
      // before activation — otherwise the partial month is silently never billed
      // (TWV-C-0155, Oct 2026). Sending stays a deliberate click on the Pro-Rata
      // card; activation itself never emails a customer.
      if (isRenewal) {
        const prorataGate = await getRenewalProrataGate(createAdminClient(), oldContract);
        if (prorataGate.blocking) {
          return NextResponse.json({ error: PRORATA_UNSENT_ERROR, code: "PRORATA_UNSENT" }, { status: 400 });
        }
      }

      // Snapshot the proposal's deposit fields onto the contract at the
      // moment of activation — after this, the contract owns its own
      // deposit ledger and never needs the proposal join again. Skipped for
      // renewals (deposit_carried_from already resolves to the ancestor's
      // own snapshot) and decoupled from payment_override_reason so an
      // admin-override activation still gets whatever the proposal has.
      if (!isRenewal && oldContract.proposal_id) {
        const { data: depositSnapshot } = await supabase
          .from("proposals")
          .select("security_deposit_amount, security_deposit_months, deposit_exception_amount, deposit_credit_amount, deposit_payment_status, deposit_payment_amount, deposit_payment_reference, deposit_payment_medium, deposit_payment_received_at, deposit_internal_notes, occupation_start_date, deposit_claimed_by_contract_id")
          .eq("id", oldContract.proposal_id)
          .single();

        if (depositSnapshot) {
          // Nothing to claim (not_required/waived/still-pending) or already
          // claimed by this same contract — no DB round-trip needed, this
          // contract is entitled to the proposal's payment fields as-is.
          // When the customer's pooled deposit was applied to this contract,
          // it must not also claim the proposal's own payment — that would
          // count the same deposit twice.
          const poolApplied = Number(oldContract.deposit_pool_applied_amount || 0);
          // A deposit collected in parts and still short: this contract holds the
          // money received so far, so it must claim the proposal's deposit now
          // (like a paid one) — otherwise a second contract off the same proposal
          // could claim it, and the balance paid later would have no owner.
          const partsCollection = poolApplied <= 0 && depositSnapshot.deposit_payment_status !== "paid"
            ? await loadDepositCollection(createAdminClient(), { id: oldContract.proposal_id, ...depositSnapshot })
            : null;
          const partsHeld = !!partsCollection && partsCollection.paid > 0;
          let claimGranted = poolApplied > 0
            ? false
            : (depositSnapshot.deposit_payment_status !== "paid" && !partsHeld) ||
              depositSnapshot.deposit_claimed_by_contract_id === id;

          if (!claimGranted && poolApplied <= 0) {
            // Paid, and not yet claimed by this contract — a proposal's
            // collected deposit can only ever belong to one contract, so
            // claim it atomically. WHERE ... IS NULL means only the request
            // that actually wins a race (two contracts off the same
            // proposal activating near-simultaneously) gets the update
            // applied — a plain read-then-write here would let both win.
            const admin = createAdminClient();
            const { data: claimed } = await admin
              .from("proposals")
              .update({ deposit_claimed_by_contract_id: id })
              .eq("id", oldContract.proposal_id)
              .is("deposit_claimed_by_contract_id", null)
              .select("id");
            claimGranted = !!claimed && claimed.length > 0;
          }

          Object.assign(allowedFields, buildContractDepositSnapshot(depositSnapshot, claimGranted));
          if (partsHeld && claimGranted && partsCollection) {
            const note = `Activated with ₹${partsCollection.paid.toLocaleString("en-IN")} of the ₹${partsCollection.required.toLocaleString("en-IN")} deposit received in parts (${partsCollection.percent}%); ₹${partsCollection.pending.toLocaleString("en-IN")} still pending.`;
            allowedFields.deposit_internal_notes = [note, depositSnapshot.deposit_internal_notes].filter(Boolean).join(" ");
            partialDepositClaimed = partsCollection;
          }
          if (poolApplied > 0) {
            allowedFields.deposit_internal_notes =
              `₹${poolApplied} of this contract's security deposit is covered by the customer's pooled deposit (applied before activation); it was collected under another of their contracts.`;
          }
        }

        // Lock start_date to the paid pro-rata invoice's occupation date —
        // once payment has actually been collected against a specific date,
        // that date is authoritative and the placeholder entered earlier no
        // longer is. Admin overrides skip the re-derivation and keep
        // whatever start_date this same request explicitly set (or the
        // existing value if it didn't), consistent with the payment gate
        // bypass above.
        if (!body.payment_override_reason) {
          const lockedStartDate = depositSnapshot?.occupation_start_date || oldContract.start_date;
          if (lockedStartDate !== oldContract.start_date) {
            allowedFields.start_date = lockedStartDate;
            // phase_start_date (the rate-escalation clock anchor) defaults to
            // start_date at creation but is independently editable — only
            // re-sync it here if it was never moved off that default.
            if (oldContract.phase_start_date === oldContract.start_date) {
              allowedFields.phase_start_date = lockedStartDate;
            }
          }
        }
      }

      // start_date is locked from this point on — no route allows editing it
      // once active. Renewals are out of scope for this: their draft
      // start_date is managed entirely by the renewal edit-terms flow, and
      // start_date_confirmed already defaults to true for them.
      if (!isRenewal) {
        allowedFields.start_date_confirmed = true;
        allowedFields.start_date_locked_at = now;
      }

      allowedFields.activated_at = now;
      allowedFields.activated_by = actorId;
    } else if (body.status === "terminated") {
      const isWithdrawal = (CONTRACT_PRE_ACTIVATION_STATUSES as readonly string[]).includes(oldContract.status);
      if (isWithdrawal) {
        if (oldContract.is_renewal) {
          return NextResponse.json(
            { error: "A renewal draft can't be withdrawn — use Cancel Renewal on the original contract instead" },
            { status: 400 }
          );
        }
        if (!canWithdrawContract(oldContract, dbUser?.role)) {
          return NextResponse.json(
            { error: "Only admins, managers and sales reps can withdraw a contract" },
            { status: 403 }
          );
        }
        withdrawnBeforeActivation = true;
      } else if (!["admin", "manager"].includes(dbUser?.role ?? "")) {
        // Admins and managers may terminate directly. Sales may only complete an
        // exit that is in notice, which is how the exit page terminates.
        const exitInNotice = dbUser?.role === "sales_rep"
          && (await getLiveExit(createAdminClient(), id))?.status === "in_notice";
        if (!exitInNotice) {
          return NextResponse.json(
            { error: "Only admins and managers can terminate a contract directly. Sales can start an exit and complete it on its last day." },
            { status: 403 }
          );
        }
      }
      if (!body.termination_reason && !allowedFields.termination_reason) {
        return NextResponse.json({ error: "Termination reason is required" }, { status: 400 });
      }
      // A contract with an exit in notice can only be terminated from its last
      // day. (An admin can still shorten the exit's last day on the exit page.)
      if (!isWithdrawal) {
        const liveExit = await getLiveExit(createAdminClient(), id);
        if (liveExit?.status === "in_notice" && !canCompleteOn(liveExit.last_day, new Date())) {
          return NextResponse.json(
            { error: `This exit's last day is ${liveExit.last_day}. Complete it on or after that day, or change the last day on the exit page.` },
            { status: 409 }
          );
        }
      }
      allowedFields.terminated_at = now;
      allowedFields.terminated_by = actorId;
    } else if (body.status === "renewal_in_progress") {
      // No special timestamp — just a status change
    } else if (body.status === "renewed") {
      allowedFields.renewed_at = now;
      allowedFields.renewed_by = actorId;
    }
  }

  const { data, error } = await createAdminClient(user.id)
    .from("contracts")
    .update(allowedFields)
    .eq("id", id)
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Add-ons left on the default dates follow the term when it moves.
  if (oldContract.start_date && oldContract.end_date && data?.start_date && data?.end_date) {
    await syncAddonsToContractTerm(
      createAdminClient(),
      id,
      { start: oldContract.start_date as string, end: oldContract.end_date as string },
      { start: data.start_date as string, end: data.end_date as string }
    );
  }

  // Keep the stepped fees in step with whatever just moved (dates, cycle, or
  // the activation re-anchor). Failing loudly: a stale schedule bills the wrong fee.
  if (data?.escalation_cycle_months || oldContract.escalation_cycle_months) {
    const cycleSync = await syncCyclePhases(createAdminClient(), id, { activating: body.status === "active" });
    if (!cycleSync.ok) {
      return NextResponse.json(
        { error: `Saved, but the escalation schedule could not be updated: ${cycleSync.error}. Save again before sending the agreement.` },
        { status: 500 }
      );
    }
  }

  // Close the exit workflow when a live contract is terminated: marks the exit
  // completed and tells the team, or opens one when there was none.
  if (body.status === "terminated" && oldContract.status !== "terminated" && !withdrawnBeforeActivation) {
    const { data: leadRow } = await createAdminClient()
      .from("leads").select("first_name, last_name, company").eq("id", oldContract.lead_id).maybeSingle();
    const completed = await completeExitOnTerminate(createAdminClient(), {
      contractId: id,
      contractNumber: (oldContract.contract_number as string | null) ?? null,
      actorId: dbUser?.id ?? null,
      customer: leadRow?.company || `${leadRow?.first_name ?? ""} ${leadRow?.last_name ?? ""}`.trim() || "Customer",
    });
    // Terminated without an exit: open one so the deposit isn't forgotten.
    if (!completed) await openExitForEndedContract(createAdminClient(), { contractId: id, actorId: dbUser?.id ?? null });
  }

  if (dbUser?.id && oldContract) {
    const auditChanges = diffChanges(oldContract as Record<string, unknown>, allowedFields);
    // If admin used the payment override, record the reason explicitly in the audit trail
    if (body.payment_override_reason && body.status === "active") {
      auditChanges["payment_override_reason"] = { old: null, new: body.payment_override_reason };
    }
    if (body.status === "active" && Number(oldContract.deposit_pool_applied_amount || 0) > 0 && !oldContract.deposit_carried_from) {
      auditChanges["deposit_covered_by_pool"] = { old: null, new: Number(oldContract.deposit_pool_applied_amount) };
    }
    if (partialDepositClaimed) {
      auditChanges["deposit_activated_while_part_paid"] = { old: null, new: { paid: partialDepositClaimed.paid, required: partialDepositClaimed.required, pending: partialDepositClaimed.pending } };
    }
    if (prorataShortfallAccepted) {
      const { shortfall, reason } = prorataShortfallAccepted;
      auditChanges["prorata_activated_while_short"] = {
        old: null,
        new: { statement: shortfall.statement_number, paid: shortfall.paid, total: shortfall.total, balance: shortfall.balance, tier: shortfall.tier, reason },
      };
    }
    if (prorataSatisfiedByInvoice) {
      auditChanges["prorata_satisfied_by_invoice"] = { old: null, new: prorataSatisfiedByInvoice };
    }
    if (withdrawnBeforeActivation) {
      auditChanges["withdrawn_before_activation"] = { old: null, new: true };
    }
    logAudit(supabase, {
      entityType: "contract",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: auditChanges,
    });
  }

  // Auto-advance lead status when contract becomes active
  if (body.status === "active" && oldContract.status !== "active") {
    await autoUpdateLeadStatus(supabase, oldContract.lead_id, "contract");

    // Resolve the lead's enquiry as Converted. The daily enquiry-reconcile cron is the backstop,
    // so a failure here must never fail the activation.
    try {
      await reconcileLeadEnquiries(createAdminClient(), [oldContract.lead_id]);
    } catch (err) {
      console.error("[contract activation] enquiry reconcile failed:", err instanceof Error ? err.message : "unknown");
    }

    // Activation deliberately raises NO invoice.
    //
    // It used to call generateMonthlyStatements() — the legacy combined
    // generator — on the reasoning that "contracts activated mid-month would
    // have no bill until the cron". Under the proposal → contract split that
    // reasoning no longer holds, and the hook actively caused the gap it was
    // meant to prevent:
    //   • The proposal already collected the deposit and the pro-rata for the
    //     partial start month. There is nothing outstanding at activation.
    //   • Contract billing starts at the first FULL month, which the month-end
    //     rent run covers on its own.
    //   • The hook anchored on the activation date rather than the contract, so
    //     a contract activated after its own first billing month got a draft for
    //     the month after ACTIVATION — and every month in between was billed by
    //     nobody: the run had skipped it (not yet active), the hook jumped past
    //     it. Four contracts lost their August 2026 rent this way.
    //   • It emitted legacy `combined` statements that the rent + usage split
    //     then had to void and supersede.
    //
    // What activation does instead is REPORT. Months already past their billing
    // run with no rent statement are recorded on the audit trail and surfaced on
    // the contract, for a person to decide about. Never auto-billed: rent is
    // sometimes invoiced outside the CRM, and silently raising back-dated
    // invoices against a customer is not a side effect a status change may have.
    try {
      const admin = createAdminClient();
      // The whole renewal chain, not just this row: a renewal's opening months
      // are billed on its parent while it awaits activation, so checking one
      // contract in isolation reports paid months as unbilled.
      const chain = await renewalChainContractIds(admin, id);
      const { data: existing } = await admin
        .from("billing_statements")
        .select("contract_id, billed_on_behalf_of_contract_id, statement_type, status, period_start, period_end, prepaid_month, prepaid_year, voided_at")
        .in("contract_id", chain);
      const prorata = oldContract.proposal_id
        ? (await fetchProrataCoverageByProposal(admin, [oldContract.proposal_id as string])).get(oldContract.proposal_id as string) ?? []
        : [];

      const missing = unbilledMonths({
        startDate: oldContract.start_date as string,
        endDate: oldContract.end_date as string,
        createdAt: oldContract.created_at as string,
        today: new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10),
        statements: [...((existing ?? []) as RentCoverage[]), ...prorata.map((s) => ({ ...s, contract_id: id }))],
        contractId: id,
        contractStatus: oldContract.status as string,
      });

      if (missing.length > 0) {
        const label = missing.map((m) => `${String(m.month).padStart(2, "0")}/${m.year}`).join(", ");
        logAudit(admin, {
          entityType: "contract",
          entityId: id,
          action: "update",
          performedBy: dbUser?.id ?? null,
          changes: {
            unbilled_months_at_activation: { old: null, new: label },
          },
        });
      }
    } catch (err) {
      console.error("[contract-activate] unbilled-month check failed:", err);
      // Non-fatal and non-blocking: this is a report, not a gate. The same
      // check runs on the contract's Invoices card, so a failure here loses
      // the audit entry, not the visibility.
    }

    // ── UniFi API voucher issuance (Nungambakkam LGF only) ───────────
    // For UniFi-managed locations, issue a precision-duration voucher matching
    // the exact contract end date instead of the nearest fixed-period import.
    // Non-fatal: falls back to the existing import stack if anything fails.
    if (oldContract.location_id && oldContract.end_date) {
      (async () => {
        try {
          const admin = createAdminClient();
          const { data: location } = await admin
            .from("locations")
            .select("code, unifi_site_id, unifi_console_id, wifi_voucher_mode, name")
            .eq("id", oldContract.location_id)
            .single();

          if (location && isUnifiLocation(location)) {
            const siteConfig = siteConfigFromLocation(location);
            const durationMinutes = calcVoucherMinutes(oldContract.end_date);
            const seatedCount = oldContract.seats || 1;
            const { id: unifiVoucherId, code: unifiCode } = await createUnifiVoucher({
              durationMinutes,
              note: buildVoucherNote(location.code, `contract_${data.contract_number}`),
              quota: seatedCount,
            }, siteConfig);
            // Store the UniFi voucher _id on the contract for revocation on cancellation
            await admin
              .from("contracts")
              .update({
                unifi_voucher_id: unifiVoucherId,
                unifi_voucher_console_id: siteConfig.consoleId,
                unifi_voucher_location_code: location.code ?? null,
              })
              .eq("id", id);
            console.log(`[unifi] Issued voucher ${unifiCode} (${durationMinutes} min, ${seatedCount} seats) for ${data.contract_number}`);
          }
        } catch (err) {
          // Non-fatal — log and continue. Staff can still use import-based vouchers.
          console.error("[unifi] voucher issuance on activation failed:", err);
        }
      })();
    }

    // ── Mark parent contract as "renewed" ────────────────────────────
    // Only transitions the parent now (not at draft creation), so deleting
    // a renewal draft doesn't leave the parent stuck in "renewed".
    if (oldContract.is_renewal && oldContract.parent_contract_id) {
      try {
        const admin = createAdminClient();
        await admin
          .from("contracts")
          .update({ status: "renewed", renewed_at: new Date().toISOString() })
          .eq("id", oldContract.parent_contract_id);
      } catch (err) {
        console.error("[contract-activate] failed to mark parent as renewed:", err);
      }
    }

    // ── Renewal voucher auto-issuance ──────────────────────────────────
    // When a renewal contract is activated, revoke the parent's vouchers
    // and attempt to issue fresh ones for the new tenure. Non-fatal:
    // staff can always issue manually from the Vouchers section.
    if (oldContract.is_renewal && oldContract.parent_contract_id) {
      (async () => {
        try {
          const admin = createAdminClient();

          // 1a. Revoke parent contract's UniFi API voucher (Nungambakkam LGF)
          const { data: parentContract } = await admin
            .from("contracts")
            .select("unifi_voucher_id, unifi_voucher_console_id, location_id")
            .eq("id", oldContract.parent_contract_id)
            .single();
          if (parentContract?.unifi_voucher_id) {
            // The console that issued it, not whatever the location points at now.
            revokeUnifiVoucher(parentContract.unifi_voucher_id, await siteConfigForStoredVoucher({ consoleId: parentContract.unifi_voucher_console_id, locationId: parentContract.location_id }))
              .catch((err: unknown) => console.error("[renewal-activate] UniFi voucher revocation failed:", err));
          }

          // 1b. Revoke parent contract's active import-based vouchers
          const { data: parentIssuances } = await admin
            .from("voucher_issuances")
            .select("id, voucher_id, seat_number, voucher:voucher_repository!voucher_issuances_voucher_id_fkey(voucher_code)")
            .eq("contract_id", oldContract.parent_contract_id)
            .eq("is_active", true);

          if (parentIssuances && parentIssuances.length > 0) {
            const revokeNow = new Date().toISOString();
            const issuanceIds = parentIssuances.map((i: { id: string }) => i.id);
            await admin
              .from("voucher_issuances")
              .update({ is_active: false, revoked_at: revokeNow, revoke_reason: "Renewal activated" })
              .in("id", issuanceIds);

            const voucherIds = parentIssuances
              .map((i: { voucher_id: string | null }) => i.voucher_id)
              .filter(Boolean);
            if (voucherIds.length > 0) {
              await admin
                .from("voucher_repository")
                .update({ status: "revoked" })
                .in("id", voucherIds);
            }

            // Notify IT about old voucher revocation
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const revokedRows = parentIssuances.map((i: any) => {
              const code = i.voucher?.voucher_code || "—";
              return `<tr>
                <td style="padding:6px 12px;border-bottom:1px solid #e5e7eb;text-align:center;">${i.seat_number}</td>
                <td style="padding:6px 12px;border-bottom:1px solid #e5e7eb;font-family:monospace;color:#e53e3e;">${code}</td>
              </tr>`;
            }).join("");

            resend.emails.send({
              from: EMAIL_FROM,
              replyTo: EMAIL_REPLY_TO,
              to: ["it@theworkvilla.com", "techsupport@theworkvilla.com"],
              subject: `Voucher Transition — ${oldContract.contract_number} renewed as ${data.contract_number || id}`,
              html: `
                <div style="font-family:sans-serif;max-width:640px;margin:0 auto;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
                  <div style="background:#f59e0b;padding:20px 32px;">
                    <h1 style="color:white;margin:0;font-size:20px;">WiFi Voucher Transition — Renewal</h1>
                    <p style="color:rgba(255,255,255,0.85);margin:4px 0 0;font-size:12px;">Old codes revoked, new codes pending issuance</p>
                  </div>
                  <div style="padding:28px 32px;">
                    <p style="color:#333;font-size:14px;">Contract <strong>${oldContract.contract_number}</strong> has been renewed. The following old voucher codes have been <strong>revoked</strong> and must be disabled in the WiFi system.</p>
                    <h3 style="color:#dc2626;font-size:14px;margin:16px 0 8px;">Codes to Revoke (${parentIssuances.length})</h3>
                    <table style="width:100%;border-collapse:collapse;font-size:13px;">
                      <tr style="background:#fef2f2;">
                        <th style="padding:6px 12px;text-align:center;border-bottom:2px solid #fecaca;color:#991b1b;font-size:11px;">Seat</th>
                        <th style="padding:6px 12px;text-align:left;border-bottom:2px solid #fecaca;color:#991b1b;font-size:11px;">Old Code</th>
                      </tr>
                      ${revokedRows}
                    </table>
                    <p style="color:#666;font-size:13px;margin-top:16px;">New voucher codes for the renewal contract will be issued and emailed separately.</p>
                  </div>
                  <div style="background:#015E65;padding:12px 32px;text-align:center;">
                    <p style="color:#fff;margin:0;font-size:10px;">SREE DESIGN INFRASTRUCTURE PVT LTD | The WorkVilla</p>
                  </div>
                </div>
              `,
            }).catch((err: unknown) => console.error("[renewal-activate] IT email failed:", err));

            console.log(`[renewal-activate] Revoked ${parentIssuances.length} voucher(s) from parent ${oldContract.parent_contract_id}`);
          }

          // 2. Auto-issue vouchers for the renewal contract
          // Requires: signed_document_id set on the renewal contract.
          // Uses an internal fetch to the voucher issuance endpoint (bulk mode).
          if (data.signed_document_id) {
            const baseUrl = process.env.NEXT_PUBLIC_APP_URL || `https://${process.env.VERCEL_URL || "localhost:3000"}`;
            const issueRes = await fetch(`${baseUrl}/api/contracts/${id}/vouchers`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                // Forward the user's auth cookie for RLS
                cookie: request.headers.get("cookie") || "",
              },
            });

            if (issueRes.ok) {
              const issueJson = await issueRes.json();
              console.log(`[renewal-activate] Auto-issued ${issueJson.data?.length || 0} voucher(s) for renewal ${id}`);
              if (issueJson.match_warning) {
                console.warn(`[renewal-activate] Voucher match warning: ${issueJson.match_warning}`);
              }
            } else {
              const errJson = await issueRes.json().catch(() => null);
              console.warn(`[renewal-activate] Auto-issue vouchers failed: ${errJson?.error || issueRes.status}. Staff can issue manually.`);
            }
          } else {
            console.info(`[renewal-activate] Signed document not uploaded yet — skipping auto-issuance for ${id}. Staff can issue after uploading.`);
          }
        } catch (err) {
          console.error("[renewal-activate] voucher auto-issuance failed:", err);
        }
      })();
    }
  }

  // ── COSEC: block all members on termination/expiry ───────────────────────
  if (
    (body.status === "terminated" || body.status === "expired") &&
    oldContract.status === "active"
  ) {
    (async () => {
      try {
        const admin = createAdminClient();
        // Find all active member access users for this contract
        const { data: accessUsers } = await admin
          .from("cosec_access_users")
          .select("id, cosec_user_id, device:cosec_devices(device_ip, device_port, device_password)")
          .eq("user_type", "member")
          .not("enrollment_status", "in", "(blocked,deleted)")
          .in("entity_id",
            // subquery: get all contract_member ids for this contract
            (await admin.from("contract_members").select("id").eq("contract_id", id)).data?.map(m => m.id) ?? []
          );

        if (!accessUsers || accessUsers.length === 0) return;

        const now = new Date().toISOString();
        await Promise.allSettled(accessUsers.map(async (au) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const dev = au.device as any;
          if (!dev) return;
          await admin.from("cosec_access_users")
            .update({ enrollment_status: "blocked", blocked_at: now, updated_at: now })
            .eq("id", au.id);
          // If the door is offline this stays queued and the events cron applies it later.
          await applyDoorChange(admin, {
            rowId: au.id,
            device: { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
            cosecUserId: au.cosec_user_id,
            active: false,
            queueRejected: true,
          });
        }));
      } catch (err) {
        console.error("[contract-terminate] COSEC member block failed:", err);
      }
    })();
  }

  // On termination/expiry: release all active space allocations so units are available for re-allocation
  if (
    (body.status === "terminated" || body.status === "expired") &&
    oldContract.status === "active"
  ) {
    (async () => {
      try {
        const admin = createAdminClient();
        await admin
          .from("contract_space_allocations")
          .update({ status: "ended", updated_at: new Date().toISOString() })
          .eq("contract_id", id)
          .eq("status", "active");
      } catch (err) {
        console.error("[contract-terminate] space allocation release failed:", err);
      }
    })();
  }

  // On termination: revoke UniFi voucher instantly (Nungambakkam LGF only)
  if (body.status === "terminated" && oldContract.status !== "terminated" && oldContract.unifi_voucher_id) {
    // Revoke on the contract's own site console, not the default one.
    siteConfigForStoredVoucher({ consoleId: oldContract.unifi_voucher_console_id, locationId: oldContract.location_id })
      .then((cfg) => revokeUnifiVoucher(oldContract.unifi_voucher_id, cfg))
      .catch(err => console.error("[unifi] voucher revocation on termination failed:", err));
  }

  // On termination: revoke active vouchers and notify IT
  if (body.status === "terminated" && oldContract.status !== "terminated") {
    (async () => {
      try {
        // Fetch active voucher issuances with voucher codes
        const { data: issuances } = await supabase
          .from("voucher_issuances")
          .select("id, voucher_id, unifi_voucher_id, unifi_console_id, seat_number, seat_occupant_email, voucher:voucher_repository!voucher_issuances_voucher_id_fkey(id, voucher_code)")
          .eq("contract_id", id)
          .eq("is_active", true);

        if (issuances && issuances.length > 0) {
          const revokeNow = new Date().toISOString();

          // Revoke all issuances
          const issuanceIds = issuances.map((i) => i.id);
          await supabase
            .from("voucher_issuances")
            .update({ is_active: false, revoked_at: revokeNow, revoke_reason: "Contract terminated" })
            .in("id", issuanceIds);

          // Revoke repository-based vouchers
          const voucherIds = issuances.map((i) => i.voucher_id).filter(Boolean);
          if (voucherIds.length > 0) {
            await supabase
              .from("voucher_repository")
              .update({ status: "revoked" })
              .in("id", voucherIds);
          }

          // Revoke Unifi live-API per-seat vouchers (fire-and-forget)
          for (const issuance of issuances) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const { unifi_voucher_id: uid, unifi_console_id: issuedOn } = issuance as any as { unifi_voucher_id: string | null; unifi_console_id: string | null };
            if (uid) {
              // Each voucher goes back to the console that issued it.
              siteConfigForStoredVoucher({ consoleId: issuedOn, locationId: oldContract.location_id })
                .then((cfg) => revokeUnifiVoucher(uid, cfg))
                .catch((err: unknown) =>
                  console.error(`[unifi] per-seat revoke ${uid} on termination failed:`, err)
                );
            }
          }

          // Email IT and Tech Support
          const voucherRows = issuances.map((i) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const v = i.voucher as any;
            return `<tr>
              <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;text-align:center;">${i.seat_number}</td>
              <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;font-family:monospace;font-weight:bold;color:#e53e3e;">${v?.voucher_code || "—"}</td>
              <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;">${i.seat_occupant_email || "—"}</td>
            </tr>`;
          }).join("");

          const terminationReason = body.termination_reason || allowedFields.termination_reason || "Not specified";

          resend.emails.send({
            from: EMAIL_FROM,
            replyTo: EMAIL_REPLY_TO,
            to: ["it@theworkvilla.com", "techsupport@theworkvilla.com"],
            subject: `Voucher Revocation — ${oldContract.contract_number} Terminated`,
            html: `
              <div style="font-family:sans-serif;max-width:640px;margin:0 auto;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
                <div style="background:#dc2626;padding:20px 32px;">
                  <h1 style="color:white;margin:0;font-size:20px;">WiFi Voucher Revocation</h1>
                  <p style="color:rgba(255,255,255,0.8);margin:4px 0 0;font-size:12px;">Action Required — Revoke in WiFi System</p>
                </div>
                <div style="padding:28px 32px;">
                  <p style="color:#333;font-size:14px;">Contract <strong>${oldContract.contract_number}</strong> has been terminated. Please revoke the following WiFi voucher codes immediately.</p>
                  <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px;">
                    <tr><td style="padding:6px 0;color:#666;">Contract</td><td style="padding:6px 0;font-weight:600;">${oldContract.contract_number}</td></tr>
                    <tr><td style="padding:6px 0;color:#666;">Reason</td><td style="padding:6px 0;">${terminationReason}</td></tr>
                    <tr><td style="padding:6px 0;color:#666;">Terminated</td><td style="padding:6px 0;">${new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}</td></tr>
                  </table>
                  <h3 style="color:#dc2626;font-size:14px;margin:20px 0 8px;">Vouchers to Revoke (${issuances.length})</h3>
                  <table style="width:100%;border-collapse:collapse;font-size:13px;">
                    <tr style="background:#fef2f2;">
                      <th style="padding:8px 12px;text-align:center;border-bottom:2px solid #fecaca;color:#991b1b;font-size:11px;">Seat</th>
                      <th style="padding:8px 12px;text-align:left;border-bottom:2px solid #fecaca;color:#991b1b;font-size:11px;">Voucher Code</th>
                      <th style="padding:8px 12px;text-align:left;border-bottom:2px solid #fecaca;color:#991b1b;font-size:11px;">Occupant</th>
                    </tr>
                    ${voucherRows}
                  </table>
                  <p style="color:#991b1b;font-size:13px;margin-top:16px;font-weight:600;">Please revoke these codes in the WiFi management system at the earliest.</p>
                </div>
                <div style="background:#015E65;padding:12px 32px;text-align:center;">
                  <p style="color:#fff;margin:0;font-size:10px;">SREE DESIGN INFRASTRUCTURE PVT LTD | The WorkVilla</p>
                </div>
              </div>
            `,
          }).catch((err) => console.error("[contract termination] Failed to send voucher revocation email:", err));
        }
      } catch (err) {
        console.error("[contract termination] Voucher revocation failed:", err);
      }
    })();
  }

  return NextResponse.json({ data });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_MANAGE_ROLES, "Only admins, managers and sales reps can delete a draft contract");
  if (denied) return denied;

  // Only allow deletion of draft contracts
  const { data: contract } = await supabase.from("contracts").select("*").eq("id", id).single();
  if (!contract) return NextResponse.json({ error: "Contract not found" }, { status: 404 });
  if (contract.status !== "draft") {
    return NextResponse.json({ error: "Only draft contracts can be deleted" }, { status: 400 });
  }

  const { error } = await createAdminClient(user.id).from("contracts").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // If this was a renewal draft, restore the parent contract to "active"
  // so it isn't stuck in "renewal_in_progress".
  if (contract.is_renewal && contract.parent_contract_id) {
    try {
      const admin = createAdminClient();
      await admin
        .from("contracts")
        .update({ status: "active" })
        .eq("id", contract.parent_contract_id)
        .eq("status", "renewal_in_progress");
    } catch (err) {
      console.error("[contract-delete] failed to restore parent status:", err);
    }
  }

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (dbUser?.id) {
    logAudit(supabase, {
      entityType: "contract",
      entityId: id,
      action: "delete",
      performedBy: dbUser.id,
      changes: { record: { old: contract, new: null } },
    });
  }

  return NextResponse.json({ message: "Contract deleted" });
}
