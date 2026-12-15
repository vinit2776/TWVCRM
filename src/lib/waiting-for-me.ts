import type { SupabaseClient } from "@supabase/supabase-js";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { eligibleApprovers } from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import type { WaitingDecision, WaitingForMe, WaitingItem } from "@/lib/waiting-for-me-types";
import { VOUCHER_REPLACEMENT_LATE_AFTER_MS } from "@/lib/voucher-replacement-approval";
import { senderMayNotApprove } from "@/lib/exit-settlement";

/**
 * "What is waiting for me": one list, filtered to what the signed-in person can
 * actually decide. The header button, sidebar, phone tab, approvals page and
 * dashboard card all read this, so a new kind of approval is added once, here.
 *
 * Roles mirror what each action's own route enforces — this list never widens
 * who may approve, it only decides what to show. Checking jobs (KYC documents,
 * reported payments, cash handover, VO drafts) are deliberately not here.
 *
 * Reads use the admin client after the role check: several tables (lease
 * payments, for one) hide rows from managers under RLS, and the filter below
 * is what scopes the list to the viewer.
 */

type Role = "admin" | "manager";
type Row = Record<string, unknown>;

const inr = (n: unknown) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
const str = (v: unknown, fallback = "") => (typeof v === "string" && v ? v : fallback);
// PostgREST returns an embedded to-one relation as an object (or occasionally a one-item array).
function one(v: unknown): Row | null {
  if (Array.isArray(v)) return (v[0] as Row) ?? null;
  return (v as Row) ?? null;
}

const patch = (url: string, body?: Record<string, unknown>) => ({ method: "PATCH" as const, url, body });
const post = (url: string, body?: Record<string, unknown>) => ({ method: "POST" as const, url, body });

export async function loadWaitingForMe(
  admin: SupabaseClient,
  user: { id: string; role: string },
): Promise<WaitingForMe> {
  if (user.role !== "admin" && user.role !== "manager") return { items: [], failed_kinds: [] };
  const role = user.role as Role;
  const isAdmin = role === "admin";

  const items: WaitingItem[] = [];
  const failed: string[] = [];

  /** Runs one kind. A failing kind is reported, never allowed to hide the others. */
  async function kind(
    key: string,
    run: () => PromiseLike<{ data: unknown; error: unknown }>,
    map: (rows: Row[]) => WaitingItem[],
  ) {
    try {
      const { data, error } = await run();
      if (error) throw error;
      items.push(...map((data as Row[]) ?? []));
    } catch (e) {
      failed.push(key);
      console.error(`[waiting-for-me] ${key} failed`, e instanceof Error ? e.message : (e as { message?: string })?.message);
    }
  }

  const mk = (
    k: string,
    label: string,
    id: unknown,
    title: string,
    subtitle: string,
    link: string,
    created_at: unknown,
    inline = false,
    decision?: WaitingDecision,
    lateAfterMs?: number,
  ): WaitingItem => ({
    id: `${k}-${String(id)}`,
    kind: k,
    label,
    title,
    subtitle,
    link,
    created_at: str(created_at, new Date().toISOString()),
    inline,
    ...(decision ? { decision } : {}),
    ...(lateAfterMs ? { late_after_ms: lateAfterMs } : {}),
  });

  const threshold = await getApprovalThreshold(admin).catch(() => Number.POSITIVE_INFINITY);

  const jobs: Promise<void>[] = [];

  // 1. Requests raised through the approval system: comps, escalations, WiFi vouchers.
  jobs.push(
    kind(
      "approval_request",
      () =>
        admin
          .from("approval_requests")
          .select("id, approval_type, entity_type, entity_id, entity_reference, requested_at, created_at, expires_at, metadata")
          .eq("status", "pending")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => !r.expires_at || new Date(r.expires_at as string).getTime() > Date.now())
          .map((r) => {
            const t = r.approval_type as string;
            const meta = (r.metadata as Row) ?? {};
            if (t === "comp_request")
              return mk("approval_request", "Comp booking", r.id, `Comp request · ${str(r.entity_reference, str(meta.booking_number, "booking"))}`, `${str(meta.requested_by_name, "Someone")} · ${str(meta.space_name)}`, "/approvals", r.requested_at ?? r.created_at, true);
            if (t === "escalation_reduction" || t === "escalation_waiver")
              return mk("approval_request", "Escalation change", r.id, `${t === "escalation_waiver" ? "Escalation waiver" : "Escalation reduction"} · ${str(meta.parent_contract_number, "contract")}`, `${meta.parent_escalation_percentage ?? "?"}% → ${meta.proposed_escalation_percentage ?? "?"}%`, "/approvals", r.requested_at ?? r.created_at, true);
            if (t === "voucher_replacement")
              return mk("approval_request", "Voucher replacement", r.id, `Voucher replacement · ${str(r.entity_reference, str(meta.contract_number, "contract"))} seat ${meta.seat_number ?? "?"}`, `${str(meta.requested_by_name, "Someone")} · ${str(meta.seat_occupant_email)}`, "/approvals", r.requested_at ?? r.created_at, true, {
                approve: patch(`/api/approval-requests/${r.id}`, { action: "approve" }),
                reject: { request: patch(`/api/approval-requests/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["rejection_reason"], minLength: 1 },
              }, VOUCHER_REPLACEMENT_LATE_AFTER_MS);
            return mk("approval_request", "WiFi voucher", r.id, "WiFi voucher request", `${str(meta.requested_by_name, "Someone")} · ${str(meta.location_name)}`, "/vouchers", r.requested_at ?? r.created_at, true);
          }),
    ),
  );

  // 2. Vendor bills — admin only (the bills route enforces the same).
  if (isAdmin)
    jobs.push(
      kind(
        "vendor_bill",
        () =>
          admin
            .from("vendor_bills")
            .select("id, bill_number, total_amount, created_at, procurement_vendors(name)")
            .eq("approval_status", "pending")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows.map((r) =>
            mk("vendor_bill", "Vendor bill", r.id, `${str(r.bill_number, "Bill")} — approval needed`, `${str(one(r.procurement_vendors)?.name as string, "Vendor")} · ${inr(r.total_amount)}`, `/procurement/bills/${r.id}`, r.created_at, true),
          ),
      ),
    );

  // 3. Material requests that are not task spends.
  jobs.push(
    kind(
      "material_request",
      () =>
        admin
          .from("purchase_requests")
          .select("id, pr_number, total_estimated_amount, created_at, department, notes")
          .eq("status", "submitted")
          .is("facility_issue_id", null)
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => isAdmin || Number(r.total_estimated_amount ?? 0) <= threshold)
          .map((r) =>
            mk("material_request", "Material request", r.id, `${str(r.pr_number, "Request")} — approval needed`, `${str(r.department, "Request")} · ${inr(r.total_estimated_amount)}`, `/procurement/requests/${r.id}`, r.created_at, false, {
              approve: patch(`/api/procurement/requests/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/procurement/requests/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["rejection_reason"], minLength: 1 },
            }),
          ),
    ),
  );

  // 3b. Task spends this person may decide (own-spend and threshold rules live in eligibleApprovers).
  jobs.push(
    (async () => {
      try {
        const { rows } = await loadSpendRows(admin);
        const waiting = rows.filter((r) => r.status === "submitted");
        if (!waiting.length) return;
        const people = await loadSpendPeople(admin);
        for (const r of waiting) {
          if (!eligibleApprovers(people, r, threshold).some((p) => p.id === user.id)) continue;
          items.push(
            mk("task_spend", "Task spend", r.id, `${r.pr_number} — approval needed`, `${r.notes ?? "Task spend"} · ${inr(r.total_estimated_amount)}`, `/facility/issues/${r.facility_issue_id}?focus=spend`, r.created_at, true),
          );
        }
      } catch (e) {
        failed.push("task_spend");
        console.error("[waiting-for-me] task_spend failed", e instanceof Error ? e.message : e);
      }
    })(),
  );

  // 4. PO advances — admin only.
  if (isAdmin)
    jobs.push(
      kind(
        "po_advance",
        () =>
          admin
            .from("purchase_orders")
            .select("id, po_number, advance_amount, created_at")
            .eq("advance_approval_status", "pending_review")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) => rows.map((r) => mk("po_advance", "PO advance", r.id, `${str(r.po_number, "PO")} — advance needs approval`, inr(r.advance_amount), `/procurement/orders/${r.id}`, r.created_at, false, {
        approve: patch(`/api/procurement/orders/${r.id}`, { action: "approve_advance" }),
        reject: { request: patch(`/api/procurement/orders/${r.id}`, { action: "reject_advance" }), label: "Reject", reasonKeys: [], minLength: 0 },
      })),
      ),
    );

  // 5. Stock transfers.
  jobs.push(
    kind(
      "stock_transfer",
      () => admin.from("stock_transfers").select("id, transfer_number, created_at").eq("status", "pending_approval").order("created_at", { ascending: true }).limit(100),
      (rows) => rows.map((r) => mk("stock_transfer", "Stock transfer", r.id, `${str(r.transfer_number, "Transfer")} — approval needed`, "Stock transfer", `/procurement/transfers/${r.id}`, r.created_at)),
    ),
  );

  // 6. Landlord electricity bills.
  jobs.push(
    kind(
      "electricity_bill",
      () =>
        admin
          .from("electricity_bills")
          .select("id, landlord_bill_number, landlord_total_amount, bill_month, bill_year, created_at, locations(name)")
          .eq("bill_side", "landlord")
          .eq("status", "draft")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("electricity_bill", "Electricity bill", r.id, `${str(r.landlord_bill_number, "Landlord bill")} — approval needed`, `${str(one(r.locations)?.name as string, "Location")} · ${r.bill_month}/${r.bill_year} · ${inr(r.landlord_total_amount)}`, "/procurement/electricity", r.created_at, false, {
            approve: post(`/api/electricity-bills/${r.id}/approve`),
          }),
        ),
    ),
  );

  // 7. Zero-deposit proposals waiting for the admin OTP. Never select the OTP itself.
  if (isAdmin)
    jobs.push(
      kind(
        "deposit_waiver",
        () =>
          admin
            .from("proposals")
            .select("id, proposal_number, total_amount, deposit_waiver_requested_at")
            .eq("security_deposit_months", 0)
            .not("deposit_waiver_requested_at", "is", null)
            .is("deposit_waiver_verified_at", null)
            .order("deposit_waiver_requested_at", { ascending: true })
            .limit(100),
        (rows) => rows.map((r) => mk("deposit_waiver", "Deposit waiver", r.id, `${str(r.proposal_number, "Proposal")} — zero deposit`, `${inr(r.total_amount)}/mo · waiting for the code`, `/proposals/${r.id}`, r.deposit_waiver_requested_at)),
      ),
    );

  // 8. Booking charge waivers. Never select the OTP.
  jobs.push(
    kind(
      "booking_waiver",
      () =>
        admin
          .from("waiver_requests")
          .select("id, booking_id, waiver_amount, waiver_type, created_at, bookings(booking_number)")
          .eq("status", "pending")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("booking_waiver", "Charge waiver", r.id, `Waiver · ${str(one(r.bookings)?.booking_number as string, "booking")}`, `${str(r.waiver_type)} · ${inr(r.waiver_amount)}`, `/bookings/${r.booking_id}`, r.created_at),
        ),
    ),
  );

  // 9. Leave.
  jobs.push(
    kind(
      "leave",
      () =>
        admin
          .from("employee_leave_requests")
          .select("id, leave_type, days_count, from_date, created_at, employees(full_name)")
          .eq("status", "pending")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("leave", "Leave", r.id, `${str(one(r.employees)?.full_name as string, "Employee")} — leave`, `${String(r.leave_type ?? "").toUpperCase()} · ${r.days_count} day(s) from ${str(r.from_date)}`, "/payroll/leaves", r.created_at, false, {
            approve: patch(`/api/payroll/leaves/${r.id}`, { status: "approved" }),
            reject: { request: patch(`/api/payroll/leaves/${r.id}`, { status: "rejected" }), label: "Reject", reasonKeys: ["review_note"], minLength: 0 },
          }),
        ),
    ),
  );

  // 10. Petty cash fund requests — admin, never your own.
  if (isAdmin)
    jobs.push(
      kind(
        "petty_request",
        () =>
          admin
            .from("petty_cash_requests")
            .select("id, request_number, amount_requested, created_by, created_at")
            .eq("status", "pending")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows
            .filter((r) => r.created_by !== user.id)
            .map((r) => mk("petty_request", "Petty cash fund", r.id, `${str(r.request_number, "Request")} — fund request`, inr(r.amount_requested), "/petty-cash?tab=approvals", r.created_at, false, {
              approve: patch(`/api/petty-cash/requests/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/petty-cash/requests/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 1 },
            })),
      ),
    );

  // 11. Petty cash expenses: managers take the first step, admin both. Never your own.
  jobs.push(
    kind(
      "petty_entry",
      () =>
        admin
          .from("petty_cash_entries")
          .select("id, entry_number, amount, status, submitted_by, created_at")
          .in("status", isAdmin ? ["pending_manager", "pending_admin"] : ["pending_manager"])
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => r.submitted_by !== user.id)
          .map((r) => mk("petty_entry", "Petty cash expense", r.id, `${str(r.entry_number, "Expense")} — approval needed`, inr(r.amount), "/petty-cash?tab=approvals", r.created_at, false, {
            approve: patch(`/api/petty-cash/entries/${r.id}`, { action: "approve" }),
            reject: { request: patch(`/api/petty-cash/entries/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 1 },
          })),
    ),
  );

  // 12. Cancellation refunds.
  jobs.push(
    kind(
      "refund",
      () =>
        admin
          .from("refund_requests")
          .select("id, amount_requested, requested_at, bookings(booking_number)")
          .eq("status", "pending_approval")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("refund", "Cancellation refund", r.id, `Refund · ${str(one(r.bookings)?.booking_number as string, "booking")}`, inr(r.amount_requested), "/billing?tab=refunds", r.requested_at, false, {
            approve: patch(`/api/refund-requests/${r.id}/approve`),
            reject: { request: patch(`/api/refund-requests/${r.id}/reject`), label: "Reject", reasonKeys: ["rejected_reason"], minLength: 1 },
          }),
        ),
    ),
  );

  // 13. Deposit part-refunds — admin.
  if (isAdmin)
    jobs.push(
      kind(
        "deposit_refund",
        () =>
          admin
            .from("proposal_deposit_refunds")
            .select("id, amount, requested_by, requested_at, proposals(proposal_number)")
            .eq("status", "pending_approval")
            .order("requested_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows
            .filter((r) => r.requested_by !== user.id)
            .map((r) =>
            mk("deposit_refund", "Deposit refund", r.id, `Deposit refund · ${str(one(r.proposals)?.proposal_number as string, "proposal")}`, inr(r.amount), "/accounting?tab=vendor-payments", r.requested_at, false, {
              approve: post(`/api/deposit-refunds/${r.id}/approve`),
              reject: { request: post(`/api/deposit-refunds/${r.id}/reject`), label: "Reject", reasonKeys: ["reason"], minLength: 10 },
            }),
          ),
      ),
    );

  // 14. Exit settlements — admin.
  if (isAdmin)
    jobs.push(
      kind(
        "exit_settlement",
        () =>
          admin
            .from("exit_settlements")
            .select("id, refund_amount, transfer_amount, cleared_by, cleared_at, created_at, contracts(contract_number)")
            .eq("status", "pending_approval")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows
            // The sender of a refund can't approve it (00821), so it isn't waiting for them.
            .filter((r) => !senderMayNotApprove({ refund_amount: r.refund_amount as number, transfer_amount: r.transfer_amount as number, cleared_by: r.cleared_by as string | null }, user.id))
            .map((r) =>
            mk("exit_settlement", "Exit settlement", r.id, `Exit settlement · ${str(one(r.contracts)?.contract_number as string, "contract")}`, inr(r.refund_amount), `/accounting/exit-settlements/${r.id}`, r.cleared_at ?? r.created_at, false, {
              approve: post(`/api/exit-settlements/${r.id}/approve`),
              reject: { request: post(`/api/exit-settlements/${r.id}/return`), label: "Return for changes", reasonKeys: ["reason"], minLength: 1 },
            }),
          ),
      ),
    );

  // 14b. Exit claims to verify — a manager or admin who didn't submit them.
  // Before migration 00825 the columns don't exist (Postgres 42703, PostgREST PGRST204):
  // that's nothing waiting, not a failure.
  jobs.push(
    kind(
      "exit_claims",
      async () => {
        const res = await admin
          .from("contract_exits")
          .select("id, contract_id, claims_submitted_at, claims_submitted_by, contracts(contract_number)")
          .eq("status", "completed")
          .not("claims_submitted_at", "is", null)
          .is("claims_approved_at", null)
          .order("claims_submitted_at", { ascending: true })
          .limit(100);
        const code = (res.error as { code?: string } | null)?.code;
        return code === "42703" || code === "PGRST204" ? { data: [], error: null } : res;
      },
      (rows) =>
        rows
          .filter((r) => r.claims_submitted_by !== user.id)
          .map((r) =>
            mk("exit_claims", "Exit claims", r.id, `Verify exit claims · ${str(one(r.contracts)?.contract_number as string, "contract")}`, "Check each damage claim and its amount", `/contracts/${r.contract_id}/exit#exit-verify`, r.claims_submitted_at),
          ),
    ),
  );

  // 15. Deposit adjustments — never your own request.
  jobs.push(
    kind(
      "deposit_adjustment",
      () =>
        admin
          .from("deposit_adjustments")
          .select("id, contract_id, amount, requested_by, requested_at, contracts!deposit_adjustments_contract_id_fkey(contract_number)")
          .eq("status", "pending_approval")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => r.requested_by !== user.id)
          .map((r) =>
            mk("deposit_adjustment", "Deposit adjustment", r.id, `Deposit adjustment · ${str(one(r.contracts)?.contract_number as string, "contract")}`, inr(r.amount), `/contracts/${r.contract_id}`, r.requested_at, false, {
              approve: patch(`/api/contracts/${r.contract_id}/deposit-adjustments/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/contracts/${r.contract_id}/deposit-adjustments/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["reason"], minLength: 1 },
            }),
          ),
    ),
  );

  // 16. Billing moratoriums.
  jobs.push(
    kind(
      "moratorium",
      () =>
        admin
          .from("contract_billing_moratoriums")
          .select("id, contract_id, moratorium_month, requested_at, contracts(contract_number)")
          .eq("status", "pending")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("moratorium", "Billing moratorium", r.id, `Moratorium · ${str(one(r.contracts)?.contract_number as string, "contract")}`, str(r.moratorium_month), `/contracts/${r.contract_id}`, r.requested_at, false, {
            approve: patch(`/api/contracts/${r.contract_id}/moratoriums/${r.id}`, { action: "approve" }),
            reject: { request: patch(`/api/contracts/${r.contract_id}/moratoriums/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["authorization_note"], minLength: 0 },
          }),
        ),
    ),
  );

  // 17. Contract addenda — an author can't approve their own unless admin.
  jobs.push(
    kind(
      "addendum",
      () =>
        admin
          .from("contract_addenda")
          .select("id, contract_id, addendum_number, created_by, created_at, contracts(contract_number)")
          .eq("status", "pending_approval")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => isAdmin || r.created_by !== user.id)
          .map((r) =>
            mk("addendum", "Contract addendum", r.id, `Addendum · ${str(one(r.contracts)?.contract_number as string, "contract")}`, `No. ${r.addendum_number ?? ""}`.trim(), `/contracts/${r.contract_id}`, r.created_at, false, {
              approve: patch(`/api/contracts/${r.contract_id}/addenda/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/contracts/${r.contract_id}/addenda/${r.id}`, { action: "send_back" }), label: "Send back", reasonKeys: ["note"], minLength: 5 },
            }),
          ),
    ),
  );

  // 18. Special clauses (contracts and cases).
  jobs.push(
    kind(
      "special_clause",
      () =>
        admin
          .from("special_clauses")
          .select("id, contract_id, case_id, submitted_at, contracts!special_clauses_contract_id_fkey(contract_number), cases!special_clauses_case_id_fkey(case_number)")
          .eq("status", "pending_approval")
          .order("submitted_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) => {
          const onCase = !r.contract_id && r.case_id;
          const ref = onCase ? str(one(r.cases)?.case_number as string, "case") : str(one(r.contracts)?.contract_number as string, "contract");
          return mk("special_clause", "Special clause", r.id, `Special clause · ${ref}`, onCase ? "Case" : "Contract", onCase ? `/cases/${r.case_id}` : `/contracts/${r.contract_id}`, r.submitted_at, false, {
            approve: post(`${onCase ? `/api/cases/${r.case_id}` : `/api/contracts/${r.contract_id}`}/special-clause/decision`, { revision_id: r.id, decision: "approve" }),
            reject: { request: post(`${onCase ? `/api/cases/${r.case_id}` : `/api/contracts/${r.contract_id}`}/special-clause/decision`, { revision_id: r.id, decision: "request_changes" }), label: "Ask for changes", reasonKeys: ["note", "required_changes"], minLength: 10 },
          });
        }),
    ),
  );

  // 19. Landlord rent payments — admin.
  if (isAdmin)
    jobs.push(
      kind(
        "rent_payment",
        () =>
          admin
            .from("lease_payments")
            .select("id, lease_id, payment_month, gross_rent_amount, created_at, property_leases(lease_number)")
            .in("status", ["pending", "on_hold"])
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows.map((r) =>
            mk("rent_payment", "Rent payment", r.id, `Rent · ${str(one(r.property_leases)?.lease_number as string, "lease")}`, `${str(r.payment_month)} · ${inr(r.gross_rent_amount)}`, `/rent-management/leases/${r.lease_id}`, r.created_at, false, {
              approve: post(`/api/rent-management/leases/${r.lease_id}/payments/${r.id}/approve`),
            }),
          ),
      ),
    );

  await Promise.all(jobs);

  items.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  return { items, failed_kinds: failed };
}
