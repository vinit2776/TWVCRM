/**
 * GET /api/leads/[id]/billing-summary?period=lifetime|fy_current
 *
 * Money received from this lead, for the lead profile snippet:
 *   - billing_payments on statements of the lead's contracts and proposals
 *     (cash received only; TDS the customer deducted is not counted)
 *   - verified booking_payments on the lead's bookings
 *   - verified contract_payments (the older contract-level record, still
 *     written when a payment is recorded before the month has a statement)
 *
 * Security deposits are not counted. Counting rules: lib/lead-billing-summary.
 *
 * `period` defaults to lifetime. `fy_current` = Indian financial
 * year (April 1 → March 31), computed against today.
 *
 * Auth: any authenticated user (mirrors the lead detail page).
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  financialYearStartDate,
  summariseLeadReceipts,
  type BookingReceipt,
  type ContractReceipt,
  type StatementReceipt,
} from "@/lib/lead-billing-summary";

export const maxDuration = 30;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: leadId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const period = searchParams.get("period") || "lifetime";

  const now = new Date();
  const fromDate = period === "fy_current" ? financialYearStartDate(now) : null;

  // A failed read must not show as "No payments recorded".
  const failed = (message: string) => {
    console.error(`[leads/${leadId}/billing-summary]`, message);
    return NextResponse.json({ error: "Could not load payments" }, { status: 500 });
  };

  const [bookings, contracts, proposals] = await Promise.all([
    supabase.from("bookings").select("id").eq("lead_id", leadId),
    supabase.from("contracts").select("id").eq("lead_id", leadId),
    supabase.from("proposals").select("id").eq("lead_id", leadId),
  ]);
  const ownerError = bookings.error || contracts.error || proposals.error;
  if (ownerError) return failed(ownerError.message);

  const bookingIds = (bookings.data || []).map((b) => b.id);
  const contractIds = (contracts.data || []).map((c) => c.id);
  const proposalIds = (proposals.data || []).map((p) => p.id);

  // ── 1. Booking payments ──────────────────────────────────────────
  let bookingPayments: BookingReceipt[] = [];
  if (bookingIds.length > 0) {
    let query = supabase
      .from("booking_payments")
      .select("id, amount, created_at")
      .in("booking_id", bookingIds)
      .eq("status", "verified");
    if (fromDate) query = query.gte("created_at", `${fromDate}T00:00:00+05:30`);
    const { data, error } = await query;
    if (error) return failed(error.message);
    bookingPayments = data || [];
  }

  // ── 2. Statement payments ────────────────────────────────────────
  // A statement can match on both its contract and its proposal; one OR
  // query returns it once.
  let statementPayments: StatementReceipt[] = [];
  const owners = [
    contractIds.length > 0 ? `contract_id.in.(${contractIds.join(",")})` : null,
    proposalIds.length > 0 ? `proposal_id.in.(${proposalIds.join(",")})` : null,
  ].filter(Boolean);
  if (owners.length > 0) {
    const statements = await supabase
      .from("billing_statements")
      .select("id, contract_id")
      .or(owners.join(","));
    if (statements.error) return failed(statements.error.message);

    const onContract = new Map((statements.data || []).map((s) => [s.id, !!s.contract_id]));
    if (onContract.size > 0) {
      let query = supabase
        .from("billing_payments")
        .select("billing_statement_id, amount, payment_date, payment_reference")
        .in("billing_statement_id", [...onContract.keys()]);
      if (fromDate) query = query.gte("payment_date", fromDate);
      const { data, error } = await query;
      if (error) return failed(error.message);
      statementPayments = (data || []).map((p) => ({
        ...p,
        source: onContract.get(p.billing_statement_id) ? "contract" as const : "proposal" as const,
      }));
    }
  }

  // ── 3. Contract-level payments ───────────────────────────────────
  let contractPayments: ContractReceipt[] = [];
  if (contractIds.length > 0) {
    let query = supabase
      .from("contract_payments")
      .select("amount, payment_date")
      .in("contract_id", contractIds)
      .eq("status", "verified");
    if (fromDate) query = query.gte("payment_date", fromDate);
    const { data, error } = await query;
    if (error) return failed(error.message);
    contractPayments = data || [];
  }

  return NextResponse.json({
    data: {
      period,
      ...summariseLeadReceipts({ bookingPayments, statementPayments, contractPayments, fromDate, now }),
    },
  });
}
