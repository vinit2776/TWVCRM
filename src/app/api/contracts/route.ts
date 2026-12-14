import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { CONTRACT_MANAGE_ROLES } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";
import { canAuthorSpecialClause } from "@/lib/special-clause/gate";
import { submitSpecialClause } from "@/lib/special-clause/service";
import { createContractSchema } from "@/lib/validations";
import { autoUpdateLeadStatus } from "@/lib/auto-status";
import { logAudit } from "@/lib/audit";
import { getProrataPaidDate } from "@/lib/proposals";
import { firstBillingAnchor } from "@/lib/billing-months";
import { commitmentEndDate, resolveContractCommitment } from "@/lib/contract-commitment";
import { seedContractAddons } from "@/lib/recurring-addons";
import { syncCyclePhases, CYCLE_FIXED_LINES_ERROR } from "@/lib/escalation-cycle-server";
import { hasFixedLines } from "@/lib/line-item-escalation";
import type { ProposalAddon } from "@/types";

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const page = parseInt(searchParams.get("page") || "1");
  const limit = parseInt(searchParams.get("limit") || "25");
  const status = searchParams.get("status");
  const leadId = searchParams.get("lead_id");
  const search = searchParams.get("search");
  const expiringSoon = searchParams.get("expiring_soon"); // "30" or "60"
  const parentContractId = searchParams.get("parent_contract_id");
  const isRenewal = searchParams.get("is_renewal");
  const terminatedAfter = searchParams.get("terminated_after"); // ISO date — include terminated contracts after this date
  const locationId = searchParams.get("location_id");

  const offset = (page - 1) * limit;

  // ── Search path: use RPC for cross-table full-text search ────────────────────
  // Supabase's .or() cannot filter on embedded relation columns (leads, locations).
  // The search_contracts RPC does a proper JOIN with ILIKE across contract_number,
  // title, lead first/last name, company, email, and location name/code.
  // Non-search queries (lead_id, parent_contract_id, is_renewal) still use the
  // direct query path because the RPC doesn't support those filters.
  const useRpc = !!(search || expiringSoon || status) && !leadId && !parentContractId && !isRenewal;

  if (useRpc) {
    const expiringDays = expiringSoon ? (parseInt(expiringSoon) || 60) : null;
    const { data: rpcRows, error: rpcErr } = await supabase.rpc("search_contracts", {
      p_search:        search      || null,
      p_status:        status      || null,
      p_expiring_days: expiringDays,
      p_limit:         limit,
      p_offset:        offset,
      p_location_id:   locationId  || null,
    });
    if (rpcErr) return NextResponse.json({ error: rpcErr.message }, { status: 500 });

    const rows = (rpcRows ?? []) as { data: Record<string, unknown>; total_count: number }[];
    // search_contracts has no terminated_after argument, so apply the cutoff
    // here — otherwise it only worked on the direct-query path below. It runs
    // after the RPC's limit, so it can only trim rows, never recover ones the
    // limit cut. Falls back to end_date for terminated rows with no terminated_at.
    const kept = terminatedAfter
      ? rows.filter(r => {
          if (r.data.status !== "terminated") return true;
          const endedOn = (r.data.terminated_at ?? r.data.end_date) as string | null | undefined;
          return !!endedOn && endedOn >= terminatedAfter;
        })
      : rows;
    const total = Math.max(0, Number(rows[0]?.total_count ?? 0) - (rows.length - kept.length));
    return NextResponse.json({
      data: kept.map(r => r.data),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }

  // ── Direct query path (lead_id, parent_contract_id, is_renewal filters) ──────
  let query = supabase
    .from("contracts")
    .select(`
      *,
      lead:leads!contracts_lead_id_fkey(id, first_name, last_name, company, email),
      location:locations!contracts_location_id_fkey(id, name, code),
      facility_quotas:contract_facilities(count)
    `, { count: "exact" });

  if (status) {
    const statuses = status.split(",").map((s) => s.trim()).filter(Boolean);
    query = query.in("status", statuses);
    if (statuses.includes("renewal_in_progress")) {
      // A renewal_in_progress contract is only "usable" while still within
      // its own end_date — mirrors the search_contracts RPC guard.
      const todayStr = new Date().toISOString().split("T")[0];
      query = query.or(`status.neq.renewal_in_progress,end_date.gte.${todayStr}`);
    }
  }
  if (terminatedAfter) query = query.gte("terminated_at", terminatedAfter);
  if (leadId) query = query.eq("lead_id", leadId);
  if (parentContractId) query = query.eq("parent_contract_id", parentContractId);
  if (isRenewal === "true") query = query.eq("is_renewal", true);
  if (locationId) query = query.eq("location_id", locationId);

  // "Expiring soon" filter: active contracts ending within N days
  if (expiringSoon) {
    const days = parseInt(expiringSoon) || 60;
    const todayStr = new Date().toISOString().split("T")[0];
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + days);
    const futureStr = futureDate.toISOString().split("T")[0];
    query = query.eq("status", "active").gte("end_date", todayStr).lte("end_date", futureStr);
  }

  const orderCol = expiringSoon ? "end_date" : "created_at";
  query = query.order(orderCol, { ascending: !!expiringSoon }).range(offset, offset + limit - 1);

  const { data, error, count } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    data,
    pagination: { page, limit, total: count || 0, totalPages: Math.ceil((count || 0) / limit) },
  });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_MANAGE_ROLES, "Only admins, managers and sales reps can create a contract");
  if (denied) return denied;

  const body = await request.json();
  const result = createContractSchema.safeParse(body);
  if (!result.success) {
    const fieldErrors = result.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ");
    return NextResponse.json({ error: `Validation failed: ${fieldErrors}`, details: result.error.issues }, { status: 400 });
  }

  const d = result.data;

  // Proposal is mandatory — all financials come from it.
  const { data: proposal, error: proposalError } = await supabase
    .from("proposals")
    .select("*")
    .eq("id", d.proposal_id)
    .single();

  if (proposalError || !proposal) {
    return NextResponse.json({ error: "Proposal not found" }, { status: 404 });
  }
  if (proposal.status !== "accepted") {
    return NextResponse.json(
      { error: "Proposal must be accepted (and deposit + pro-rata collected) before creating a contract" },
      { status: 400 }
    );
  }

  const title = proposal.title;
  const items = proposal.items;
  const subtotal = proposal.subtotal;
  const taxPercentage = proposal.tax_percentage;
  const taxAmount = proposal.tax_amount;
  const discountPercentage = proposal.discount_percentage;
  const discountAmount = proposal.discount_amount;
  const totalAmount = proposal.total_amount;
  const proposalLocationId: string | null = proposal.location_id;

  const { data: dbUser } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();

  if (d.special_clause && !canAuthorSpecialClause(dbUser?.role)) {
    return NextResponse.json({ error: "You can't add a special clause." }, { status: 403 });
  }

  // Term / lock-in / notice period must be what the proposal offered — the
  // form locks them, this enforces it. Only an admin can differ, with a reason.
  const commitment = resolveContractCommitment({
    proposal,
    submitted: {
      tenure_months: d.tenure_months,
      lock_in_months: d.lock_in_months ?? undefined,
      notice_period_months: d.notice_period_months,
    },
    overrideReason: d.commitment_override_reason,
    isAdmin: dbUser?.role === "admin",
  });
  if (!commitment.ok) {
    return NextResponse.json({ error: commitment.error }, { status: commitment.status });
  }

  // start_date is a placeholder until the proposal's pro-rata invoice is
  // actually paid. If it's already paid at creation time, the invoice's
  // occupation_start_date is authoritative — use it instead of whatever the
  // form submitted, and lock it immediately. Otherwise the form value stands
  // as a placeholder (start_date_confirmed = false) until activation.
  //
  // "Paid" is checked via getProrataPaidDate rather than a plain
  // payment_status === "paid" comparison: the GST-invoice-paid-via-its-own-
  // billing_statement path never mirrors back to proposals.payment_status,
  // so relying on that field alone would leave a contract marked
  // unconfirmed (and PDF-watermarked) even though the customer already paid.
  const proRataPaidDate = await getProrataPaidDate(supabase, d.proposal_id);
  const proRataAlreadyPaid = !!proRataPaidDate;
  const resolvedStartDateStr = proRataAlreadyPaid && proposal.occupation_start_date
    ? (proposal.occupation_start_date as string)
    : d.start_date;

  // End date: use the explicit end_date when the form supplies one (the
  // start/end-date picker). Otherwise derive it from start_date + tenure_months
  // minus 1 day — a contract starting Nov 1 for 11 months ends Sep 30.
  //
  // When the terms follow the proposal, the end date is always start + agreed
  // term — computed here from the resolved start rather than trusting the
  // form, since the resolved start can differ from what the form submitted.
  const startDate = new Date(resolvedStartDateStr);
  let endDateStr: string;
  if (!commitment.overridden) {
    endDateStr = commitmentEndDate(resolvedStartDateStr, commitment.values.tenure_months);
  } else if (d.end_date) {
    endDateStr = d.end_date;
  } else {
    const endDate = new Date(startDate);
    endDate.setMonth(endDate.getMonth() + d.tenure_months);
    endDate.setDate(endDate.getDate() - 1);
    endDateStr = endDate.toISOString().split("T")[0];
  }

  // Opening billing anchor — the first month this contract is billed for.
  // Previously this was start_date + one whole billing cycle, which for an
  // advance-billed contract pointed at the SECOND cycle and skipped billing the
  // first one outright (a quarterly contract starting 19 May anchored to 19 Aug,
  // so June and July were never billed).
  const nextBillingDateYmd = firstBillingAnchor(resolvedStartDateStr);

  // In-term fee steps: what the proposal offered unless the form changed it.
  // A cycle steps one combined fee, so it can't sit beside a fixed line.
  const escalationCycle = d.escalation_cycle_months !== undefined
    ? d.escalation_cycle_months
    : (proposal.escalation_cycle_months ?? null);
  if (escalationCycle && hasFixedLines(items as Array<{ escalates?: boolean }>)) {
    return NextResponse.json({ error: CYCLE_FIXED_LINES_ERROR }, { status: 400 });
  }

  const { data, error } = await createAdminClient(user.id)
    .from("contracts")
    .insert({
      lead_id: d.lead_id,
      proposal_id: d.proposal_id,
      title,
      status: "draft",
      items,
      subtotal,
      tax_percentage: taxPercentage,
      tax_amount: taxAmount,
      discount_percentage: discountPercentage,
      discount_amount: discountAmount,
      total_amount: totalAmount,
      billing_cycle: d.billing_cycle,
      tenure_months: commitment.values.tenure_months,
      start_date: resolvedStartDateStr,
      end_date: endDateStr,
      // Tiered rate-phase clock anchor — defaults to start_date, same as the
      // one-time backfill for pre-existing contracts (see 00315 migration).
      phase_start_date: resolvedStartDateStr,
      // Placeholder until the proposal's pro-rata invoice is paid — see
      // supabase/migrations/00503_contract_start_date_confirmation.sql.
      start_date_confirmed: proRataAlreadyPaid,
      start_date_locked_at: proRataAlreadyPaid ? new Date().toISOString() : null,
      next_billing_date: nextBillingDateYmd,
      seats: d.seats,
      terms_and_conditions: d.terms_and_conditions,
      notes: d.notes,
      po_number: d.po_number?.trim() || null,
      location_id: d.location_id || proposalLocationId || null,
      // Membership agreement fields
      workspace_description: d.workspace_description,
      parking_space: d.parking_space,
      complimentary_services: d.complimentary_services,
      security_deposit_months: d.security_deposit_months,
      escalation_percentage: d.escalation_percentage,
      escalation_cycle_months: escalationCycle,
      notice_period_months: commitment.values.notice_period_months,
      lock_in_months: commitment.values.lock_in_months,
      ...(commitment.overridden && {
        commitment_override_reason: d.commitment_override_reason?.trim(),
        commitment_overridden_by: dbUser?.id,
        commitment_overridden_at: new Date().toISOString(),
      }),
      member_signatory_name: d.member_signatory_name,
      member_signatory_designation: d.member_signatory_designation,
      member_signatory_pan: d.member_signatory_pan ?? null,
      member_signatory_id_type: d.member_signatory_id_type ?? 'pan',
      agreement_date: d.agreement_date,
      created_by: dbUser?.id,
    })
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Write the stepped fees (contract_rate_phases) that billing and the agreement read.
  if (data && escalationCycle) {
    const admin = createAdminClient();
    const cycleSync = await syncCyclePhases(admin, data.id as string);
    if (!cycleSync.ok) {
      // A draft without its stepped fees would bill the flat rate: take it back
      // out rather than leave it to be sent.
      await admin.from("contracts").delete().eq("id", data.id as string);
      return NextResponse.json(
        { error: `The contract was not created because its escalation schedule could not be written: ${cycleSync.error}` },
        { status: 500 }
      );
    }
  }

  if (data && dbUser?.id) {
    logAudit(supabase, {
      entityType: "contract",
      entityId: data.id,
      action: "create",
      performedBy: dbUser.id,
      changes: { record: { old: null, new: data } },
    });

    if (commitment.overridden) {
      logAudit(supabase, {
        entityType: "contract",
        entityId: data.id,
        action: "commitment_terms_overridden",
        performedBy: dbUser.id,
        changes: {
          tenure_months: { old: proposal.tenure_months, new: commitment.values.tenure_months },
          lock_in_months: { old: proposal.lock_in_months, new: commitment.values.lock_in_months },
          notice_period_months: { old: proposal.notice_period_months, new: commitment.values.notice_period_months },
          reason: { old: null, new: d.commitment_override_reason?.trim() },
        },
      });
    }
  }

  // ── Copy proposal_service_quotas → contract_service_quotas ────────────────
  if (data) {
    try {
      const { data: psqRows } = await supabase
        .from("proposal_service_quotas")
        .select("service_id, monthly_quota, overage_rate")
        .eq("proposal_id", d.proposal_id);

      if (psqRows && psqRows.length > 0) {
        const csqRows = psqRows.map(q => ({
          contract_id: data.id,
          service_id: q.service_id,
          monthly_quota: q.monthly_quota,
          overage_rate: q.overage_rate,
          created_by: dbUser?.id ?? null,
        }));
        await supabase.from("contract_service_quotas").insert(csqRows);
      }
    } catch (err) {
      console.error("[contracts] Failed to copy proposal_service_quotas:", err);
    }
  }

  // ── Legacy: seed contract_facilities from proposal complimentary_items ─────
  // Kept for backward compatibility with proposals created before service quotas
  // were wired up. New proposals write to proposal_service_quotas instead.
  if (data) {
    try {
      const { data: proposalData } = await supabase
        .from("proposals")
        .select("complimentary_items")
        .eq("id", d.proposal_id)
        .single();

      type ComplimentaryItem = {
        name: string;
        unit: string;
        quantity: number;
        price_per_unit: number;
        service_id?: string;
      };

      const legacyItems = proposalData?.complimentary_items as ComplimentaryItem[] | null;

      if (legacyItems && legacyItems.length > 0) {
        const facilitiesToInsert = legacyItems
          .filter((item) => item.name?.trim() && item.unit?.trim())
          .map((item) => ({
            contract_id: data.id,
            name: item.name.trim(),
            unit: item.unit.trim(),
            free_quota: Number(item.quantity) || 0,
            cost_per_unit: Number(item.price_per_unit) || 0,
            created_by: dbUser?.id ?? null,
          }));

        if (facilitiesToInsert.length > 0) {
          await supabase.from("contract_facilities").insert(facilitiesToInsert);
        }
      }
    } catch (err) {
      console.error("[contracts] Failed to seed contract_facilities from proposal:", err);
    }
  }

  // ── Recurring add-ons from the proposal → contract_addons ─────────────────
  // Each runs the full term (start to end date); billing prorates and bills them
  // from there. They are not in items/subtotal, so they never escalate and never
  // count toward the security deposit. A failure must not lose the contract, but
  // it is reported so the add-ons are not silently left unbilled.
  let recurringAddonsError: string | null = null;
  if (data) {
    const seeds = seedContractAddons(
      proposal.recurring_addons as ProposalAddon[] | null,
      data.id,
      resolvedStartDateStr,
      endDateStr,
      dbUser?.id ?? null
    );
    if (seeds.length > 0) {
      const { error: seedError } = await createAdminClient().from("contract_addons").insert(seeds);
      if (seedError) {
        console.error("[contracts] Failed to seed contract_addons from proposal:", seedError.message);
        recurringAddonsError = seedError.message;
      } else if (dbUser?.id) {
        logAudit(supabase, {
          entityType: "contract",
          entityId: data.id,
          action: "update",
          performedBy: dbUser.id,
          changes: { addons_added_from_proposal: { old: null, new: seeds.map((a) => `${a.description} (${a.amount})`).join(", ") } },
        });
      }
    }
  }

  // ── Optional special clause ───────────────────────────────────────────────
  // Submitted after the contract exists so the revision has a real contract_id.
  // A failure here must not lose the contract; the author can resubmit from its page.
  let specialClauseError: string | null = null;
  let specialClauseStatus: string | null = null;
  if (data && d.special_clause && dbUser?.id) {
    const res = await submitSpecialClause(createAdminClient(), {
      subject: { kind: "contract", id: data.id },
      actor: { id: dbUser.id, role: dbUser.role, name: dbUser.full_name || "A teammate" },
      intent: d.special_clause.intent,
      reason: d.special_clause.reason,
      clauseText: d.special_clause.clause_text,
      reviewToken: d.special_clause.review_token,
      report: d.special_clause.report,
    });
    if (res.ok) specialClauseStatus = res.status;
    else specialClauseError = res.error;
  }

  return NextResponse.json(
    {
      data,
      special_clause_status: specialClauseStatus,
      special_clause_error: specialClauseError,
      recurring_addons_error: recurringAddonsError,
    },
    { status: 201 },
  );
}
