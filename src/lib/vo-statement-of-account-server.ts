import type { SupabaseClient } from "@supabase/supabase-js";
import { buildLedger, soaRange, type SoaStatementInput } from "@/lib/statement-of-account";
import { STATEMENT_COLUMNS, loadSoaPayments, mapStatements, type SoaResult } from "@/lib/statement-of-account-server";
import { VO_STATEMENT_OR, VO_STATEMENT_TYPES } from "@/lib/vo-adhoc-statements";
import { billedPartyForStatement, type BilledPartyCase } from "@/lib/vo-billed-party";

const VO_TYPES = VO_STATEMENT_TYPES;
const CASE_COLUMNS =
  `id, case_number, client_name, client_company_name, client_email, client_phone, client_gst_number,
   client_address, client_city, client_state, client_pincode, aggregator_id, bill_to,
   aggregator:aggregators!cases_aggregator_id_fkey(id, name, billing_method, primary_email, primary_phone, gst_number)`;
const AGGREGATOR_COLUMNS =
  "id, name, company_name, gst_number, billing_address, billing_city, billing_state, billing_pincode, primary_email, primary_phone";

type CaseRow = BilledPartyCase & {
  case_number: string | null;
  client_address?: string | null;
  client_city?: string | null;
  client_state?: string | null;
  client_pincode?: string | null;
};
type StatementRow = SoaStatementInput & {
  case_id: string | null;
  aggregator_id: string | null;
  buyer_gstin: string | null;
  statement_type: string | null;
};

export class VoStatementError extends Error {
  constructor(message: string, readonly status: 404 | 409) {
    super(message);
  }
}

const chunks = <T,>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

async function statementsForCases(admin: SupabaseClient, caseIds: string[]): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (const ids of chunks(caseIds, 100)) {
    const { data, error } = await admin
      .from("billing_statements")
      .select(`${STATEMENT_COLUMNS}, case_id, aggregator_id, buyer_gstin`)
      .in("case_id", ids)
      .or(VO_STATEMENT_OR)
      .not("status", "in", "(draft,voided,discarded)")
      .is("voided_at", null);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
  }
  return rows;
}

function caseReference(c: CaseRow | undefined): string | null {
  if (!c) return null;
  return [c.case_number, c.client_company_name || c.client_name].filter(Boolean).join(" · ");
}

/** Build the ledger from raw statements, keeping only those billed to `partyKey`. */
async function buildResult(
  admin: SupabaseClient,
  raw: unknown[],
  casesById: Map<string, CaseRow>,
  partyKey: string,
  party: SoaResult["party"],
  fyStartYear: number
): Promise<SoaResult> {
  const mapped = mapStatements(raw) as unknown as StatementRow[];
  const kept: SoaStatementInput[] = [];
  for (const s of mapped) {
    const c = s.case_id ? casesById.get(s.case_id) ?? null : null;
    // A case whose billing route changed since the invoice was raised can show
    // up under two parties: the invoice stays with the party it was billed to.
    const billed = billedPartyForStatement(s, c);
    if (billed.key !== partyKey) continue;
    kept.push({ ...s, reference: caseReference(c ?? undefined) ?? "Consolidated invoice" });
  }
  const payments = await loadSoaPayments(admin, kept.map((s) => s.id));
  return { ledger: buildLedger(kept, payments, soaRange(fyStartYear)), party, referenceLabel: "Case / customer" };
}

async function aggregatorStatement(admin: SupabaseClient, aggregatorId: string, fyStartYear: number): Promise<SoaResult> {
  const { data: agg } = await admin.from("aggregators").select(AGGREGATOR_COLUMNS).eq("id", aggregatorId).maybeSingle();
  if (!agg) throw new VoStatementError("Aggregator not found", 404);

  const cases = new Map<string, CaseRow>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("cases").select(CASE_COLUMNS).eq("aggregator_id", aggregatorId).range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const c of (data ?? []) as unknown as CaseRow[]) cases.set(c.id, c);
    if ((data ?? []).length < 1000) break;
  }

  const { data: own, error } = await admin
    .from("billing_statements")
    .select(`${STATEMENT_COLUMNS}, case_id, aggregator_id, buyer_gstin`)
    .eq("aggregator_id", aggregatorId)
    .in("statement_type", VO_TYPES)
    .not("status", "in", "(draft,voided,discarded)")
    .is("voided_at", null);
  if (error) throw new Error(error.message);
  const raw = [...(own ?? []), ...(await statementsForCases(admin, [...cases.keys()]))];
  const seen = new Set<string>();
  const unique = raw.filter((r) => !seen.has((r as { id: string }).id) && seen.add((r as { id: string }).id));

  const address = [agg.billing_address, agg.billing_city, agg.billing_state, agg.billing_pincode].filter(Boolean).join(", ") || null;
  return buildResult(admin, unique, cases, `agg:${aggregatorId}`, { name: agg.company_name || agg.name, address, gstin: agg.gst_number ?? null }, fyStartYear);
}

/** Statement of account for an aggregator: everything billed to it, whichever case it came from. */
export function loadAggregatorStatementOfAccount(admin: SupabaseClient, aggregatorId: string, fyStartYear: number) {
  return aggregatorStatement(admin, aggregatorId, fyStartYear);
}

/**
 * Statement of account for whoever a case is billed to. A case billed to its
 * aggregator gives the aggregator's statement; a direct customer's statement
 * includes their other cases with the same email and GSTIN or company name.
 */
export async function loadCaseStatementOfAccount(admin: SupabaseClient, caseId: string, fyStartYear: number): Promise<SoaResult> {
  const { data: c } = await admin.from("cases").select(CASE_COLUMNS).eq("id", caseId).maybeSingle();
  if (!c) throw new VoStatementError("Case not found", 404);
  const base = c as unknown as CaseRow;

  const party = billedPartyForStatement({ statement_type: "vo_case", case_id: base.id }, base);
  if (!party.key) throw new VoStatementError(party.heldReason ?? "Cannot tell who this case is billed to", 409);
  if (party.kind === "aggregator") {
    return aggregatorStatement(admin, (base.aggregator_id ?? base.aggregator?.id) as string, fyStartYear);
  }

  const cases = new Map<string, CaseRow>([[base.id, base]]);
  if (party.email) {
    // Same email is only a candidate: the party key decides who really matches.
    const { data: others, error } = await admin.from("cases").select(CASE_COLUMNS).ilike("client_email", party.email.replace(/[\\%_]/g, (m) => `\\${m}`));
    if (error) throw new Error(error.message);
    for (const o of (others ?? []) as unknown as CaseRow[]) {
      if (billedPartyForStatement({ statement_type: "vo_case", case_id: o.id }, o).key === party.key) cases.set(o.id, o);
    }
  }
  const address = [base.client_address, base.client_city, base.client_state, base.client_pincode].filter(Boolean).join(", ") || null;
  const raw = await statementsForCases(admin, [...cases.keys()]);
  return buildResult(admin, raw, cases, party.key, { name: party.name, address, gstin: party.gstin }, fyStartYear);
}
