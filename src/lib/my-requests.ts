import type { SupabaseClient } from "@supabase/supabase-js";
import { withExpiry } from "@/lib/approval-expiry";
import { loadApprovalPins } from "@/lib/approval-pins-server";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

/**
 * "My requests": what the signed-in person asked for that is still waiting for
 * someone else to decide, across every approval kind that records who asked.
 *
 * Left out: leave (the requester is an employee record, not a user), rent
 * payments (raised by the system, nobody asked) and booking charge waivers
 * (a 15-minute code, decided on the spot).
 *
 * The same table also backs the pin permission check (who asked for an item)
 * and, with no requester filter, the admin expiry dry run.
 */

type Row = Record<string, unknown>;

const str = (v: unknown, fallback = "") => (typeof v === "string" && v ? v : fallback);
const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const inr = (n: unknown) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
function one(v: unknown): Row | null {
  if (Array.isArray(v)) return (v[0] as Row) ?? null;
  return (v as Row) ?? null;
}
const ref = (v: unknown, key: string, fallback: string) => str(one(v)?.[key] as string, fallback);

const ADMIN = "An admin";
const ADMIN_OR_MANAGER = "An admin or manager";

interface Shown {
  title: string;
  subtitle: string;
  link: string;
  amount?: number | null;
  purpose?: string | null;
  /** Overrides the spec's kind, e.g. a purchase request that is a task spend. */
  kind?: string;
  label?: string;
  never_expires?: boolean;
  waiting_on?: string;
  status?: string;
}

export interface RequestKind {
  kind: string;
  label: string;
  table: string;
  /** users.id of whoever asked. */
  requester: string;
  /** The column the 14-day clock runs from. */
  clock: string;
  select: string;
  eq?: Record<string, string | number>;
  inList?: [string, string[]];
  notNull?: string[];
  isNull?: string[];
  waitingOn: string;
  /** Null skips the row (e.g. an approval request that has already timed out). */
  show: (r: Row) => Shown | null;
}

export const REQUEST_KINDS: RequestKind[] = [
  {
    kind: "approval_request", label: "Approval request", table: "approval_requests", requester: "requested_by", clock: "requested_at",
    select: "id, approval_type, entity_type, entity_id, entity_reference, reason, requested_at, created_at, expires_at, metadata",
    eq: { status: "pending" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => {
      if (r.expires_at && new Date(r.expires_at as string).getTime() <= Date.now()) return null;
      const t = str(r.approval_type);
      const meta = (r.metadata as Row) ?? {};
      const link = r.entity_type === "contract" ? `/contracts/${r.entity_id}` : r.entity_type === "booking" ? `/bookings/${r.entity_id}` : "/approvals";
      const label = t === "comp_request" ? "Comp booking" : t.startsWith("escalation_") ? "Escalation change" : t === "voucher_replacement" ? "Voucher replacement" : "WiFi voucher";
      return {
        label, link,
        title: `${label} · ${str(r.entity_reference, str(meta.booking_number, str(meta.contract_number, str(meta.location_name))))}`.replace(/ · $/, ""),
        subtitle: str(r.reason),
        amount: num(meta.total_amount_with_gst),
        purpose: str(r.reason) || null,
        // Comps and voucher replacements already lapse in 24 hours on their own.
        never_expires: t === "comp_request" || t === "voucher_replacement",
      };
    },
  },
  {
    kind: "vendor_bill", label: "Vendor bill", table: "vendor_bills", requester: "created_by", clock: "submitted_at",
    select: "id, bill_number, total_amount, notes, created_at, submitted_at, procurement_vendors(name)",
    eq: { approval_status: "pending" }, waitingOn: ADMIN,
    show: (r) => ({ title: str(r.bill_number, "Bill"), subtitle: `${ref(r.procurement_vendors, "name", "Vendor")} · ${inr(r.total_amount)}`, link: `/procurement/bills/${r.id}`, amount: num(r.total_amount), purpose: str(r.notes) || null }),
  },
  {
    kind: "material_request", label: "Material request", table: "purchase_requests", requester: "requested_by", clock: "submitted_at",
    select: "id, pr_number, total_estimated_amount, facility_issue_id, department, notes, service_item_name, created_at, submitted_at",
    eq: { status: "submitted" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => {
      const spend = Boolean(r.facility_issue_id);
      return {
        kind: spend ? "task_spend" : "material_request",
        label: spend ? "Task spend" : "Material request",
        title: str(r.pr_number, "Request"),
        subtitle: `${str(r.department, spend ? "Task spend" : "Request")} · ${inr(r.total_estimated_amount)}`,
        link: spend ? `/facility/issues/${r.facility_issue_id}?focus=spend` : `/procurement/requests/${r.id}`,
        amount: num(r.total_estimated_amount),
        purpose: str(r.notes) || str(r.service_item_name) || null,
      };
    },
  },
  {
    kind: "po_advance", label: "PO advance", table: "purchase_orders", requester: "ordered_by", clock: "submitted_at",
    select: "id, po_number, advance_amount, advance_notes, created_at, submitted_at, procurement_vendors!purchase_orders_vendor_id_fkey(name)",
    eq: { advance_approval_status: "pending_review" }, waitingOn: ADMIN,
    show: (r) => ({ title: `${str(r.po_number, "PO")} advance`, subtitle: `${ref(r.procurement_vendors, "name", "Vendor")} · ${inr(r.advance_amount)}`, link: `/procurement/orders/${r.id}`, amount: num(r.advance_amount), purpose: str(r.advance_notes) || null }),
  },
  {
    kind: "stock_transfer", label: "Stock transfer", table: "stock_transfers", requester: "initiated_by", clock: "submitted_at",
    select: "id, transfer_number, notes, created_at, submitted_at",
    eq: { status: "pending_approval" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: str(r.transfer_number, "Transfer"), subtitle: "Stock transfer", link: `/procurement/transfers/${r.id}`, purpose: str(r.notes) || null }),
  },
  {
    kind: "electricity_bill", label: "Electricity bill", table: "electricity_bills", requester: "created_by", clock: "submitted_at",
    select: "id, landlord_bill_number, landlord_total_amount, bill_month, bill_year, created_at, submitted_at, locations(name)",
    eq: { bill_side: "landlord", status: "draft" }, isNull: ["rejected_at"], waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: str(r.landlord_bill_number, "Landlord bill"), subtitle: `${ref(r.locations, "name", "Location")} · ${r.bill_month}/${r.bill_year}`, link: "/procurement/electricity", amount: num(r.landlord_total_amount) }),
  },
  {
    kind: "deposit_waiver", label: "Deposit waiver", table: "proposals", requester: "created_by", clock: "deposit_waiver_requested_at",
    select: "id, proposal_number, total_amount, created_at, deposit_waiver_requested_at",
    eq: { security_deposit_months: 0 }, notNull: ["deposit_waiver_requested_at"], isNull: ["deposit_waiver_verified_at"], waitingOn: ADMIN,
    show: (r) => ({ title: `${str(r.proposal_number, "Proposal")} zero deposit`, subtitle: `${inr(r.total_amount)}/mo`, link: `/proposals/${r.id}` }),
  },
  {
    kind: "petty_request", label: "Petty cash fund", table: "petty_cash_requests", requester: "created_by", clock: "submitted_at",
    select: "id, request_number, amount_requested, purpose, created_at, submitted_at",
    eq: { status: "pending" }, waitingOn: ADMIN,
    show: (r) => ({ title: str(r.request_number, "Fund request"), subtitle: inr(r.amount_requested), link: "/petty-cash", amount: num(r.amount_requested), purpose: str(r.purpose) || null }),
  },
  {
    kind: "petty_entry", label: "Petty cash expense", table: "petty_cash_entries", requester: "submitted_by", clock: "submitted_at",
    select: "id, entry_number, amount, description, status, created_at, submitted_at",
    inList: ["status", ["pending_manager", "pending_admin"]], waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({
      title: str(r.entry_number, "Expense"), subtitle: inr(r.amount), link: "/petty-cash", amount: num(r.amount), purpose: str(r.description) || null,
      waiting_on: r.status === "pending_admin" ? ADMIN : "A manager",
      status: r.status === "pending_admin" ? "Waiting for final approval" : "Waiting for first approval",
    }),
  },
  {
    kind: "refund", label: "Cancellation refund", table: "refund_requests", requester: "requested_by", clock: "submitted_at",
    select: "id, amount_requested, reason, details, requested_at, created_at, submitted_at, bookings(booking_number)",
    eq: { status: "pending_approval" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: `Refund · ${ref(r.bookings, "booking_number", "booking")}`, subtitle: inr(r.amount_requested), link: "/billing?tab=refunds", amount: num(r.amount_requested), purpose: str(r.details) || str(r.reason).replace(/_/g, " ") || null }),
  },
  {
    kind: "deposit_refund", label: "Deposit refund", table: "proposal_deposit_refunds", requester: "requested_by", clock: "submitted_at",
    select: "id, amount, reason, requested_at, created_at, submitted_at, proposals(proposal_number)",
    eq: { status: "pending_approval" }, waitingOn: ADMIN,
    show: (r) => ({ title: `Deposit refund · ${ref(r.proposals, "proposal_number", "proposal")}`, subtitle: inr(r.amount), link: "/accounting?tab=vendor-payments", amount: num(r.amount), purpose: str(r.reason) || null }),
  },
  {
    kind: "exit_settlement", label: "Exit settlement", table: "exit_settlements", requester: "cleared_by", clock: "submitted_at",
    select: "id, refund_amount, created_at, submitted_at, contracts(contract_number)",
    eq: { status: "pending_approval" }, waitingOn: ADMIN,
    show: (r) => ({ title: `Exit settlement · ${ref(r.contracts, "contract_number", "contract")}`, subtitle: inr(r.refund_amount), link: `/accounting/exit-settlements/${r.id}`, amount: num(r.refund_amount) }),
  },
  {
    kind: "exit_claims", label: "Exit claims", table: "contract_exits", requester: "claims_submitted_by", clock: "claims_submitted_at",
    select: "id, contract_id, created_at, claims_submitted_at, contracts(contract_number)",
    eq: { status: "completed" }, notNull: ["claims_submitted_at"], isNull: ["claims_approved_at"], waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: `Exit claims · ${ref(r.contracts, "contract_number", "contract")}`, subtitle: "Damage claims to verify", link: `/contracts/${r.contract_id}/exit#exit-verify` }),
  },
  {
    kind: "deposit_adjustment", label: "Deposit adjustment", table: "deposit_adjustments", requester: "requested_by", clock: "submitted_at",
    select: "id, contract_id, amount, notes, requested_at, created_at, submitted_at, contracts!deposit_adjustments_contract_id_fkey(contract_number)",
    eq: { status: "pending_approval" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: `Deposit adjustment · ${ref(r.contracts, "contract_number", "contract")}`, subtitle: inr(r.amount), link: `/contracts/${r.contract_id}`, amount: num(r.amount), purpose: str(r.notes) || null }),
  },
  {
    kind: "moratorium", label: "Billing moratorium", table: "contract_billing_moratoriums", requester: "requested_by", clock: "submitted_at",
    select: "id, contract_id, moratorium_month, reason, requested_at, created_at, submitted_at, contracts(contract_number)",
    eq: { status: "pending" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: `Moratorium · ${ref(r.contracts, "contract_number", "contract")}`, subtitle: str(r.moratorium_month), link: `/contracts/${r.contract_id}`, purpose: str(r.reason) || null }),
  },
  {
    kind: "addendum", label: "Contract addendum", table: "contract_addenda", requester: "created_by", clock: "submitted_at",
    select: "id, contract_id, addendum_number, purpose, reason, created_at, submitted_at, contracts(contract_number)",
    eq: { status: "pending_approval" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => ({ title: `Addendum · ${ref(r.contracts, "contract_number", "contract")}`, subtitle: `No. ${r.addendum_number ?? ""}`.trim(), link: `/contracts/${r.contract_id}`, purpose: str(r.reason) || str(r.purpose).replace(/_/g, " ") || null }),
  },
  {
    // No submitted_at here (not in 00835): updated_at is the newest it could have been sent.
    kind: "case_addendum", label: "VO name change", table: "case_addenda", requester: "created_by", clock: "updated_at",
    select: "id, case_id, addendum_number, params, reason, created_at, updated_at, cases(case_number)",
    eq: { status: "pending_approval" }, waitingOn: "An approver",
    show: (r) => {
      const entity = ((r.params ?? {}) as { kind?: string }).kind === "new_entity";
      return { label: entity ? "VO entity change" : "VO name change", title: `${entity ? "VO entity change" : "VO name change"} · ${ref(r.cases, "case_number", "case")}`, subtitle: `Addendum ${r.addendum_number ?? ""}`.trim(), link: `/cases/${r.case_id}`, purpose: str(r.reason) || null };
    },
  },
  {
    kind: "special_clause", label: "Special clause", table: "special_clauses", requester: "submitted_by", clock: "submitted_at",
    select: "id, contract_id, case_id, intent, reason, created_at, submitted_at, contracts!special_clauses_contract_id_fkey(contract_number), cases!special_clauses_case_id_fkey(case_number)",
    eq: { status: "pending_approval" }, waitingOn: ADMIN_OR_MANAGER,
    show: (r) => {
      const onCase = !r.contract_id && r.case_id;
      const which = onCase ? ref(r.cases, "case_number", "case") : ref(r.contracts, "contract_number", "contract");
      return { title: `Special clause · ${which}`, subtitle: onCase ? "Case" : "Contract", link: onCase ? `/cases/${r.case_id}` : `/contracts/${r.contract_id}`, purpose: str(r.intent) || str(r.reason) || null };
    },
  },
];

/** Postgres / PostgREST codes for a table or column that isn't there yet (migration not applied). */
const MISSING_SCHEMA = new Set(["PGRST205", "PGRST204", "42703", "42P01"]);

export interface MyRequests {
  items: WaitingItem[];
  /** Kinds that could not be read; "unavailable" ones are not set up on this database yet. */
  failed_kinds: string[];
}

/**
 * Loads waiting requests by who asked. requesterId null reads everyone's
 * (admin dry run only — callers must check the role first).
 */
export async function loadRequestsBy(admin: SupabaseClient, requesterId: string | null): Promise<MyRequests> {
  const failed: string[] = [];
  const rows = await Promise.all(
    REQUEST_KINDS.map(async (k) => {
      try {
        let q = admin.from(k.table).select(k.select);
        if (requesterId) q = q.eq(k.requester, requesterId);
        for (const [col, val] of Object.entries(k.eq ?? {})) q = q.eq(col, val);
        if (k.inList) q = q.in(k.inList[0], k.inList[1]);
        for (const col of k.notNull ?? []) q = q.not(col, "is", null);
        for (const col of k.isNull ?? []) q = q.is(col, null);
        const { data, error } = await q.order("created_at", { ascending: true }).limit(100);
        if (error) {
          const code = (error as { code?: string }).code ?? "";
          failed.push(MISSING_SCHEMA.has(code) ? `${k.kind} (unavailable)` : k.kind);
          if (!MISSING_SCHEMA.has(code)) console.error(`[my-requests] ${k.kind} failed`, error.message);
          return [];
        }
        return ((data ?? []) as unknown as Row[]).flatMap((r) => {
          const s = k.show(r);
          if (!s) return [];
          const kind = s.kind ?? k.kind;
          const item: WaitingItem = {
            id: `${kind}-${String(r.id)}`,
            kind,
            label: s.label ?? k.label,
            title: s.title,
            subtitle: s.subtitle,
            link: s.link,
            created_at: str(r.created_at, new Date().toISOString()),
            clock_at: str(r[k.clock]) || undefined,
            inline: false,
            amount: s.amount ?? null,
            purpose: s.purpose ?? null,
            never_expires: s.never_expires || undefined,
            facts: [
              { label: "Status", value: s.status ?? "Waiting for approval" },
              { label: "Waiting on", value: s.waiting_on ?? k.waitingOn },
            ],
          };
          return [item];
        });
      } catch (e) {
        failed.push(k.kind);
        console.error(`[my-requests] ${k.kind} failed`, e instanceof Error ? e.message : e);
        return [];
      }
    }),
  );
  const pins = await loadApprovalPins(admin);
  const items = rows.flat().map((i) => withExpiry(i, pins));
  items.sort((a, b) => new Date(a.clock_at ?? a.created_at).getTime() - new Date(b.clock_at ?? b.created_at).getTime());
  return { items, failed_kinds: failed };
}
