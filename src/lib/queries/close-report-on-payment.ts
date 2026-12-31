import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { queryEntityDef, type EntityRow } from "./registry";
import { REPORT_TOLERANCE } from "./payment-report-balance";
import { fanOutQueryEvent, threadParticipantIds, entityLabel, loadEntity } from "./server";

interface RecordedPayment {
  id: string;
}

/**
 * Accounts just recorded a payment on an invoice: close the oldest open report
 * the credit recorded on that invoice now covers, if any. A partial payment
 * leaves the report open. Both the coverage test and the close are one database
 * function (close_covered_payment_report, 00646) so the report, its history
 * line and its thread move together and the rule lives in one place.
 *
 * Never throws. The payment is already in the ledger and must not be rolled
 * back or reported as failed because a report could not be closed; an
 * unclosed report just stays in To verify for accounts to settle by hand.
 */
export async function closeReportForRecordedPayment(
  admin: SupabaseClient,
  payment: RecordedPayment,
  actor: { id: string; role: string; full_name: string },
): Promise<{ reportId: string } | null> {
  try {
    const { data: closed, error: closeErr } = await admin.rpc("close_covered_payment_report", {
      p_payment_id: payment.id,
      p_actor: actor.id,
    });
    if (closeErr) {
      console.error("[payment] could not close the covered payment report:", closeErr.message);
      return null;
    }
    const row = (closed as Array<{
      report_id: string;
      query_id: string;
      reported_by: string;
      entity_type: string;
      entity_id: string;
    }> | null)?.[0];
    if (!row) return null;

    const def = queryEntityDef(row.entity_type);
    if (def) {
      const loaded = await loadEntity(admin, row.entity_type, row.entity_id);
      await fanOutQueryEvent(admin, {
        queryId: row.query_id,
        def,
        targeting: { audience: "users", audience_roles: [], audience_user_ids: [row.reported_by] },
        entitySummary: loaded?.summary ?? null,
        entityId: row.entity_id,
        author: actor,
        participantIds: await threadParticipantIds(admin, row.query_id),
        headline: "Reported payment verified",
        message: "Payment recorded on the invoice; report closed.",
        notificationType: "payment_report_verified",
      });
      void logAudit(admin, {
        entityType: def.auditEntityType,
        entityId: (loaded?.row ? def.auditEntityId(loaded.row as EntityRow) : null) ?? row.entity_id,
        action: "payment_report_verified",
        performedBy: actor.id,
        changes: {
          payment_report_id: { old: null, new: row.report_id },
          status: { old: "reported", new: "verified" },
          billing_payment_id: { old: null, new: payment.id },
          context: { old: null, new: entityLabel(def, loaded?.summary ?? null) },
        },
      });
    }
    return { reportId: row.report_id };
  } catch (err) {
    console.error("[payment] closing the matching payment report failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

type DepositEntity = "proposal_deposit" | "deposit_topup";

/** The oldest open report that the money just recorded covers, or null. */
export function pickDepositReportToClose<T extends { amount: number | string; created_at: string }>(
  open: T[], recorded: number,
): T | null {
  return [...open]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .find((r) => Number(r.amount) <= recorded + REPORT_TOLERANCE) ?? null;
}

/**
 * Accounts just recorded a deposit: close the report that told them about it.
 * Deposits have no billing_payments row, so the database rule used for invoices
 * can't see them. Matched on the deposit and the amount, never the date (the
 * customer's "paid on" and the bank's date often differ). Money that doesn't
 * cover the reported amount leaves the report open. One recording closes one.
 *
 * Never throws, for the same reason as above.
 */
export async function closeDepositReportForRecordedPayment(
  admin: SupabaseClient,
  args: { entityType: DepositEntity; entityId: string; amount: number; actorId: string },
): Promise<{ reportId: string } | null> {
  try {
    const { data, error } = await admin
      .from("query_payment_reports")
      .select("id, query_id, amount, created_at, created_by, query:queries!query_payment_reports_query_id_fkey!inner(entity_type, entity_id)")
      .eq("status", "reported")
      .eq("target_kind", "deposit")
      .eq("query.entity_type", args.entityType)
      .eq("query.entity_id", args.entityId);
    if (error) {
      console.error("[deposit] could not look up the payment report:", error.message);
      return null;
    }
    const report = pickDepositReportToClose(data ?? [], args.amount);
    if (!report) return null;

    const now = new Date().toISOString();
    const { data: updated, error: updErr } = await admin
      .from("query_payment_reports")
      .update({ status: "verified", reviewed_by: args.actorId, reviewed_at: now })
      .eq("id", report.id)
      .eq("status", "reported")
      .select("id");
    if (updErr || !updated?.length) return null;

    const message = "Deposit recorded by accounts; report closed.";
    await admin.from("query_messages").insert({
      query_id: report.query_id, event_type: "payment_verified", body: message, created_by: args.actorId,
    });
    await admin.from("queries")
      .update({ status: "resolved", resolved_by: args.actorId, resolved_at: now, escalated_at: null })
      .eq("id", report.query_id);

    const def = queryEntityDef(args.entityType);
    const { data: actor } = await admin.from("users").select("id, role, full_name").eq("id", args.actorId).maybeSingle();
    if (def && actor) {
      const loaded = await loadEntity(admin, args.entityType, args.entityId);
      await fanOutQueryEvent(admin, {
        queryId: report.query_id,
        def,
        targeting: { audience: "users", audience_roles: [], audience_user_ids: [report.created_by] },
        entitySummary: loaded?.summary ?? null,
        entityId: args.entityId,
        author: actor,
        participantIds: await threadParticipantIds(admin, report.query_id),
        headline: "Reported payment verified",
        message,
        notificationType: "payment_report_verified",
      });
      void logAudit(admin, {
        entityType: def.auditEntityType,
        entityId: (loaded?.row ? def.auditEntityId(loaded.row as EntityRow) : null) ?? args.entityId,
        action: "payment_report_verified",
        performedBy: args.actorId,
        changes: {
          payment_report_id: { old: null, new: report.id },
          status: { old: "reported", new: "verified" },
          context: { old: null, new: entityLabel(def, loaded?.summary ?? null) },
        },
      });
    }
    return { reportId: report.id };
  } catch (err) {
    console.error("[deposit] closing the matching payment report failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
