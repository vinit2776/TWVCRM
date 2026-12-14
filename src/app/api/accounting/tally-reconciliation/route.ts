import { NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { isInboxRole } from "@/lib/tally-handoff";
import {
  reconcile, snapshotWindowStart,
  type ReconPayment, type ReconStatement, type ReconVoucher,
} from "@/lib/tally-reconciliation";

/**
 * GET /api/accounting/tally-reconciliation
 *
 * Read-only: compares CRM statements/payments with the Tally voucher mirror
 * (tally_voucher_snapshots) and reports what does not line up. Writes nothing
 * to the CRM or to Tally.
 */

const PAGE = 1000;
const OFFLINE_AFTER_SECONDS = 90;

type LeadEmbed = { company: string | null; first_name: string | null; last_name: string | null } | null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase builder generics are not worth threading through a paging helper
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: profile } = await supabase.from("users").select("role").eq("auth_id", user.id).maybeSingle();
  if (!isInboxRole(profile?.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const admin = createAdminClient();
  try {
    // ── Bridge freshness ──
    const [{ data: bridge }, { data: lastSnap }] = await Promise.all([
      admin.from("tally_bridge_health")
        .select("version, tally_connected, tally_company_name, last_seen_at")
        .order("last_seen_at", { ascending: false }).limit(1).maybeSingle(),
      admin.from("tally_voucher_snapshots")
        .select("last_synced_at").order("last_synced_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const ageSeconds = bridge?.last_seen_at ? (Date.now() - new Date(bridge.last_seen_at).getTime()) / 1000 : null;
    const bridgeOnline = ageSeconds !== null && ageSeconds < OFFLINE_AFTER_SECONDS;

    const windowStart = snapshotWindowStart(new Date());

    // ── Tally side ──
    const vouchers = await fetchAll<ReconVoucher>((from, to) =>
      admin.from("tally_voucher_snapshots")
        .select("voucher_master_id, voucher_kind, invoice_number, party_name, voucher_date, voucher_amount, against_voucher, custom_fields")
        .gte("voucher_date", windowStart).order("voucher_master_id").range(from, to));

    // ── CRM side: statements invoiced in the window ──
    type StatementRow = {
      id: string; statement_number: string | null; total_amount: number | string; payment_status: string | null;
      gst_invoice_number: string | null; tally_invoice_number: string | null; gst_invoice_sent_at: string | null;
      contract: { lead: LeadEmbed } | null;
    };
    const rows = await fetchAll<StatementRow>((from, to) =>
      admin.from("billing_statements")
        .select(`id, statement_number, total_amount, payment_status, gst_invoice_number, tally_invoice_number, gst_invoice_sent_at,
                 contract:contracts!billing_statements_contract_id_fkey(lead:leads!contracts_lead_id_fkey(company, first_name, last_name))`)
        .in("status", ["finalized", "exported"])
        .is("voided_at", null)
        .gte("updated_at", `${windowStart}T00:00:00Z`)
        .order("id").range(from, to));

    // Invoice dates come from the live accounts upload, when there is one.
    const ids = rows.map((r) => r.id);
    const uploadDate = new Map<string, string>();
    const payments: ReconPayment[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const [{ data: ups }, { data: pays }] = await Promise.all([
        admin.from("gst_invoice_uploads").select("billing_statement_id, invoice_date").in("billing_statement_id", chunk).is("superseded_by", null),
        admin.from("billing_payments").select("billing_statement_id, amount, tds_amount, payment_date").in("billing_statement_id", chunk),
      ]);
      for (const u of ups ?? []) uploadDate.set(u.billing_statement_id, u.invoice_date);
      for (const p of pays ?? []) {
        payments.push({
          billing_statement_id: p.billing_statement_id, amount: Number(p.amount),
          tds_amount: p.tds_amount == null ? null : Number(p.tds_amount), payment_date: p.payment_date,
        });
      }
    }

    const statements: ReconStatement[] = rows.map((r) => {
      const lead = r.contract?.lead ?? null;
      const customer = lead?.company?.trim() || [lead?.first_name, lead?.last_name].filter(Boolean).join(" ") || null;
      return {
        id: r.id, statement_number: r.statement_number, customer,
        total_amount: Number(r.total_amount), payment_status: r.payment_status,
        invoice_number: r.tally_invoice_number ?? r.gst_invoice_number,
        invoice_date: uploadDate.get(r.id) ?? (r.gst_invoice_sent_at ? r.gst_invoice_sent_at.slice(0, 10) : null),
      };
    });

    // Every number any statement ever held (incl. void/old) so a Tally voucher
    // for an old invoice is not reported as unknown to the CRM.
    const numbered = await fetchAll<{ tally_invoice_number: string | null; gst_invoice_number: string | null }>((from, to) =>
      admin.from("billing_statements").select("tally_invoice_number, gst_invoice_number")
        .or("tally_invoice_number.not.is.null,gst_invoice_number.not.is.null").order("id").range(from, to));
    const knownNumbers = new Set<string>();
    for (const n of numbered) {
      if (n.tally_invoice_number) knownNumbers.add(n.tally_invoice_number);
      if (n.gst_invoice_number) knownNumbers.add(n.gst_invoice_number);
    }

    // The bridge passes Tally's XML-escaped party names through as-is.
    const unescape = (t: string | null) =>
      t?.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'") ?? null;
    for (const v of vouchers) v.party_name = unescape(v.party_name);

    const result = reconcile({ statements, payments, vouchers, knownNumbers, windowStart });

    return NextResponse.json({
      ...result,
      window_start: windowStart,
      voucher_counts: {
        sales: vouchers.filter((v) => v.voucher_kind === "sales").length,
        receipt: vouchers.filter((v) => v.voucher_kind === "receipt").length,
        credit_note: vouchers.filter((v) => v.voucher_kind === "credit_note").length,
      },
      freshness: {
        bridge_online: bridgeOnline,
        tally_connected: bridge?.tally_connected ?? false,
        bridge_version: bridge?.version ?? null,
        company: bridge?.tally_company_name ?? null,
        bridge_last_seen_at: bridge?.last_seen_at ?? null,
        last_voucher_sync_at: lastSnap?.last_synced_at ?? null,
      },
    });
  } catch (err) {
    console.error("[tally-reconciliation]", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not build the reconciliation" }, { status: 500 });
  }
}
