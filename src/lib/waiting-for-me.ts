import type { SupabaseClient } from "@supabase/supabase-js";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { eligibleApprovers } from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import type { WaitingDecision, WaitingForMe, WaitingItem } from "@/lib/waiting-for-me-types";
import { VOUCHER_REPLACEMENT_LATE_AFTER_MS } from "@/lib/voucher-replacement-approval";
import { senderMayNotApprove } from "@/lib/exit-settlement";
import { withExpiry } from "@/lib/approval-expiry";
import { loadApprovalPins } from "@/lib/approval-pins-server";
import { approvalBlockedReason, caseAddendumReference, canApproveCaseAddendum } from "@/lib/addendum/case-addendum";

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

type Role = "admin" | "manager" | "sales_rep";
type Row = Record<string, unknown>;

const inr = (n: unknown) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
const str = (v: unknown, fallback = "") => (typeof v === "string" && v ? v : fallback);
// PostgREST returns an embedded to-one relation as an object (or occasionally a one-item array).
function one(v: unknown): Row | null {
  if (Array.isArray(v)) return (v[0] as Row) ?? null;
  return (v as Row) ?? null;
}

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
/** The "sent for approval" clock (migration 00835); empty falls back to created_at. */
const clock = (r: Row): Partial<WaitingItem> => ({ clock_at: str(r.submitted_at) || undefined });
const nameOf = (v: unknown): string | null => str(one(v)?.full_name as string) || null;
/** Joins the non-empty parts; null when there are none. */
const join = (...parts: unknown[]): string | null => {
  const out = parts.map((p) => (typeof p === "string" ? p.trim() : "")).filter(Boolean).join(" — ");
  return out || null;
};
const fact = (label: string, value: unknown) => (typeof value === "string" && value.trim() ? [{ label, value: value.trim() }] : []);
const qty = (n: unknown, unit: unknown) => (n == null ? undefined : `${Number(n).toLocaleString("en-IN")}${unit ? ` ${String(unit)}` : ""}`);
const MAX_LINES = 5;
/** First few item lines and the total count, from an embedded items array. */
function itemLines(rows: unknown, map: (r: Row) => { name: string; qty?: string; amount?: number | null }) {
  const all = Array.isArray(rows) ? (rows as Row[]) : [];
  return { lines: all.slice(0, MAX_LINES).map(map), line_count: all.length };
}
const dateOnly = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 10) : null);
const fmtDate = (v: unknown) => {
  const d = dateOnly(v);
  return d ? new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "";
};

const patch = (url: string, body?: Record<string, unknown>) => ({ method: "PATCH" as const, url, body });
const post = (url: string, body?: Record<string, unknown>) => ({ method: "POST" as const, url, body });

export async function loadWaitingForMe(
  admin: SupabaseClient,
  user: { id: string; role: string },
): Promise<WaitingForMe> {
  // A sales rep sees only the one kind they may decide (VO name and entity change addenda); everyone else on this list is admin or manager.
  const salesRepOnly = user.role === "sales_rep";
  if (user.role !== "admin" && user.role !== "manager" && !salesRepOnly) return { items: [], failed_kinds: [] };
  const role = user.role as Role;
  const isAdmin = role === "admin";

  const items: WaitingItem[] = [];
  const onHold: WaitingItem[] = [];
  const failed: string[] = [];

  /** Runs one kind. A failing kind is reported, never allowed to hide the others. */
  async function kind(
    key: string,
    run: () => PromiseLike<{ data: unknown; error: unknown }>,
    map: (rows: Row[]) => WaitingItem[],
  ) {
    if (salesRepOnly && key !== "case_addendum") return;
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
    details?: Partial<WaitingItem>,
  ): WaitingItem => ({
    ...(details ?? {}),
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
          .select("id, approval_type, entity_type, entity_id, entity_reference, reason, requested_at, created_at, expires_at, metadata, requester:users!approval_requests_requested_by_fkey(full_name)")
          .eq("status", "pending")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => !r.expires_at || new Date(r.expires_at as string).getTime() > Date.now())
          .map((r) => {
            const t = r.approval_type as string;
            const meta = (r.metadata as Row) ?? {};
            const by = nameOf(r.requester) ?? (str(meta.requested_by_name) || null);
            const openFor = r.entity_type === "contract" ? `/contracts/${r.entity_id}` : r.entity_type === "booking" ? `/bookings/${r.entity_id}` : "/approvals";
            const decide: WaitingDecision = {
              approve: patch(`/api/approval-requests/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/approval-requests/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["rejection_reason"], minLength: 1 },
            };
            const when = r.requested_at ?? r.created_at;
            if (t === "comp_request") {
              const ref = str(r.entity_reference, str(meta.booking_number, "booking"));
              return mk("approval_request", "Comp booking", r.id, `Free booking · ${ref}`, `${by ?? "Someone"} · ${str(meta.space_name)}`, openFor, when, true, decide, undefined, {
                never_expires: true,
                purpose: join(meta.reason_label, meta.details, r.reason),
                requested_by: by,
                amount: num(meta.total_amount_with_gst),
                someone_waiting: true,
                facts: [...fact("Booking", ref), ...fact("Space", meta.space_name), ...fact("Value waived", meta.total_amount_with_gst != null ? inr(meta.total_amount_with_gst) : "")],
              });
            }
            if (t === "escalation_reduction" || t === "escalation_waiver") {
              const contract = str(meta.parent_contract_number, "contract");
              return mk("approval_request", "Escalation change", r.id, `${t === "escalation_waiver" ? "Waive the renewal increase" : "Lower the renewal increase"} · ${contract}`, `${meta.parent_escalation_percentage ?? "?"}% → ${meta.proposed_escalation_percentage ?? "?"}%`, openFor, when, true, decide, undefined, {
                purpose: str(r.reason) || null,
                requested_by: by,
                someone_waiting: true,
                self_explaining: true,
                facts: [
                  ...fact("Renewal of", contract),
                  ...fact("Increase", `${meta.parent_escalation_percentage ?? "?"}% → ${meta.proposed_escalation_percentage ?? "?"}%`),
                  ...fact("Monthly rate", meta.parent_subtotal != null && meta.proposed_subtotal != null ? `${inr(meta.parent_subtotal)} → ${inr(meta.proposed_subtotal)}` : ""),
                ],
                warning: "The renewal can't be activated until this is decided.",
              });
            }
            if (t === "voucher_replacement")
              return mk("approval_request", "Voucher replacement", r.id, `Voucher replacement · ${str(r.entity_reference, str(meta.contract_number, "contract"))} seat ${meta.seat_number ?? "?"}`, `${by ?? "Someone"} · ${str(meta.seat_occupant_email)}`, openFor, when, true, decide, VOUCHER_REPLACEMENT_LATE_AFTER_MS, {
                never_expires: true,
                purpose: join(meta.reason_label, meta.details, r.reason),
                requested_by: by,
                someone_waiting: true,
                facts: [...fact("Contract", str(r.entity_reference, str(meta.contract_number))), ...fact("Seat", meta.seat_number != null ? String(meta.seat_number) : ""), ...fact("Member", meta.seat_occupant_email)],
              });
            return mk("approval_request", "WiFi voucher", r.id, "WiFi voucher request", `${by ?? "Someone"} · ${str(meta.location_name)}`, "/vouchers", when, true, undefined, undefined, {
              purpose: join(meta.reason_label, meta.details, r.reason),
              requested_by: by,
              someone_waiting: true,
              facts: fact("Location", meta.location_name),
            });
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
            .select("id, submitted_at, bill_number, invoice_number, invoice_date, due_date, total_amount, notes, created_at, out_of_tolerance, variance_percent, invoice_check, invoice_file_url, procurement_vendors(name), creator:users!vendor_bills_created_by_fkey(full_name), purchase_orders(po_number, notes, total_amount_with_gst, purchase_order_items(item_name, quantity_ordered, unit, total_amount), purchase_requests!purchase_orders_pr_id_fkey(notes, service_item_name))")
            .eq("approval_status", "pending")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows.map((r) => {
            const vendor = str(one(r.procurement_vendors)?.name as string, "Vendor");
            const po = one(r.purchase_orders);
            const pr = one(po?.purchase_requests);
            const check = (r.invoice_check as { confidence?: string; findings?: { message?: string }[] } | null) ?? null;
            const flagged = check && check.confidence === "low" ? str(check.findings?.[0]?.message) : "";
            const over = r.out_of_tolerance ? `This bill is ${num(r.variance_percent) ?? "?"}% away from its PO, so it must be opened and acknowledged.` : "";
            return mk("vendor_bill", "Vendor bill", r.id, `${str(r.bill_number, "Bill")} — approval needed`, `${vendor} · ${inr(r.total_amount)}`, `/procurement/bills/${r.id}`, r.created_at, true,
              // A bill outside its PO tolerance needs the acknowledgement on its own page.
              r.out_of_tolerance ? undefined : {
                approve: patch(`/api/procurement/bills/${r.id}`, { action: "approve" }),
                pick: "payment_batch",
                reject: { request: patch(`/api/procurement/bills/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["rejection_reason"], minLength: 1 },
              }, undefined, {
              ...clock(r),
              purpose: join(r.notes) ?? join(po?.notes) ?? join(pr?.notes, pr?.service_item_name),
              requested_by: nameOf(r.creator),
              amount: num(r.total_amount),
              due_date: dateOnly(r.due_date),
              facts: [
                ...fact("Vendor", vendor),
                ...fact("Invoice", [str(r.invoice_number), fmtDate(r.invoice_date)].filter(Boolean).join(" · ")),
                ...fact("PO", po ? `${str(po.po_number)}${po.total_amount_with_gst != null ? ` · ${inr(po.total_amount_with_gst)}` : ""}` : "No PO"),
                ...fact("Invoice copy", r.invoice_file_url ? "Attached" : "Not attached"),
              ],
              ...itemLines(po?.purchase_order_items, (i) => ({ name: str(i.item_name, "Item"), qty: qty(i.quantity_ordered, i.unit), amount: num(i.total_amount) })),
              warning: over || flagged || null,
            });
          }),
      ),
    );

  // 3. Material requests that are not task spends.
  jobs.push(
    kind(
      "material_request",
      () =>
        admin
          .from("purchase_requests")
          .select("id, submitted_at, pr_number, total_estimated_amount, created_at, department, notes, service_item_name, requester:users!purchase_requests_requested_by_fkey(full_name), locations!purchase_requests_location_id_fkey(name), purchase_request_items(item_name, quantity, unit, total_estimated)")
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
            }, undefined, {
              ...clock(r),
              purpose: join(r.notes) ?? join(r.service_item_name),
              requested_by: nameOf(r.requester),
              amount: num(r.total_estimated_amount),
              facts: [...fact("Department", r.department), ...fact("Location", one(r.locations)?.name as string)],
              ...itemLines(r.purchase_request_items, (i) => ({ name: str(i.item_name, "Item"), qty: qty(i.quantity, i.unit), amount: num(i.total_estimated) })),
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
            mk("task_spend", "Task spend", r.id, `${r.pr_number} — approval needed`, `${r.notes ?? "Task spend"} · ${inr(r.total_estimated_amount)}`, `/facility/issues/${r.facility_issue_id}?focus=spend`, r.created_at, true, undefined, undefined, {
              clock_at: (r as { submitted_at?: string | null }).submitted_at ?? undefined,
              purpose: r.notes ?? null,
              amount: num(r.total_estimated_amount),
            }),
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
            .select("id, submitted_at, po_number, advance_amount, advance_notes, advance_payment_mode, total_amount_with_gst, notes, created_at, procurement_vendors!purchase_orders_vendor_id_fkey(name), orderer:users!purchase_orders_ordered_by_fkey(full_name), purchase_order_items(item_name, quantity_ordered, unit, total_amount)")
            .eq("advance_approval_status", "pending_review")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) => rows.map((r) => mk("po_advance", "PO advance", r.id, `${str(r.po_number, "PO")} — advance needs approval`, inr(r.advance_amount), `/procurement/orders/${r.id}`, r.created_at, false, {
        approve: patch(`/api/procurement/orders/${r.id}`, { action: "approve_advance" }),
        reject: { request: patch(`/api/procurement/orders/${r.id}`, { action: "reject_advance" }), label: "Reject", reasonKeys: ["reason"], minLength: 1 },
      }, undefined, {
        ...clock(r),
        purpose: join(r.advance_notes) ?? join(r.notes),
        requested_by: nameOf(r.orderer),
        amount: num(r.advance_amount),
        facts: [
          ...fact("Vendor", one(r.procurement_vendors)?.name as string),
          ...fact("PO total", r.total_amount_with_gst != null ? inr(r.total_amount_with_gst) : ""),
          ...fact("Paid by", str(r.advance_payment_mode).replace(/_/g, " ")),
        ],
        ...itemLines(r.purchase_order_items, (i) => ({ name: str(i.item_name, "Item"), qty: qty(i.quantity_ordered, i.unit), amount: num(i.total_amount) })),
      })),
      ),
    );

  // 5. Stock transfers.
  jobs.push(
    kind(
      "stock_transfer",
      () =>
        admin
          .from("stock_transfers")
          .select("id, submitted_at, transfer_number, notes, created_at, from_location:locations!stock_transfers_from_location_id_fkey(name), to_location:locations!stock_transfers_to_location_id_fkey(name), initiator:users!stock_transfers_initiated_by_fkey(full_name), stock_transfer_items(item_name, unit, quantity_requested, quantity_sent)")
          .eq("status", "pending_approval")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) => {
          const route = [str(one(r.from_location)?.name as string), str(one(r.to_location)?.name as string)].filter(Boolean).join(" → ");
          return mk("stock_transfer", "Stock transfer", r.id, `${str(r.transfer_number, "Transfer")} — approval needed`, route || "Stock transfer", `/procurement/transfers/${r.id}`, r.created_at, false, undefined, undefined, {
            ...clock(r),
            purpose: join(r.notes),
            requested_by: nameOf(r.initiator),
            facts: fact("From → to", route),
            ...itemLines(r.stock_transfer_items, (i) => ({ name: str(i.item_name, "Item"), qty: qty(i.quantity_requested ?? i.quantity_sent, i.unit) })),
          });
        }),
    ),
  );

  // 6. Landlord electricity bills.
  jobs.push(
    kind(
      "electricity_bill",
      () =>
        admin
          .from("electricity_bills")
          .select("id, submitted_at, landlord_bill_number, landlord_bill_date, landlord_total_amount, bill_month, bill_year, created_at, locations(name), creator:users!electricity_bills_created_by_fkey(full_name)")
          .eq("bill_side", "landlord")
          .eq("status", "draft")
          // A rejected draft waits for its creator, not for an approver.
          .is("rejected_at", null)
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("electricity_bill", "Electricity bill", r.id, `${str(r.landlord_bill_number, "Landlord bill")} — approval needed`, `${str(one(r.locations)?.name as string, "Location")} · ${r.bill_month}/${r.bill_year} · ${inr(r.landlord_total_amount)}`, "/procurement/electricity", r.created_at, false, {
            approve: post(`/api/electricity-bills/${r.id}/approve`),
            reject: { request: post(`/api/electricity-bills/${r.id}/reject`), label: "Reject", reasonKeys: ["reason"], minLength: 1 },
          }, undefined, {
            ...clock(r),
            requested_by: nameOf(r.creator),
            amount: num(r.landlord_total_amount),
            self_explaining: true,
            facts: [...fact("Location", one(r.locations)?.name as string), ...fact("Month", `${r.bill_month}/${r.bill_year}`), ...fact("Bill date", fmtDate(r.landlord_bill_date))],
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
        (rows) => rows.map((r) => mk("deposit_waiver", "Deposit waiver", r.id, `${str(r.proposal_number, "Proposal")} — zero deposit`, `${inr(r.total_amount)}/mo · waiting for the code`, `/proposals/${r.id}`, r.deposit_waiver_requested_at, false, undefined, undefined, {
          someone_waiting: true,
          facts: [...fact("Proposal", str(r.proposal_number)), ...fact("Monthly", `${inr(r.total_amount)}/mo`)],
          warning: "Approving needs the code sent to you, so it opens the proposal.",
        })),
      ),
    );

  // 8. Booking charge waivers. Never select the OTP.
  jobs.push(
    kind(
      "booking_waiver",
      () =>
        admin
          .from("waiver_requests")
          .select("id, booking_id, waiver_amount, waiver_type, note, created_at, bookings(booking_number), requester:users!waiver_requests_requester_id_fkey(full_name)")
          .eq("status", "pending")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("booking_waiver", "Charge waiver", r.id, `Waiver · ${str(one(r.bookings)?.booking_number as string, "booking")}`, `${str(r.waiver_type)} · ${inr(r.waiver_amount)}`, `/bookings/${r.booking_id}`, r.created_at, false, undefined, undefined, {
            never_expires: true,
            purpose: join(r.note),
            requested_by: nameOf(r.requester),
            amount: num(r.waiver_amount),
            someone_waiting: true,
            facts: [...fact("Booking", one(r.bookings)?.booking_number as string), ...fact("Waiver", str(r.waiver_type).replace(/_/g, " "))],
          }),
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
          .select("id, submitted_at, leave_type, days_count, from_date, to_date, reason, created_at, employees(full_name)")
          .eq("status", "pending")
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("leave", "Leave", r.id, `${str(one(r.employees)?.full_name as string, "Employee")} — leave`, `${String(r.leave_type ?? "").toUpperCase()} · ${r.days_count} day(s) from ${str(r.from_date)}`, "/payroll/leaves", r.created_at, false, {
            approve: patch(`/api/payroll/leaves/${r.id}`, { status: "approved" }),
            reject: { request: patch(`/api/payroll/leaves/${r.id}`, { status: "rejected" }), label: "Reject", reasonKeys: ["review_note"], minLength: 0 },
          }, undefined, {
            ...clock(r),
            purpose: join(r.reason),
            requested_by: str(one(r.employees)?.full_name as string) || null,
            self_explaining: true,
            facts: [...fact("Type", String(r.leave_type ?? "").toUpperCase()), ...fact("Dates", `${fmtDate(r.from_date)}${r.to_date && r.to_date !== r.from_date ? ` to ${fmtDate(r.to_date)}` : ""}`), ...fact("Days", String(r.days_count ?? ""))],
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
            .select("id, submitted_at, request_number, amount_requested, purpose, created_by, created_at, creator:users!petty_cash_requests_created_by_fkey(full_name)")
            .eq("status", "pending")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows
            .filter((r) => r.created_by !== user.id)
            .map((r) => mk("petty_request", "Petty cash fund", r.id, `${str(r.request_number, "Request")} — fund request`, inr(r.amount_requested), "/petty-cash?tab=approvals", r.created_at, false, {
              approve: patch(`/api/petty-cash/requests/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/petty-cash/requests/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 1 },
            }, undefined, {
              ...clock(r),
              purpose: join(r.purpose),
              requested_by: nameOf(r.creator),
              amount: num(r.amount_requested),
            })),
      ),
    );

  // 10b. Petty cash slips past the monthly limit — admin, including ones they raised; never their own money.
  if (isAdmin)
    jobs.push(
      kind(
        "petty_slip",
        () =>
          admin
            .from("petty_cash_slips")
            .select("id, slip_number, person_id, person_name, amount, purpose, over_budget_by, created_at, creator:users!petty_cash_slips_created_by_fkey(full_name)")
            .eq("status", "waiting_admin")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows
            .filter((r) => r.person_id !== user.id)
            .map((r) => mk("petty_slip", "Petty cash over limit", r.id, `${str(r.person_name, "Someone")} — past the monthly limit`, inr(r.amount), "/petty-cash?tab=cash-desk", r.created_at, false, {
              approve: patch(`/api/petty-cash/slips/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/petty-cash/slips/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 3 },
            }, undefined, {
              never_expires: true,
              purpose: join(r.purpose),
              requested_by: nameOf(r.creator),
              amount: num(r.amount),
              warning: `${inr(r.over_budget_by)} past this month's petty cash limit`,
            })),
      ),
    );

  // 10c. Petty cash pay-backs past the monthly limit (money someone spent from their own pocket).
  if (isAdmin)
    jobs.push(
      kind(
        "petty_payback",
        () =>
          admin
            .from("petty_cash_slips")
            .select("id, slip_number, person_id, person_name, amount, purpose, created_at, updated_at, lines:petty_cash_slip_lines(amount, status)")
            .eq("payback_approval", "waiting")
            .eq("status", "to_repay")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows
            .filter((r) => r.person_id !== user.id)
            .map((r) => {
              const owed = ((r.lines as { amount: number; status: string }[] | null) ?? [])
                .filter((l) => l.status === "accepted")
                .reduce((t, l) => t + Number(l.amount), 0) - Number(r.amount);
              return mk("petty_payback", "Petty cash pay-back", r.id, `${str(r.person_name, "Someone")} — pay back past the limit`, inr(owed), "/accounting?tab=vendor-payments", r.updated_at, false, {
                approve: patch(`/api/petty-cash/slips/${r.id}`, { action: "approve_payback" }),
                reject: { request: patch(`/api/petty-cash/slips/${r.id}`, { action: "reject_payback" }), label: "Reject", reasonKeys: ["note"], minLength: 3 },
              }, undefined, {
                never_expires: true,
                purpose: join(r.purpose),
                requested_by: str(r.person_name) || null,
                amount: owed,
                warning: "Already spent from their own money; paying it passes this month's petty cash limit",
              });
            }),
      ),
    );

  // 10d. Petty cash box top-ups that Accounts asked for.
  if (isAdmin)
    jobs.push(
      kind(
        "petty_box",
        () =>
          admin
            .from("petty_cash_box_requests")
            .select("id, request_number, amount, reason, created_at, requester:users!petty_cash_box_requests_requested_by_fkey(full_name)")
            .eq("status", "waiting")
            .order("created_at", { ascending: true })
            .limit(20),
        (rows) =>
          rows.map((r) =>
            mk("petty_box", "Petty cash top-up", r.id, `${str(r.request_number, "Request")} — cash for the petty cash box`, inr(r.amount), "/petty-cash?tab=cash-desk", r.created_at, false, {
              approve: patch(`/api/petty-cash/box/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/petty-cash/box/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 3 },
            }, undefined, {
              never_expires: true,
              purpose: join(r.reason),
              requested_by: nameOf(r.requester),
              amount: Number(r.amount),
            }),
          ),
      ),
    );

  // 10e. A cash box count that does not match the records.
  if (isAdmin)
    jobs.push(
      kind(
        "petty_box_count",
        () =>
          admin
            .from("petty_cash_box_counts")
            .select("id, counted, expected, reason, created_at, counted_by, counter:users!petty_cash_box_counts_counted_by_fkey(full_name)")
            .eq("status", "waiting")
            .neq("counted_by", user.id),
        (rows) =>
          rows.map((r) =>
            mk("petty_box", "Cash box count", r.id, `Counted ${inr(r.counted)}, records show ${inr(r.expected)}`, inr(Math.abs(Number(r.counted) - Number(r.expected))), "/petty-cash?tab=cash-desk", r.created_at, false, {
              approve: patch(`/api/petty-cash/box/count/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/petty-cash/box/count/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 3 },
            }, undefined, {
              never_expires: true,
              purpose: join(r.reason),
              requested_by: nameOf(r.counter),
              amount: Math.abs(Number(r.counted) - Number(r.expected)),
            }),
          ),
      ),
    );

  // 11. Petty cash expenses: managers take the first step, admin both. Never your own.
  jobs.push(
    kind(
      "petty_entry",
      () =>
        admin
          .from("petty_cash_entries")
          .select("id, submitted_at, entry_number, amount, description, date, status, submitted_by, created_at, submitter:users!petty_cash_entries_submitted_by_fkey(full_name)")
          .in("status", isAdmin ? ["pending_manager", "pending_admin"] : ["pending_manager"])
          .order("created_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => r.submitted_by !== user.id)
          .map((r) => mk("petty_entry", "Petty cash expense", r.id, `${str(r.entry_number, "Expense")} — approval needed`, inr(r.amount), "/petty-cash?tab=approvals", r.created_at, false, {
            approve: patch(`/api/petty-cash/entries/${r.id}`, { action: "approve" }),
            reject: { request: patch(`/api/petty-cash/entries/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["note"], minLength: 1 },
          }, undefined, {
            ...clock(r),
            purpose: join(r.description),
            requested_by: nameOf(r.submitter),
            amount: num(r.amount),
            facts: [...fact("Spent on", fmtDate(r.date)), ...fact("Step", r.status === "pending_admin" ? "Final approval" : "First approval")],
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
          .select("id, submitted_at, amount_requested, reason, details, requested_at, bookings(booking_number), requester:users!refund_requests_requested_by_fkey(full_name)")
          .eq("status", "pending_approval")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("refund", "Cancellation refund", r.id, `Refund · ${str(one(r.bookings)?.booking_number as string, "booking")}`, inr(r.amount_requested), "/billing?tab=refunds", r.requested_at, false, {
            approve: patch(`/api/refund-requests/${r.id}/approve`),
            reject: { request: patch(`/api/refund-requests/${r.id}/reject`), label: "Reject", reasonKeys: ["rejected_reason"], minLength: 1 },
          }, undefined, {
            ...clock(r),
            purpose: join(str(r.reason).replace(/_/g, " "), r.details),
            requested_by: nameOf(r.requester),
            amount: num(r.amount_requested),
            someone_waiting: true,
            facts: fact("Booking", one(r.bookings)?.booking_number as string),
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
            .select("id, submitted_at, amount, reason, requested_by, requested_at, bank_account_name, proposals(proposal_number), requester:users!proposal_deposit_refunds_requested_by_fkey(full_name)")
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
            }, undefined, {
              ...clock(r),
              purpose: join(r.reason),
              requested_by: nameOf(r.requester),
              amount: num(r.amount),
              someone_waiting: true,
              facts: [...fact("Proposal", one(r.proposals)?.proposal_number as string), ...fact("Paid to", r.bank_account_name)],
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
            .select("id, submitted_at, refund_amount, transfer_amount, deposit_amount, charges_total, bank_account_name, cleared_by, cleared_at, created_at, contracts(contract_number), clearer:users!exit_settlements_cleared_by_fkey(full_name)")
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
            }, undefined, {
              ...clock(r),
              requested_by: nameOf(r.clearer),
              amount: num(r.refund_amount),
              someone_waiting: true,
              self_explaining: true,
              facts: [
                ...fact("Contract", one(r.contracts)?.contract_number as string),
                ...fact("Deposit", r.deposit_amount != null ? inr(r.deposit_amount) : ""),
                ...fact("Charges", r.charges_total != null ? inr(r.charges_total) : ""),
                ...fact("Refund to", r.bank_account_name),
              ],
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
            mk("exit_claims", "Exit claims", r.id, `Verify exit claims · ${str(one(r.contracts)?.contract_number as string, "contract")}`, "Check each damage claim and its amount", `/contracts/${r.contract_id}/exit#exit-verify`, r.claims_submitted_at, false, undefined, undefined, {
              someone_waiting: true,
              facts: fact("Contract", one(r.contracts)?.contract_number as string),
            }),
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
          .select("id, submitted_at, contract_id, amount, notes, requested_by, requested_at, contracts!deposit_adjustments_contract_id_fkey(contract_number), requester:users!deposit_adjustments_requested_by_fkey(full_name)")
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
            }, undefined, {
              ...clock(r),
              purpose: join(r.notes),
              requested_by: nameOf(r.requester),
              amount: num(r.amount),
              someone_waiting: true,
              facts: fact("Contract", one(r.contracts)?.contract_number as string),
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
          .select("id, submitted_at, contract_id, moratorium_month, reason, requested_at, contracts(contract_number), requester:users!contract_billing_moratoriums_requested_by_fkey(full_name)")
          .eq("status", "pending")
          .order("requested_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows.map((r) =>
          mk("moratorium", "Billing moratorium", r.id, `Moratorium · ${str(one(r.contracts)?.contract_number as string, "contract")}`, str(r.moratorium_month), `/contracts/${r.contract_id}`, r.requested_at, false, {
            approve: patch(`/api/contracts/${r.contract_id}/moratoriums/${r.id}`, { action: "approve" }),
            reject: { request: patch(`/api/contracts/${r.contract_id}/moratoriums/${r.id}`, { action: "reject" }), label: "Reject", reasonKeys: ["authorization_note"], minLength: 0 },
          }, undefined, {
            ...clock(r),
            purpose: join(r.reason),
            requested_by: nameOf(r.requester),
            someone_waiting: true,
            facts: [...fact("Contract", one(r.contracts)?.contract_number as string), ...fact("Skip billing for", str(r.moratorium_month))],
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
          .select("id, submitted_at, contract_id, addendum_number, purpose, reason, created_by, created_at, contracts(contract_number), creator:users!contract_addenda_created_by_fkey(full_name)")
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
            }, undefined, {
              ...clock(r),
              purpose: join(str(r.purpose).replace(/_/g, " "), r.reason),
              requested_by: nameOf(r.creator),
              someone_waiting: true,
              facts: [...fact("Contract", one(r.contracts)?.contract_number as string), ...fact("Addendum", r.addendum_number != null ? `No. ${r.addendum_number}` : "")],
            }),
          ),
    ),
  );

  // 17b. VO case addenda (change of name / entity type). A sales rep may approve these, so they get this kind and nothing else.
  jobs.push(
    kind(
      "case_addendum",
      () =>
        admin
          .from("case_addenda")
          .select("id, case_id, addendum_number, params, reason, fee_amount, created_by, created_at, updated_at, cases(case_number, client_name, client_company_name), creator:users!case_addenda_created_by_fkey(full_name)")
          .eq("status", "pending_approval")
          .order("updated_at", { ascending: true })
          .limit(100),
      (rows) =>
        rows
          .filter((r) => canApproveCaseAddendum(role) && !approvalBlockedReason({ id: user.id, role }, str(r.created_by) || null))
          .map((r) => {
            const kase = one(r.cases);
            const caseNumber = str(kase?.case_number as string, "case");
            const params = (r.params ?? {}) as { kind?: string; newName?: string };
            const what = params.kind === "new_entity" ? "VO entity change" : "VO name change";
            const fee = Number(r.fee_amount ?? 0);
            return mk("case_addendum", what, r.id, `${what} · ${caseNumber}`, `Addendum ${r.addendum_number ?? ""} · to ${str(params.newName, "new name")}`, `/cases/${r.case_id}`, r.updated_at ?? r.created_at, false, {
              approve: patch(`/api/cases/${r.case_id}/addenda/${r.id}`, { action: "approve" }),
              reject: { request: patch(`/api/cases/${r.case_id}/addenda/${r.id}`, { action: "send_back" }), label: "Send back", reasonKeys: ["note"], minLength: 5 },
            }, undefined, {
              purpose: join(`From ${str(kase?.client_company_name as string) || str(kase?.client_name as string, "the current name")} to ${str(params.newName, "the new name")}`, r.reason),
              requested_by: nameOf(r.creator),
              someone_waiting: true,
              facts: [...fact("Case", caseAddendumReference(caseNumber, Number(r.addendum_number ?? 0))), ...fact("Name change fee", fee > 0 ? `${inr(fee)} before GST` : "No fee")],
            });
          }),
    ),
  );

  // 18. Special clauses (contracts and cases).
  jobs.push(
    kind(
      "special_clause",
      () =>
        admin
          .from("special_clauses")
          .select("id, contract_id, case_id, intent, reason, submitted_at, contracts!special_clauses_contract_id_fkey(contract_number), cases!special_clauses_case_id_fkey(case_number), submitter:users!special_clauses_submitted_by_fkey(full_name)")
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
          }, undefined, {
            purpose: join(r.intent, r.reason),
            requested_by: nameOf(r.submitter),
            someone_waiting: true,
            facts: fact(onCase ? "Case" : "Contract", ref),
          });
        }),
    ),
  );

  // 19. Landlord rent payments — admin. Held ones are paused, not waiting for
  // approval, so they stay on the lease page (Lift hold brings them back here).
  if (isAdmin)
    jobs.push(
      kind(
        "rent_payment",
        () =>
          admin
            .from("lease_payments")
            .select("id, submitted_at, lease_id, payment_month, due_date, gross_rent_amount, tds_amount, notes, created_at, property_leases(lease_number, landlords(name), locations(name))")
            .eq("status", "pending")
            .order("created_at", { ascending: true })
            .limit(100),
        (rows) =>
          rows.map((r) =>
            mk("rent_payment", "Rent payment", r.id, `Rent · ${str(one(r.property_leases)?.lease_number as string, "lease")}`, `${str(r.payment_month)} · ${inr(r.gross_rent_amount)}`, `/rent-management/leases/${r.lease_id}`, r.created_at, false, {
              approve: post(`/api/rent-management/leases/${r.lease_id}/payments/${r.id}/approve`),
              // Rent has no reject: what the lease owes can only be paused.
              reject: { request: post(`/api/rent-management/leases/${r.lease_id}/payments/${r.id}/hold`), label: "Put on hold", reasonKeys: ["reason"], minLength: 1 },
            }, undefined, {
              ...clock(r),
              purpose: join(r.notes),
              amount: num(r.gross_rent_amount),
              due_date: dateOnly(r.due_date),
              someone_waiting: true,
              self_explaining: true,
              facts: [
                ...fact("Landlord", one(one(r.property_leases)?.landlords)?.name as string),
                ...fact("Centre", one(one(r.property_leases)?.locations)?.name as string),
                ...fact("Month", str(r.payment_month)),
                ...fact("TDS", num(r.tds_amount) ? inr(r.tds_amount) : ""),
              ],
            }),
          ),
      ),
    );

  // 19b. Rent on hold — shown apart, for reference; Lift hold returns it to the list
  // above, Cancel dismisses the month for good (it can be added again on the lease page).
  if (isAdmin)
    jobs.push(
      (async () => {
        const { data, error } = await admin
          .from("lease_payments")
          .select("id, submitted_at, lease_id, payment_month, due_date, gross_rent_amount, on_hold_reason, created_at, property_leases(lease_number, landlords(name), locations(name))")
          .eq("status", "on_hold")
          .order("due_date", { ascending: true })
          .limit(100);
        if (error) {
          failed.push("rent_on_hold");
          console.error("[waiting-for-me] rent_on_hold failed", error.message);
          return;
        }
        for (const r of (data as Row[]) ?? []) {
          onHold.push(
            mk("rent_payment", "Rent payment", r.id, `Rent · ${str(one(r.property_leases)?.lease_number as string, "lease")}`, `${str(r.payment_month)} · ${inr(r.gross_rent_amount)}`, `/rent-management/leases/${r.lease_id}`, r.created_at, false, undefined, undefined, {
              ...clock(r),
              purpose: join(r.on_hold_reason),
              amount: num(r.gross_rent_amount),
              due_date: dateOnly(r.due_date),
              facts: [
                ...fact("Landlord", one(one(r.property_leases)?.landlords)?.name as string),
                ...fact("Centre", one(one(r.property_leases)?.locations)?.name as string),
                ...fact("Month", str(r.payment_month)),
              ],
              lift_hold: post(`/api/rent-management/leases/${r.lease_id}/payments/${r.id}/lift-hold`),
              cancel: post(`/api/rent-management/leases/${r.lease_id}/payments/${r.id}/cancel`),
            }),
          );
        }
      })(),
    );

  const [pins] = await Promise.all([loadApprovalPins(admin), ...jobs]);

  items.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  return { items: items.map((i) => withExpiry(i, pins)), failed_kinds: failed, on_hold: onHold.map((i) => withExpiry(i, pins)) };
}
