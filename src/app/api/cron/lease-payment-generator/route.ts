import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { withCronHealth } from "@/lib/cron-ping";

// Runs 1st of month at 08:00 IST (02:30 UTC)
// Idempotent — a lease that already has a row for the month (any status) is skipped.
// That includes a CANCELLED row: since 00831 the unique index ignores cancelled
// rows, so the insert alone would re-create a month an admin dismissed. Bringing a
// cancelled month back is a person's decision (Add Payment Entry on the lease page).
//
// Blanket auto-approval rules (checked at generation time):
//   1. approval_mode must be "blanket"
//   2. blanket_on_hold must be false  (OR blanket_hold_until has passed today)
//   3. blanket_expires_on must be null (whole tenure) OR >= paymentMonth
//
// If all 3 pass → status = "approved", auto_approved = true
// Otherwise     → status = "pending"

function isBlanketActive(
  lease: {
    approval_mode: string;
    blanket_on_hold: boolean;
    blanket_hold_until: string | null;
    blanket_expires_on: string | null;
    lease_end_date: string;
  },
  paymentMonth: string,
  todayDate: string
): boolean {
  if (lease.approval_mode !== "blanket") return false;

  // Hold check: skip auto-approval if hold is active
  if (lease.blanket_on_hold) {
    if (!lease.blanket_hold_until) return false;       // indefinite hold
    if (lease.blanket_hold_until >= todayDate) return false; // hold period still active
    // hold_until < today → hold has expired, treat as not on hold
  }

  // Expiry check: blanket_expires_on = null means whole lease tenure
  if (lease.blanket_expires_on && lease.blanket_expires_on < paymentMonth) return false;

  return true;
}

async function handler(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();

  const today = new Date();
  const todayDate = today.toISOString().slice(0, 10);
  const year  = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const paymentMonth = `${year}-${month}`;
  const dueDate = `${year}-${month}-05`;

  const { data: leases, error: leaseErr } = await admin
    .from("property_leases")
    .select("id, base_rent_amount, tds_rate, approval_mode, blanket_on_hold, blanket_hold_until, blanket_expires_on, lease_end_date")
    .eq("status", "active");

  if (leaseErr) return NextResponse.json({ error: leaseErr.message }, { status: 500 });
  if (!leases?.length) return NextResponse.json({ generated: 0 });

  // Leases that already have any row for this month, cancelled ones included.
  const { data: existingRows, error: existingErr } = await admin
    .from("lease_payments")
    .select("lease_id")
    .eq("payment_month", paymentMonth)
    .in("lease_id", leases.map((l) => l.id));
  if (existingErr) return NextResponse.json({ error: existingErr.message }, { status: 500 });
  const alreadyHasMonth = new Set((existingRows ?? []).map((r) => r.lease_id as string));

  let generated = 0;
  let skipped = 0;
  let failed = 0;
  let holdLifts = 0;

  // Auto-lift expired holds before generating payments
  for (const lease of leases) {
    if (
      lease.blanket_on_hold &&
      lease.blanket_hold_until &&
      lease.blanket_hold_until < todayDate
    ) {
      await admin
        .from("property_leases")
        .update({ blanket_on_hold: false, blanket_hold_until: null })
        .eq("id", lease.id);
      lease.blanket_on_hold = false;
      lease.blanket_hold_until = null;
      holdLifts++;
    }
  }

  for (const lease of leases) {
    if (alreadyHasMonth.has(lease.id)) {
      skipped++;
      continue;
    }
    const tdsRate   = lease.tds_rate ?? 10;
    const grossRent = lease.base_rent_amount;
    const tdsAmount = Math.round(grossRent * tdsRate / 100);

    const autoApprove  = isBlanketActive(lease, paymentMonth, todayDate);
    const status       = autoApprove ? "approved" : "pending";
    const approvedAt   = autoApprove ? today.toISOString() : null;

    const { error: insertErr } = await admin
      .from("lease_payments")
      .insert({
        lease_id:           lease.id,
        payment_month:      paymentMonth,
        due_date:           dueDate,
        gross_rent_amount:  grossRent,
        tds_amount:         tdsAmount,
        net_amount_paid:    grossRent - tdsAmount,
        status,
        admin_approved_at:  approvedAt,
        auto_approved:      autoApprove,
      });

    if (insertErr) {
      if (insertErr.code === "23505") skipped++;
      else {
        failed++;
        console.error(`lease-payment-generator: lease ${lease.id}:`, insertErr.message);
      }
    } else {
      generated++;
    }
  }

  // A swallowed insert failure used to return 200 and leave the cron looking healthy.
  if (failed > 0) {
    return NextResponse.json({ error: "Some payments failed to generate", generated, skipped, failed, paymentMonth }, { status: 500 });
  }
  return NextResponse.json({ generated, skipped, holdLifts, paymentMonth });
}

export const GET = withCronHealth("cron/lease-payment-generator", handler);
