/**
 * Which billing statements the Virtual Office reminder owns.
 *
 * Besides the three VO statement types, a case's ad-hoc invoice (extra charges
 * raised on a case) is mirrored as a "usage" statement with created_via
 * "adhoc_invoice" and the case id. They are folded into the party's combined
 * email. The old daily cron finds a customer only through a lead, which a case
 * invoice normally lacks, so it rarely chases them; any it can chase it must
 * leave alone once VO reminders are live, or the customer gets two emails.
 * Pure module.
 */
import type { VoReminderMode } from "@/lib/vo-reminder-plan";

export const VO_STATEMENT_TYPES = ["vo_case", "vo_renewal", "vo_aggregator_consolidated"];

/** PostgREST `.or()` filter matching every statement the VO reminder reads. */
export const VO_STATEMENT_OR =
  `statement_type.in.(${VO_STATEMENT_TYPES.join(",")}),and(created_via.eq.adhoc_invoice,case_id.not.is.null)`;

export interface AdhocProbe {
  statement_type?: string | null;
  created_via?: string | null;
  case_id?: string | null;
}

export function isFoldedAdhoc(s: AdhocProbe): boolean {
  return s.created_via === "adhoc_invoice" && !!s.case_id && !VO_STATEMENT_TYPES.includes(s.statement_type ?? "");
}

/** Follow-up switched off on the invoice: it stays out of every reminder. */
export function adhocFollowupOff(s: AdhocProbe, invoice: { followup_enabled?: boolean | null } | null | undefined): boolean {
  return isFoldedAdhoc(s) && invoice?.followup_enabled === false;
}

/**
 * True when the old single-invoice reminder must leave this statement alone:
 * a VO statement always, a case ad-hoc invoice only while VO mode is live (in
 * off and dry run the old cron keeps chasing it as before).
 */
export function ownedByVoReminder(s: AdhocProbe, mode: VoReminderMode): boolean {
  if (VO_STATEMENT_TYPES.includes(s.statement_type ?? "")) return true;
  return mode === "live" && isFoldedAdhoc(s);
}
