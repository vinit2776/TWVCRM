import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { loadVoInvoices } from "@/lib/vo-invoices-server";
import { buildBillingSummary, groupReminderHistory, type ReminderSendRow } from "@/lib/vo-billing-summary";

const ALLOWED_ROLES = ["admin", "manager", "accounts", "sales_rep"];
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * GET /api/aggregators/[id]/billing-summary
 *
 * Tiles, ageing by due date (sent invoices only), outstanding against the
 * advisory credit limit, the aggregator's invoices with payments, and the
 * reminder history grouped one line per combined email.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data: agg } = await admin.from("aggregators").select("id, name, credit_limit, billing_method").eq("id", id).maybeSingle();
  if (!agg) return NextResponse.json({ error: "Aggregator not found" }, { status: 404 });

  const today = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  try {
    const all = await loadVoInvoices(admin, today);
    // What the aggregator itself is billed: the party key decides, not the case's aggregator column.
    const invoices = all.filter((r) => r.party.key === `agg:${id}`);

    const rows: ReminderSendRow[] = [];
    const ids = invoices.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await admin
        .from("billing_reminder_sends")
        .select("billing_statement_id, stage_label, channel, recipient, status, error, triggered_by, sent_at")
        .in("billing_statement_id", ids.slice(i, i + 200))
        .order("sent_at", { ascending: false })
        .limit(500);
      if (error) throw new Error(error.message);
      rows.push(...((data ?? []) as ReminderSendRow[]));
    }

    const summary = buildBillingSummary(invoices, { today, creditLimit: agg.credit_limit });
    return NextResponse.json({
      data: {
        aggregator: { id: agg.id, name: agg.name, billing_method: agg.billing_method },
        ...summary,
        invoices,
        reminders: groupReminderHistory(rows, new Map(invoices.map((r) => [r.id, r.statement_number]))),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not load the billing summary" }, { status: 500 });
  }
}
