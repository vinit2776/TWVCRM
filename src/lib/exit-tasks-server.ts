import type { SupabaseClient } from "@supabase/supabase-js";
import { balanceDue, paymentCredit } from "@/lib/settlement";
import {
  daysWaiting, EXIT_STEP_OVERDUE_DAYS, exitGuide, stepOpenedAt, stepOwnerRoles, stepWaitingOn, type ExitStepKey,
} from "@/lib/exit-guide";
import { normalizeSettlement, type SettlementRow } from "@/lib/exit-settlement-server";
import { senderMayNotApprove } from "@/lib/exit-settlement";

/**
 * Every exit still in progress, with the step(s) open now, who they wait on and
 * for how long: the Exits list, its sidebar count and the overdue digest.
 *
 * Read in a few batched queries rather than the full exit view per exit, so it's
 * cheap enough to poll. The one shortcut: "unpaid" counts this contract's own
 * invoices and its damages invoice, not the whole renewal chain or unbilled
 * usage. The exit page itself is the full check, and Send for approval
 * re-checks everything on the server.
 */

export interface ExitTaskStep {
  key: ExitStepKey;
  title: string;
  waitingOn: string;
  roles: string[];
  since: string;
  days: number;
  overdue: boolean;
  /** Who can't take this step: the sender of a refund awaiting approval (00821). */
  notBy?: string | null;
}

export interface ExitTask {
  exitId: string;
  contractId: string;
  contractNumber: string;
  customer: string;
  contractStatus: string;
  lastDay: string;
  depositHeld: number;
  steps: ExitTaskStep[];
}

type Row = Record<string, unknown>;

export async function loadOpenExits(admin: SupabaseClient, now: Date = new Date()): Promise<ExitTask[]> {
  const { data: exitRows, error } = await admin
    .from("contract_exits")
    .select("*")
    .in("status", ["in_notice", "completed"])
    .order("started_at", { ascending: true });
  if (error) throw error;
  const exits = (exitRows ?? []) as Row[];
  if (exits.length === 0) return [];

  const exitIds = exits.map((e) => e.id as string);
  const contractIds = [...new Set(exits.map((e) => e.contract_id as string))];
  const damageIds = exits.map((e) => e.damage_invoice_id as string | null).filter((v): v is string => !!v);

  const [contractsRes, settlementsRes, chargesRes, statementsRes, balances] = await Promise.all([
    admin.from("contracts")
      .select("id, contract_number, status, lead:leads!contracts_lead_id_fkey(first_name, last_name, company)")
      .in("id", contractIds),
    admin.from("exit_settlements").select("*").in("exit_id", exitIds).order("created_at", { ascending: false }),
    admin.from("contract_exit_charges").select("exit_id, amount, approved_amount").in("exit_id", exitIds),
    admin.from("billing_statements")
      .select("id, contract_id, invoice_id, total_amount")
      .or([`contract_id.in.(${contractIds.join(",")})`, ...(damageIds.length ? [`invoice_id.in.(${damageIds.join(",")})`] : [])].join(","))
      .in("status", ["finalized", "exported"])
      .in("payment_status", ["unpaid", "partially_paid"])
      .is("voided_at", null),
    Promise.all(contractIds.map(async (id) => {
      const { data } = await admin.rpc("get_deposit_available_balance", { p_contract_id: id });
      return [id, Number((data as Array<{ available: number }> | null)?.[0]?.available ?? 0)] as const;
    })),
  ]);

  const contracts = new Map(((contractsRes.data ?? []) as Row[]).map((c) => [c.id as string, c]));
  const latestSettlement = new Map<string, SettlementRow>();
  for (const s of (settlementsRes.data ?? []) as Row[]) {
    if (!latestSettlement.has(s.exit_id as string)) latestSettlement.set(s.exit_id as string, normalizeSettlement(s));
  }
  const deposit = new Map(balances);

  // Unpaid per contract, and per damages invoice.
  const statements = (statementsRes.data ?? []) as Row[];
  const paid = new Map<string, number>();
  if (statements.length > 0) {
    const { data: payments } = await admin.from("billing_payments")
      .select("billing_statement_id, amount, tds_amount")
      .in("billing_statement_id", statements.map((s) => s.id as string));
    for (const p of (payments ?? []) as Array<{ billing_statement_id: string; amount: number; tds_amount: number | null }>) {
      paid.set(p.billing_statement_id, (paid.get(p.billing_statement_id) ?? 0) + paymentCredit(p));
    }
  }
  const unpaidByContract = new Map<string, number>();
  const unpaidByInvoice = new Map<string, number>();
  for (const s of statements) {
    const due = balanceDue(Number(s.total_amount), paid.get(s.id as string) ?? 0);
    if (due <= 0) continue;
    if (s.contract_id) unpaidByContract.set(s.contract_id as string, (unpaidByContract.get(s.contract_id as string) ?? 0) + due);
    if (s.invoice_id) unpaidByInvoice.set(s.invoice_id as string, (unpaidByInvoice.get(s.invoice_id as string) ?? 0) + due);
  }

  const chargesByExit = new Map<string, Array<{ amount: number; approved_amount: number | null }>>();
  for (const c of (chargesRes.data ?? []) as Row[]) {
    const list = chargesByExit.get(c.exit_id as string) ?? [];
    list.push({ amount: Number(c.amount), approved_amount: c.approved_amount == null ? null : Number(c.approved_amount) });
    chargesByExit.set(c.exit_id as string, list);
  }

  const out: ExitTask[] = [];
  for (const e of exits) {
    const contractId = e.contract_id as string;
    const c = contracts.get(contractId);
    const s = latestSettlement.get(e.id as string) ?? null;
    const held = deposit.get(contractId) ?? 0;
    // Finished, or an old exit with nothing left to return and nothing in flight.
    if (s && ["paid", "closed"].includes(s.status) && !(s.owed_amount > 0 && !s.owed_invoice_reference)) continue;
    if (!s && e.status === "completed" && held <= 0 && !e.claims_submitted_at) continue;

    const approved = !!e.claims_approved_at;
    const charges = chargesByExit.get(e.id as string) ?? [];
    const approvedTotal = approved ? charges.reduce((n, x) => n + (x.approved_amount ?? x.amount), 0) : 0;
    const unpaid = (unpaidByContract.get(contractId) ?? 0) + (e.damage_invoice_id ? unpaidByInvoice.get(e.damage_invoice_id as string) ?? 0 : 0);
    const lastDay = e.last_day as string;

    const steps = exitGuide({
      exitStatus: e.status as string,
      lastDay,
      lastDayArrived: lastDay <= now.toISOString().slice(0, 10),
      salesCleared: !!e.sales_cleared_at,
      claimsSubmitted: !!e.claims_submitted_at,
      claimsReturned: !!e.claims_returned_at && !e.claims_submitted_at,
      claimsApproved: approved,
      approvedClaimsTotal: approvedTotal,
      customerInformed: !!e.customer_informed_on,
      damageInvoiceRaised: !!e.damage_invoice_id,
      unpaidInvoices: unpaid,
      unbilledUsage: 0,
      releasable: held,
      settlement: s,
    }).filter((st) => st.state === "current");

    // An exit in notice before its last day waits on nobody except sales clearance.
    const open = steps.filter((st) => !(st.key === "complete" && lastDay > now.toISOString().slice(0, 10)));
    const settlementStatus = s && s.status !== "returned" ? s.status : null;
    const times = {
      started_at: e.started_at as string,
      completed_at: (e.completed_at as string | null) ?? null,
      claims_returned_at: e.claims_returned_at as string | null,
      claims_submitted_at: e.claims_submitted_at as string | null,
      claims_approved_at: e.claims_approved_at as string | null,
      settlement_changed_at: s ? (s.approved_at ?? s.returned_at ?? s.cleared_at) : null,
    };
    const lead = (Array.isArray(c?.lead) ? c?.lead[0] : c?.lead) as { first_name?: string | null; last_name?: string | null; company?: string | null } | null;
    out.push({
      exitId: e.id as string,
      contractId,
      contractNumber: (c?.contract_number as string) ?? "Contract",
      customer: lead?.company || `${lead?.first_name ?? ""} ${lead?.last_name ?? ""}`.trim() || "Customer",
      contractStatus: (c?.status as string) ?? "",
      lastDay,
      depositHeld: held,
      steps: open.map((st) => {
        const since = stepOpenedAt(st.key, times);
        const days = daysWaiting(since, now) ?? 0;
        return {
          key: st.key, title: st.title,
          waitingOn: stepWaitingOn(st.key, settlementStatus),
          roles: stepOwnerRoles(st.key, settlementStatus),
          since, days, overdue: days >= EXIT_STEP_OVERDUE_DAYS,
          notBy: st.key === "refund" && s && s.status === "pending_approval" && senderMayNotApprove(s, s.cleared_by) ? s.cleared_by : null,
        };
      }),
    });
  }
  return out;
}

/**
 * The exits with a step that is this role's turn: the step's main owner (the
 * first role listed), so an admin's list is the refunds to approve and a
 * manager's the claims to verify, not every exit they could step in on. A refund
 * someone sent isn't waiting on them: they can't approve it.
 */
export function exitsWaitingOn(tasks: ExitTask[], role: string, userId: string): ExitTask[] {
  return tasks.filter((t) => t.steps.some((s) => s.roles[0] === role && s.notBy !== userId));
}
