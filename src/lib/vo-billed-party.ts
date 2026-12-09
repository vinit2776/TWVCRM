/**
 * The party a Virtual Office invoice is billed to, and the key that groups one
 * party's invoices (for reminders and the statement of account).
 *
 * Routing is not reimplemented: a case statement follows renewalRecipients()
 * (postpaid aggregator, else bill_to, else direct client) so an invoice, a
 * renewal and a reminder can never disagree. A consolidated legacy statement
 * belongs to its aggregator. Pure module.
 *
 * Party key:
 *   agg:<aggregator id>                      the aggregator is billed
 *   client:<email>|<GSTIN or company name>   a client is billed (email alone never merges two parties)
 *   case:<case id>                           a client with no email
 */
import { renewalRecipients, type RenewalRoutableCase } from "@/lib/renewal-recipients";

export interface BilledPartyStatement {
  statement_type?: string | null;
  aggregator_id?: string | null;
  case_id?: string | null;
  /** GSTIN the invoice was raised on; a mismatch with today's party holds it. */
  buyer_gstin?: string | null;
}

export interface BilledPartyCase extends RenewalRoutableCase {
  id: string;
  client_gst_number?: string | null;
  aggregator?: (NonNullable<RenewalRoutableCase["aggregator"]> & { id?: string; gst_number?: string | null }) | null;
}

export interface BilledParty {
  key: string | null;
  kind: "aggregator" | "client";
  name: string;
  email: string | null;
  phone: string | null;
  gstin: string | null;
  /** Set when the invoice must not be chased until a person looks at it. */
  heldReason: string | null;
}

const normGstin = (g: string | null | undefined) => (g ?? "").trim().toUpperCase() || null;

function held(reason: string, kind: BilledParty["kind"] = "client"): BilledParty {
  return { key: null, kind, name: "(unknown)", email: null, phone: null, gstin: null, heldReason: reason };
}

export function clientPartyKey(opts: {
  email: string | null | undefined;
  gstin: string | null | undefined;
  name: string;
  caseId: string;
}): string {
  const email = (opts.email ?? "").trim().toLowerCase();
  if (!email) return `case:${opts.caseId}`;
  const second = normGstin(opts.gstin) ?? opts.name.trim().toLowerCase();
  return `client:${email}|${second}`;
}

export function billedPartyForStatement(
  statement: BilledPartyStatement,
  c: BilledPartyCase | null,
  /** The aggregator of a consolidated statement, which has no case. */
  statementAggregator?: { id: string; name?: string | null; primary_email?: string | null; primary_phone?: string | null; gst_number?: string | null } | null
): BilledParty {
  // Legacy consolidated statement: one per aggregator, no case.
  if (statement.statement_type === "vo_aggregator_consolidated" || (!c && statement.aggregator_id)) {
    const id = statement.aggregator_id ?? statementAggregator?.id;
    if (!id) return held("The statement has no aggregator", "aggregator");
    return {
      key: `agg:${id}`,
      kind: "aggregator",
      name: statementAggregator?.name || "(aggregator)",
      email: statementAggregator?.primary_email ?? null,
      phone: statementAggregator?.primary_phone ?? null,
      gstin: normGstin(statementAggregator?.gst_number),
      heldReason: null,
    };
  }

  if (!c) return held("The statement is not linked to a case or an aggregator");

  const routing = renewalRecipients(c);
  if (routing.blocked) return held(routing.blocked);

  const party: BilledParty =
    routing.billing.kind === "aggregator"
      ? {
          key: `agg:${c.aggregator_id ?? c.aggregator?.id}`,
          kind: "aggregator",
          name: routing.billing.name,
          email: routing.billing.email,
          phone: routing.billing.phone,
          gstin: normGstin(c.aggregator?.gst_number),
          heldReason: null,
        }
      : {
          key: clientPartyKey({
            email: routing.billing.email,
            gstin: c.client_gst_number,
            name: routing.billing.name,
            caseId: c.id,
          }),
          kind: "client",
          name: routing.billing.name,
          email: routing.billing.email,
          phone: routing.billing.phone,
          gstin: normGstin(c.client_gst_number),
          heldReason: null,
        };

  if (party.kind === "aggregator" && !c.aggregator_id && !c.aggregator?.id) {
    return held("The aggregator is missing on this case", "aggregator");
  }

  // The route may have changed since the invoice was raised. If the GSTIN the
  // invoice was issued on no longer matches the party, do not chase it.
  const invoiced = normGstin(statement.buyer_gstin);
  if (invoiced && party.gstin && invoiced !== party.gstin) {
    return { ...party, heldReason: "The invoice was raised on a different GSTIN than the party billed today" };
  }
  return party;
}
