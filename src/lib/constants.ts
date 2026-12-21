export const APP_NAME = "TWV CRM";

/**
 * TDS sections applicable to payments received FROM clients (TDS on our income).
 * Intentionally simpler than the payables-side sub-codes (194I_a/b, 194J_a/b)
 * — for client deductions the sub-distinction isn't needed on the receipt.
 */
export const TDS_CLIENT_SECTIONS: { code: string; label: string; description: string }[] = [
  { code: "194C",  label: "194C",  description: "Contractor" },
  { code: "194I",  label: "194I",  description: "Rent" },
  { code: "194J",  label: "194J",  description: "Professional Fees" },
  { code: "194H",  label: "194H",  description: "Commission" },
];

// ─── Vendor bill partial approval / partial payment reasons ──────────────────
// Used in /procurement/bills/[id] (admin partial approval dialog) and
// /accounting/vendor-payments/[id] (partial payment dialog) to force a
// structured reason when the amount is less than what would otherwise apply.

export const PARTIAL_APPROVAL_REASONS = [
  { code: "pending_delivery",   label: "Pending delivery / receipt verification" },
  { code: "qc_hold",            label: "Quality / acceptance pending" },
  { code: "invoice_discrepancy",label: "Invoice discrepancy with PO / GRN" },
  { code: "retention",          label: "Retention / hold-back per contract" },
  { code: "advance_adjustment", label: "Adjust against advance paid" },
  { code: "other",              label: "Other (see note)" },
] as const;

export const PARTIAL_APPROVAL_REASON_LABELS: Record<string, string> =
  PARTIAL_APPROVAL_REASONS.reduce((acc, r) => ({ ...acc, [r.code]: r.label }), {});

export const PARTIAL_PAYMENT_REASONS = [
  { code: "cashflow_hold",      label: "Cashflow — paying balance later" },
  { code: "retention",          label: "Retention / hold-back per contract" },
  { code: "dispute_pending",    label: "Dispute / shortfall under discussion" },
  { code: "awaiting_docs",      label: "Awaiting supporting documents" },
  { code: "tds_adjustment",     label: "TDS / statutory adjustment" },
  { code: "advance_adjustment", label: "Adjust against advance paid" },
  { code: "other",              label: "Other (see note)" },
] as const;

export const PARTIAL_PAYMENT_REASON_LABELS: Record<string, string> =
  PARTIAL_PAYMENT_REASONS.reduce((acc, r) => ({ ...acc, [r.code]: r.label }), {});

export const LOST_REASONS = [
  "budget",
  "timing",
  "competitor",
  "no_response",
  "requirements_not_met",
  "location",
  "other",
] as const;

export const LOST_REASON_LABELS: Record<string, string> = {
  budget: "Budget constraints",
  timing: "Not ready / timing",
  competitor: "Went with a competitor",
  no_response: "No response / ghosted",
  requirements_not_met: "Requirements not met",
  location: "Location not suitable",
  other: "Other",
};

export const LEAD_STATUSES = [
  "new",
  "contacted",
  "tour_scheduled",
  "tour_completed",
  "proposal_sent",
  "negotiating",
  "won",
  "lost",
  "junk",
] as const;

/**
 * Statuses that can only be set by system actions (logging a tour,
 * creating a proposal, activating a contract). These are removed from
 * the manual edit form so the CRM stays honest.
 */
export const SYSTEM_LEAD_STATUSES = [
  "tour_scheduled",
  "tour_completed",
  "proposal_sent",
  "won",
] as const;

/**
 * Statuses a sales rep can set manually in the lead edit form.
 * "junk" marks leads that are spam, duplicates, or have invalid contact
 * details — they are captured for tracking but hidden from the active pipeline.
 */
export const MANUAL_LEAD_STATUSES = [
  "new",
  "contacted",
  "negotiating",
  "lost",
  "junk",
] as const;

export const LEAD_STATUS_LABELS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  tour_scheduled: "Tour Scheduled",
  tour_completed: "Tour Completed",
  proposal_sent: "Proposal Sent",
  negotiating: "Negotiating",
  won: "Won",
  lost: "Lost",
  junk: "Junk",
};

export const LEAD_STATUS_COLORS: Record<string, string> = {
  new: "bg-gray-100 text-gray-800",
  contacted: "bg-blue-100 text-blue-800",
  tour_scheduled: "bg-purple-100 text-purple-800",
  tour_completed: "bg-indigo-100 text-indigo-800",
  proposal_sent: "bg-yellow-100 text-yellow-800",
  negotiating: "bg-orange-100 text-orange-800",
  won: "bg-green-100 text-green-800",
  lost: "bg-red-100 text-red-800",
  junk: "bg-zinc-100 text-zinc-500",
};

export const LEAD_SOURCES = [
  "meta_ads",
  "google_ads",
  "direct_walkin",
  "whatsapp",
  "website",
  "inbound_call",
  "referral",
  "cold_call",
  "aggregator",
] as const;

export const LEAD_SOURCE_LABELS: Record<string, string> = {
  meta_ads: "Meta Ads",
  google_ads: "Google Ads",
  direct_walkin: "Direct/Walk-in",
  whatsapp: "WhatsApp",
  website: "Website",
  inbound_call: "Inbound call",
  referral: "Referral",
  cold_call: "Cold Call",
  aggregator: "Aggregator",
};

export const WORKSPACE_TYPES = [
  "hot_desk",
  "dedicated_desk",
  "private_office",
  "meeting_room",
  "conference_room",
  "virtual_office",
  "managed",
  "enterprise",
] as const;

export const WORKSPACE_TYPE_LABELS: Record<string, string> = {
  hot_desk: "Hot Desk",
  dedicated_desk: "Dedicated Desk",
  private_office: "Private Office/Cabin",
  meeting_room: "Meeting Room",
  conference_room: "Conference Room",
  virtual_office: "Virtual Office",
  managed: "Managed",
  enterprise: "Enterprise",
};

/** Things a caller asks for beyond the desk itself; kept on the lead so a proposal can price them. */
export const LEAD_EXTRAS = ["parking", "access_24x7", "gst_invoice", "meeting_room_hours", "pantry"] as const;

export const LEAD_EXTRA_LABELS: Record<string, string> = {
  parking: "Parking",
  access_24x7: "24x7 access",
  gst_invoice: "GST invoice",
  meeting_room_hours: "Meeting room hours",
  pantry: "Pantry",
};

export const ACTIVITY_TYPES = ["call", "meeting", "note", "email", "tour"] as const;

export const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  call: "Call",
  meeting: "Meeting",
  note: "Note",
  email: "Email",
  tour: "Tour",
};

export const CALL_OUTCOMES = [
  "connected",
  "no_answer",
  "voicemail",
  "busy",
  "wrong_number",
  "callback_scheduled",
] as const;

export const CALL_OUTCOME_LABELS: Record<string, string> = {
  connected: "Connected",
  no_answer: "No Answer",
  voicemail: "Voicemail",
  busy: "Busy",
  wrong_number: "Wrong Number",
  callback_scheduled: "Callback Scheduled",
};

export const TASK_STATUSES = ["todo", "in_progress", "done"] as const;

export const TASK_STATUS_LABELS: Record<string, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  done: "Done",
};

export const TASK_STATUS_COLORS: Record<string, string> = {
  todo: "bg-gray-100 text-gray-800",
  in_progress: "bg-blue-100 text-blue-800",
  done: "bg-green-100 text-green-800",
};

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

export const TASK_PRIORITY_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

export const TASK_PRIORITY_COLORS: Record<string, string> = {
  low: "bg-gray-100 text-gray-600",
  medium: "bg-blue-100 text-blue-700",
  high: "bg-orange-100 text-orange-700",
  urgent: "bg-red-100 text-red-700",
};

export const PROPOSAL_STATUSES = [
  "draft",
  "sent",
  "viewed",
  "accepted",
  "rejected",
  "expired",
  "superseded",
  "withdrawn",
] as const;

export const PROPOSAL_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Sent",
  viewed: "Viewed",
  accepted: "Accepted",
  rejected: "Rejected",
  expired: "Expired",
  superseded: "Superseded",
  withdrawn: "Withdrawn",
};

export const PROPOSAL_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  sent: "bg-blue-100 text-blue-800",
  viewed: "bg-purple-100 text-purple-800",
  accepted: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  expired: "bg-orange-100 text-orange-800",
  superseded: "bg-slate-100 text-slate-600",
  withdrawn: "bg-zinc-200 text-zinc-700",
};

// Content edits (line items, pricing, terms) are only allowed in these
// statuses — enforced server-side in PATCH /api/proposals/[id]; mirrored
// here so the Edit action only renders where it will actually be accepted.
// Once a proposal is sent its terms are locked: changes go through
// POST /api/proposals/[id]/revise (PROPOSAL_REVISABLE_STATUSES).
export const PROPOSAL_EDITABLE_STATUSES = ["draft", "rejected"] as const;
export const PROPOSAL_REVISABLE_STATUSES = ["sent", "viewed"] as const;

export const INVOICE_STATUSES = ["draft", "sent", "paid", "overdue", "cancelled"] as const;

export const INVOICE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Sent",
  paid: "Paid",
  overdue: "Overdue",
  cancelled: "Cancelled",
};

// ==========================================
// Payment Recording Permission
// ==========================================
// Who may record money as received — against a billing statement, a security
// deposit, a deposit top-up or an ad-hoc invoice.
//
// Deliberately narrower than the roles that can *see* receivables. Recording
// a payment moves the ledger, and everyone else now has "Report paid"
// instead: they tell accounts what the customer told them, and accounts
// confirm it against the bank. One team owns the bank statement, so one team
// records against it.
//
// `manager` was removed when reporting shipped. It had recorded exactly one
// payment in the system's history, a ₹5 test, so nothing real depended on it.
// Managers keep everything else — finalising and sending invoices, voiding,
// approving deposit adjustments.
//
// NOT the same list as the roles that record *booking* payments at the front
// desk (see src/components/bookings/record-payment-dialog.tsx) — taking
// money for a booking is a floor-manager job and is untouched by this.
// Razorpay rejects expire_by more than six calendar months after creation (the
// shortest span of six months is 181 days). 180 days leaves a safe margin, so
// this is the longest validity we can request.
export const RAZORPAY_MAX_LINK_VALIDITY_SECONDS = 180 * 24 * 60 * 60;

export const PAYMENT_RECORDING_ROLES = ["admin", "accounts"] as const;

export function canRecordPayments(role: string | null | undefined): boolean {
  return !!role && (PAYMENT_RECORDING_ROLES as readonly string[]).includes(role);
}

// Roles allowed to mark a booking as a "substitute allocation" — i.e. attribute
// a booking's hour-based quota consumption to a different contract_facilities
// row than the one auto-matched by room name (see bookings/route.ts and
// maybePostPooledUsageCharge in bookings/[id]/route.ts). This directly moves
// money against a customer's billed quota, so it's kept to the roles who
// actually run day-to-day bookings and are accountable for them — not every
// role that can create a booking at all.
export const BOOKING_FACILITY_OVERRIDE_ROLES = ["admin", "manager", "floor_manager"] as const;

export function canOverrideBookingFacility(role: string | null | undefined): boolean {
  return !!role && (BOOKING_FACILITY_OVERRIDE_ROLES as readonly string[]).includes(role);
}

export const USER_ROLES = ["admin", "manager", "sales_rep", "floor_manager", "accounts", "fms", "office_admin", "coordinator"] as const;

export const USER_ROLE_LABELS: Record<string, string> = {
  admin: "Admin",
  manager: "Manager",
  sales_rep: "Sales Rep",
  floor_manager: "Floor Incharge",
  accounts: "Accounts",
  fms: "Facility Manager",
  office_admin: "Office Administrator",
  coordinator: "Coordinator",
  it_team: "IT Team",
  it_manager: "IT Manager",
  it_technician: "IT Technician",
  viewer: "Management Viewer",
  enquiry_viewer: "Enquiry Log Viewer",
};

export const RATINGS = ["none", "hot", "warm", "cold"] as const;

export const RATING_LABELS: Record<string, string> = {
  none: "None",
  hot: "Hot",
  warm: "Warm",
  cold: "Cold",
};

export const LEAD_SCORES = [0, 25, 50, 75, 100] as const;

export const LEAD_SCORE_LABELS: Record<number, string> = {
  0: "Not Scored",
  25: "Cold — Low interest / early stage",
  50: "Warm — Some interest shown",
  75: "Hot — Strong interest, likely to convert",
  100: "Very Hot — Ready to close",
};

export const LEAD_SCORE_SHORT_LABELS: Record<number, string> = {
  0: "Not Scored",
  25: "Cold",
  50: "Warm",
  75: "Hot",
  100: "Very Hot",
};

// ==========================================
// Contract Constants
// ==========================================
export const CONTRACT_STATUSES = [
  "draft",
  "sent",
  "viewed",
  "accepted",
  "rejected",
  "active",
  "renewal_in_progress",
  "renewed",
  "expired",
  "terminated",
] as const;

export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

// Contracts in these statuses are "locked": only admin (or admin+manager, depending
// on the resource) may edit *service* quotas once locked. Mirrors the API gate in
// /api/contracts/[id]/quotas. Facilities (/api/contracts/[id]/facilities) are NOT
// gated by this — any CONTRACT_QUOTA_ROLES member may add/edit/delete a facility
// regardless of contract status, including after activation.
export const CONTRACT_QUOTA_LOCKED_STATUSES: readonly ContractStatus[] = [
  "active",
  "renewal_in_progress",
  "renewed",
  "terminated",
  "expired",
];

// A contract mid-renewal (`renewal_in_progress`) is still the customer's live
// contract — the parent isn't superseded until the renewal draft is actually
// activated (status → `renewed`). Any check that gates a customer-facing
// operation on "is this contract active" should use this helper instead of
// `status === "active"`, so bookings, vouchers, usage charges, etc. keep
// working through a renewal until the contract's own end_date passes.
export function isContractOperational(contract: { status: string; end_date: string }): boolean {
  if (contract.status === "active") return true;
  if (contract.status === "renewal_in_progress") {
    const today = new Date().toISOString().split("T")[0];
    return contract.end_date >= today;
  }
  return false;
}

// Status filter value for list endpoints (search_contracts RPC / GET /api/contracts)
// that want "usable" contracts rather than strictly `active` ones. The server
// still applies the end_date guard for renewal_in_progress rows.
export const CONTRACT_OPERATIONAL_STATUS_PARAM = "active,renewal_in_progress";

// Roles that may ever edit contract quotas/facilities.
// On locked contracts (active+): service quotas restrict to admin (delete) or
// admin+manager (add/edit); facilities have no such restriction — all four
// roles may add/edit/delete facilities at any contract status.
export const CONTRACT_QUOTA_ROLES = ["admin", "manager", "sales_rep", "accounts"] as const;
export type ContractQuotaRole = (typeof CONTRACT_QUOTA_ROLES)[number];

export const CONTRACT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Sent",
  viewed: "Viewed",
  accepted: "Accepted",
  rejected: "Rejected",
  active: "Active",
  renewal_in_progress: "Renewal in Progress",
  renewed: "Renewed",
  expired: "Expired",
  terminated: "Terminated",
  // Display-only: never a stored status. See contractDisplayStatus().
  withdrawn: "Withdrawn",
};

export const CONTRACT_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  sent: "bg-blue-100 text-blue-800",
  viewed: "bg-purple-100 text-purple-800",
  accepted: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  active: "bg-emerald-100 text-emerald-800",
  renewal_in_progress: "bg-amber-100 text-amber-800",
  renewed: "bg-blue-100 text-blue-800",
  expired: "bg-orange-100 text-orange-800",
  terminated: "bg-red-100 text-red-800",
  withdrawn: "bg-gray-100 text-gray-700",
};

/**
 * The status to *show* for a contract. Withdrawing a contract that never
 * activated is stored as `terminated` (so every existing terminal-state rule
 * keeps working), but it was never a live contract — label it "Withdrawn".
 * Use this for labels/badges only; never to branch business logic.
 */
export function contractDisplayStatus(c: { status: string; activated_at?: string | null }): string {
  return c.status === "terminated" && !c.activated_at ? "withdrawn" : c.status;
}

// Valid status transitions for the contract state machine.
// Mirrors the CASE_STATUS_TRANSITIONS pattern. Used by the PATCH
// handler to prevent invalid jumps (e.g. terminated → active).
// The renew endpoint sets renewal_in_progress directly (not via PATCH),
// so active→renewal_in_progress is allowed but guarded by the renew API.
/**
 * Contract lifecycle state machine.
 *
 * Forward-only: Draft → Sent → Viewed → Accepted → Active → terminal.
 * No backward transitions allowed (e.g. active → draft) to prevent
 * accidental reactivation that would trigger billing generation.
 *
 * Special paths:
 *   - `rejected` can only be reached from sent/viewed/accepted;
 *     a rejected contract can be cloned into a new draft.
 *   - `draft → active` is intentionally removed — contracts must go
 *     through sent → viewed/accepted first to ensure the customer
 *     has seen and agreed to the terms.
 *   - `draft → accepted` exists only for a draft that already has a signed
 *     agreement attached (e.g. uploaded off-band before Send/View/Accept was
 *     ever walked through) — the PATCH handler further restricts this one to
 *     admin/manager and requires signed_document_id to already be set. It's
 *     not a general shortcut around the send/view steps.
 */
// A contract that never reached activation can be "withdrawn" — stored as
// `terminated`, but opened up to sales reps too, since abandoned and superseded
// drafts otherwise sit in the list forever with no way to close them.
export const CONTRACT_PRE_ACTIVATION_STATUSES: readonly ContractStatus[] = ["draft", "sent", "viewed", "accepted"];
export const CONTRACT_WITHDRAW_ROLES = ["admin", "manager", "sales_rep"] as const;

export function canWithdrawContract(
  contract: { status: string; is_renewal?: boolean | null },
  role: string | null | undefined,
): boolean {
  return (
    (CONTRACT_PRE_ACTIVATION_STATUSES as readonly string[]).includes(contract.status) &&
    // A renewal draft is closed via Cancel Renewal on its parent, which also
    // restores the parent from renewal_in_progress back to active.
    !contract.is_renewal &&
    !!role && (CONTRACT_WITHDRAW_ROLES as readonly string[]).includes(role)
  );
}

export const CONTRACT_STATUS_TRANSITIONS: Record<string, string[]> = {
  draft:                 ["sent", "accepted", "terminated"],
  sent:                  ["viewed", "accepted", "rejected", "terminated"],
  viewed:                ["accepted", "rejected", "terminated"],
  accepted:              ["active", "rejected", "terminated"],
  rejected:              [],           // terminal — clone to new draft instead
  active:                ["renewal_in_progress", "expired", "terminated"],
  renewal_in_progress:   ["renewed", "active", "terminated"],
  renewed:               [],           // terminal — source contract
  expired:               ["renewal_in_progress", "terminated"],
  terminated:            [],           // terminal
};

export const BILLING_CYCLES = [
  "monthly",
  "quarterly",
  "half_yearly",
  "yearly",
] as const;

export const BILLING_CYCLE_LABELS: Record<string, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  half_yearly: "Half-Yearly",
  yearly: "Yearly",
};

export const BILLING_CYCLE_MONTHS: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
};

// ==========================================
// Voucher Constants
// ==========================================
export const VOUCHER_STATUSES = [
  "available",
  "issued",
  "expired",
  "revoked",
] as const;

export const VOUCHER_STATUS_LABELS: Record<string, string> = {
  available: "Available",
  issued: "Issued",
  expired: "Expired",
  revoked: "Revoked",
};

export const VOUCHER_STATUS_COLORS: Record<string, string> = {
  available: "bg-green-100 text-green-800",
  issued: "bg-blue-100 text-blue-800",
  expired: "bg-orange-100 text-orange-800",
  revoked: "bg-red-100 text-red-800",
};

export const VOUCHER_VALIDITY_OPTIONS = [0.125, 1, 7, 30, 60, 90, 180, 365] as const;

export const VOUCHER_VALIDITY_LABELS: Record<number, string> = {
  0.125: "3 Hours",
  1: "1 Day",
  7: "7 Days",
  30: "30 Days",
  60: "60 Days",
  90: "90 Days",
  180: "180 Days",
  365: "365 Days",
};

export const VOUCHER_LOW_STOCK_THRESHOLD = 10;

// ==========================================
// OTP Configuration
// ==========================================
export const OTP_EXPIRY_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
// Max NEW OTP requests (each notifies every admin + manager) one user may make per window.
export const OTP_REQUEST_LIMIT = 5;
export const OTP_REQUEST_WINDOW_MINUTES = 30;

// ==========================================
// Usage Charge Constants
// ==========================================
export const USAGE_CHARGE_STATUSES = ["pending", "billed", "waived"] as const;

export const USAGE_CHARGE_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  billed: "Billed",
  waived: "Waived",
};

export const USAGE_CHARGE_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  billed: "bg-green-100 text-green-800",
  waived: "bg-gray-100 text-gray-800",
};

// ==========================================
// Billing Statement Constants
// ==========================================
export const BILLING_STATEMENT_STATUSES = [
  "draft",
  "finalized",
  "exported",
] as const;

// voided and discarded are terminal states reached through the void/discard
// routes rather than the normal progression, so they are not offered as
// choices in BILLING_STATEMENT_STATUSES — but rows in those states still need
// a badge wherever an unfiltered list surfaces them.
export const BILLING_STATEMENT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  finalized: "Finalized",
  exported: "Exported",
  voided: "Voided",
  discarded: "Discarded",
};

export const BILLING_STATEMENT_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  finalized: "bg-blue-100 text-blue-800",
  exported: "bg-green-100 text-green-800",
  voided: "bg-red-100 text-red-800",
  discarded: "bg-gray-100 text-gray-500 line-through",
};

// ==========================================
// Default Terms & Conditions
// ==========================================
// Deposit, term/lock-in and notice period lines are deliberately absent — they
// are generated from the proposal's own fields (src/lib/proposal-terms.ts) so
// the printed terms can never disagree with what was selected.
export const DEFAULT_PROPOSAL_TERMS = `• Taxes as applicable
• Advance monthly rent payable on or before 5th of every month
• Center timing Monday - Saturday 9AM to 7PM
• This proposal is valid upto 10 days only from the date of issue.`;

// ==========================================
// Company Bank Details
// ==========================================
export const COMPANY_BANK_DETAILS = {
  accountName: "Sree Design Infrastructure Private Limited",
  accountNumber: "000905000140",
  ifscCode: "ICIC0000009",
  bank: "ICICI Bank Ltd",
  branch: "Nungambakkam",
};

export const DOCUMENT_CATEGORIES = [
  "contract",
  "identity",
  "proposal",
  "invoice",
  "general",
] as const;

export const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

// ==========================================
// Booking Constants
// ==========================================
export const BOOKING_STATUSES = [
  "confirmed",
  "checked_in",
  "checked_out",
  "cancelled",
  "no_show",
] as const;

export const BOOKING_STATUS_LABELS: Record<string, string> = {
  confirmed: "Confirmed",
  checked_in: "Checked In",
  checked_out: "Checked Out",
  cancelled: "Cancelled",
  no_show: "No Show",
};

export const BOOKING_STATUS_COLORS: Record<string, string> = {
  confirmed: "bg-blue-100 text-blue-800",
  checked_in: "bg-green-100 text-green-800",
  checked_out: "bg-gray-100 text-gray-800",
  cancelled: "bg-red-100 text-red-800",
  no_show: "bg-orange-100 text-orange-800",
};

// Cancellation reason picklist — locked taxonomy. The "suspected_fake_
// booking" value triggers an auto-prefilled danger-severity caution on
// the lead so future staff get a loud warning. "other" requires staff
// to fill the details field.
export const BOOKING_CANCELLATION_REASONS = [
  "customer_requested",
  "no_show",
  "overbooking_error",
  "suspected_fake_booking",
  "centre_operational_issue",
  "other",
] as const;

export const BOOKING_CANCELLATION_REASON_LABELS: Record<string, string> = {
  customer_requested:        "Customer requested",
  no_show:                   "No-show / didn't arrive",
  overbooking_error:         "Overbooking error",
  suspected_fake_booking:    "Suspected fake booking",
  centre_operational_issue:  "Centre operational issue",
  other:                     "Other (please specify)",
};

// Lead caution severity — drives the colour and the new-booking gate.
// danger requires explicit acknowledgement before staff can proceed.
export const LEAD_CAUTION_SEVERITY_LABELS: Record<string, string> = {
  info:    "Info",
  warning: "Warning",
  danger:  "Danger",
};

export const LEAD_CAUTION_SEVERITY_COLORS: Record<string, string> = {
  info:    "bg-slate-100 text-slate-700 border-slate-300",
  warning: "bg-amber-50 text-amber-800 border-amber-300",
  danger:  "bg-red-50 text-red-800 border-red-400",
};

// Refund request reason picklist — used by the cancel dialog when
// payment was collected and the cancellation qualifies for refund.
export const REFUND_REQUEST_REASON_LABELS: Record<string, string> = {
  centre_at_fault:       "Centre at fault",
  within_policy_window:  "Cancelled within policy window",
  goodwill:              "Goodwill gesture",
  other:                 "Other (please specify)",
};

export const REFUND_REQUEST_STATUS_LABELS: Record<string, string> = {
  pending_approval:  "Pending approval",
  approved:          "Approved — awaiting refund",
  rejected:          "Rejected",
  processed:         "Refund processed",
};

export const REFUND_REQUEST_STATUS_COLORS: Record<string, string> = {
  pending_approval:  "bg-amber-100 text-amber-800",
  approved:          "bg-blue-100 text-blue-800",
  rejected:          "bg-red-100 text-red-800",
  processed:         "bg-green-100 text-green-800",
};

// Complimentary booking reasons — locked picklist used both at booking
// creation (when total = 0) and the post-hoc "Mark as Complimentary"
// action. Captures intent for finance / management analytics.
export const BOOKING_COMPLIMENTARY_REASONS = [
  "manager_goodwill",
  "aggregator_demo",
  "staff_use",
  "event_partnership",
  "other",
] as const;

export const BOOKING_COMPLIMENTARY_REASON_LABELS: Record<string, string> = {
  manager_goodwill:   "Manager goodwill (VIP / disgruntled customer / influencer)",
  aggregator_demo:    "Aggregator demo / evaluation slot",
  staff_use:          "Staff use (training / internal trial)",
  event_partnership:  "Event partnership / sponsorship",
  other:              "Other (please specify)",
};

export const BOOKING_CUSTOMER_TYPES = [
  "contract_holder",
  "walk_in",
  "guest",
] as const;

export const BOOKING_CUSTOMER_TYPE_LABELS: Record<string, string> = {
  contract_holder: "Contract Holder",
  walk_in: "Walk-in",
  guest: "Guest",
};

export const BOOKING_CUSTOMER_TYPE_COLORS: Record<string, string> = {
  contract_holder: "bg-emerald-100 text-emerald-800",
  walk_in: "bg-purple-100 text-purple-800",
  guest: "bg-cyan-100 text-cyan-800",
};

export const BOOKING_PAYMENT_STATUSES = [
  "pending",
  "paid",
  "waived",
  "posted_to_bill",
  "prepaid",
] as const;

/**
 * Customer-facing labels for booking.payment_status. Finance feedback was
 * that "Posted to Bill" felt like jargon — it's the clearest one-word
 * summary, but the booking detail UI now augments these with context
 * (which contract, which month, free-quota math, etc).
 */
export const BOOKING_PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: "Pending Collection",
  paid: "Paid",
  waived: "Waived",
  posted_to_bill: "Post-paid (Monthly Invoice)",
  prepaid: "Prepaid Pack",
};

export const BOOKING_PAYMENT_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  paid: "bg-green-100 text-green-800",
  waived: "bg-gray-100 text-gray-800",
  posted_to_bill: "bg-blue-100 text-blue-800",
  prepaid: "bg-purple-100 text-purple-800",
};

// ==========================================
// Statement Payment Modes
// ==========================================
// How money arrives against a billing statement. Shared by the Record
// Payment dialog and the "report payment received" form so a mode reported
// by ops maps straight onto the payment accounts eventually record — when
// the two lists drift, the verify step silently loses the reporter's answer.
export const STATEMENT_PAYMENT_MODES = [
  { value: "neft",          label: "NEFT" },
  { value: "rtgs",          label: "RTGS" },
  { value: "imps",          label: "IMPS" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "upi",           label: "UPI" },
  { value: "cheque",        label: "Cheque" },
  { value: "cash",          label: "Cash" },
  { value: "razorpay",      label: "Razorpay (manually reconciled)" },
  { value: "other",         label: "Other" },
] as const;

export type StatementPaymentMode = (typeof STATEMENT_PAYMENT_MODES)[number]["value"];

export const STATEMENT_PAYMENT_MODE_LABELS: Record<string, string> = Object.fromEntries(
  STATEMENT_PAYMENT_MODES.map((m) => [m.value, m.label]),
);

export const PAYMENT_MODES = ["upi", "cash", "card", "online"] as const;

export const PAYMENT_MODE_LABELS: Record<string, string> = {
  upi: "UPI",
  cash: "Cash",
  card: "Card",
  online: "Online",
};

// ==========================================
// Booking Feedback Dimensions
// ==========================================
export const FEEDBACK_DIMENSIONS = [
  { key: "space_etiquette", label: "Space Etiquette", description: "Noise levels, cleanliness, respecting quiet zones" },
  { key: "payment_discipline", label: "Payment Discipline", description: "On-time payments, no bounced transactions" },
  { key: "community_behavior", label: "Community Behavior", description: "Respectful to other members, positive participation" },
  { key: "guest_management", label: "Guest Management", description: "Follows visitor policies, no overcrowding" },
  { key: "resource_usage", label: "Resource Usage", description: "Fair use of meeting rooms and amenities" },
  { key: "renewal_likelihood", label: "Renewal Likelihood", description: "Gut feel on retention probability" },
] as const;

export const DEFAULT_FACILITIES = [
  "Projector",
  "Whiteboard",
  "Video Conferencing",
  "Stationery",
  "Printer Access",
  "Coffee/Tea",
  "Water",
  "WiFi",
] as const;

// ==========================================
// Booking Payment Record Constants
// ==========================================
export const BOOKING_PAYMENT_MODES = ["cash", "upi", "card", "razorpay"] as const;

export const BOOKING_PAYMENT_MODE_LABELS: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  razorpay: "Pay Online (Razorpay)",
};

export const BOOKING_PAYMENT_RECORD_STATUSES = ["pending", "verified", "rejected"] as const;

export const BOOKING_PAYMENT_RECORD_STATUS_LABELS: Record<string, string> = {
  pending: "Pending Verification",
  verified: "Verified",
  rejected: "Rejected",
};

export const BOOKING_PAYMENT_RECORD_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  verified: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
};

// ==========================================
// Accounting Module Constants
// ==========================================

export const ACCOUNTING_PERIOD_STATUSES = ["open", "locked"] as const;

export const ACCOUNTING_PERIOD_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  locked: "Locked",
};

export const ACCOUNTING_PERIOD_STATUS_COLORS: Record<string, string> = {
  open: "bg-green-100 text-green-800",
  locked: "bg-red-100 text-red-800",
};

export const CASH_HANDOVER_STATUSES = ["pending_handover", "handed_over"] as const;

export const CASH_HANDOVER_STATUS_LABELS: Record<string, string> = {
  pending_handover: "Pending Handover",
  handed_over: "Handed Over",
};

export const CASH_HANDOVER_STATUS_COLORS: Record<string, string> = {
  pending_handover: "bg-yellow-100 text-yellow-800",
  handed_over: "bg-green-100 text-green-800",
};

export const CONTRACT_PAYMENT_MODES = ["cash", "upi", "card", "bank_transfer", "razorpay"] as const;

export const CONTRACT_PAYMENT_MODE_LABELS: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank_transfer: "Bank Transfer",
  razorpay: "Razorpay",
};

export const CONTRACT_PAYMENT_STATUSES = ["pending", "verified", "rejected"] as const;

export const CONTRACT_PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  verified: "Verified",
  rejected: "Rejected",
};

export const CONTRACT_PAYMENT_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  verified: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
};

export const GST_INVOICE_STATUSES = [null, "invoiced", "sent"] as const;

export const GST_INVOICE_STATUS_LABELS: Record<string, string> = {
  "": "No Invoice",
  invoiced: "Invoiced",
  sent: "Sent",
};

export const GST_INVOICE_STATUS_COLORS: Record<string, string> = {
  "": "bg-gray-100 text-gray-800",
  invoiced: "bg-blue-100 text-blue-800",
  sent: "bg-green-100 text-green-800",
};

export const MONTH_NAMES = [
  "January", "February", "March", "April",
  "May", "June", "July", "August",
  "September", "October", "November", "December",
] as const;

// ==========================================
// Recurring Booking Constants
// ==========================================
export const RECURRENCE_FREQUENCIES = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Bi-Weekly" },
  { value: "monthly", label: "Monthly" },
] as const;

// ==========================================
// Waitlist Constants
// ==========================================
export const WAITLIST_STATUSES = ["waiting", "offered", "booked", "expired", "cancelled"] as const;

export const WAITLIST_STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting",
  offered: "Slot Offered",
  booked: "Converted to Booking",
  expired: "Expired",
  cancelled: "Cancelled",
};

export const WAITLIST_STATUS_COLORS: Record<string, string> = {
  waiting: "bg-yellow-100 text-yellow-800",
  offered: "bg-blue-100 text-blue-800",
  booked: "bg-green-100 text-green-800",
  expired: "bg-gray-100 text-gray-800",
  cancelled: "bg-red-100 text-red-800",
};

// ==========================================
// Booking Notes Templates
// ==========================================
export const BOOKING_NOTE_TEMPLATES = [
  "Extra chairs requested",
  "Projector setup needed",
  "Catering ordered",
  "VIP client — ensure room is spotless",
  "Late arrival expected",
  "External guests attending",
] as const;

// ==========================================
// Customer Segmentation
// ==========================================
export const CUSTOMER_SEGMENTS = {
  frequent: { label: "Frequent Visitors", threshold: 5, description: "5+ bookings in last 90 days" },
  lapsed: { label: "Lapsed Customers", days: 60, description: "No bookings in 60+ days" },
  high_spender: { label: "High Spenders", description: "Top 20% by total spend" },
  low_feedback: { label: "Low Feedback", threshold: 2.5, description: "Average rating below 2.5" },
} as const;

// ==========================================
// Aggregator Constants
// ==========================================
export const AGGREGATOR_STATUSES = ["active", "inactive", "suspended"] as const;

export const AGGREGATOR_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  inactive: "Inactive",
  suspended: "Suspended",
};

export const AGGREGATOR_STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-800",
  inactive: "bg-gray-100 text-gray-800",
  suspended: "bg-red-100 text-red-800",
};

// Which invoice a direct-client case receives first. Stored as cases.billing_mode.
export const CASE_INVOICE_TYPES = ["proforma_first", "gst_direct"] as const;

export const CASE_INVOICE_TYPE_LABELS: Record<string, string> = {
  proforma_first: "Proforma First",
  gst_direct: "GST Direct",
};

export const CASE_INVOICE_TYPE_DESCRIPTIONS: Record<string, string> = {
  proforma_first: "A proforma invoice with a payment link is sent first. The GST invoice is issued once it is paid.",
  gst_direct: "The GST tax invoice is issued directly, created by accounts in Tally. No proforma is sent.",
};

export const AGGREGATOR_BILLING_METHODS = ["postpaid", "prepaid"] as const;

export const AGGREGATOR_BILLING_METHOD_LABELS: Record<string, string> = {
  postpaid: "Postpaid",
  prepaid: "Prepaid",
};

export const AGGREGATOR_BILLING_METHOD_COLORS: Record<string, string> = {
  postpaid: "bg-blue-100 text-blue-800",
  prepaid: "bg-amber-100 text-amber-800",
};

// ==========================================
// Virtual Office Purpose Constants
// ==========================================
export const VO_PURPOSES = [
  "gst_registration", "mca_registration", "branch_office",
  "mail_handling", "business_address",
] as const;

export const VO_PURPOSE_LABELS: Record<string, string> = {
  gst_registration: "GST Registration",
  mca_registration: "MCA/Company Registration",
  branch_office: "Branch Office",
  mail_handling: "Mail Handling",
  business_address: "Business Address",
};

export const VO_PURPOSE_COLORS: Record<string, string> = {
  gst_registration: "bg-blue-100 text-blue-800",
  mca_registration: "bg-purple-100 text-purple-800",
  branch_office: "bg-indigo-100 text-indigo-800",
  mail_handling: "bg-cyan-100 text-cyan-800",
  business_address: "bg-teal-100 text-teal-800",
};

// ==========================================
// Entity Type Constants
// ==========================================
export const ENTITY_TYPES = [
  "individual", "proprietorship", "partnership", "llp",
  "pvt_ltd", "public_ltd", "trust", "society", "huf", "other",
] as const;

export const ENTITY_TYPE_LABELS: Record<string, string> = {
  individual: "Individual",
  proprietorship: "Proprietorship",
  partnership: "Partnership Firm",
  llp: "LLP",
  pvt_ltd: "Private Limited",
  public_ltd: "Public Limited",
  trust: "Trust",
  society: "Society",
  huf: "HUF",
  other: "Other",
};

// ==========================================
// Case Representative Designation Options
// ==========================================
export const CASE_DESIGNATION_OPTIONS = [
  "Director",
  "Managing Director",
  "Partner",
  "Designated Partner",
  "Proprietor",
  "Authorized Signatory",
  "Trustee",
  "Karta",
  "Secretary",
  "President",
] as const;

// ==========================================
// KYC Documents Required per Entity Type
// ==========================================
/** A Virtual Office renewal is priced at the current fee plus this, unless the case says otherwise. */
export const DEFAULT_RENEWAL_ESCALATION_PERCENT = 5;

export const KYC_DOCUMENTS: Record<string, string[]> = {
  individual: [
    "Aadhaar Card",
    "PAN Card",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  proprietorship: [
    "Aadhaar Card",
    "PAN Card",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  partnership: [
    "Partnership Agreement / Registration Certificate",
    "Authority Letter",
    "Cancelled Cheque",
    "KYC (PAN Card & Aadhaar Card of all Partners)",
    "GST Certificate",
  ],
  llp: [
    "LLP Agreement / Registration Certificate",
    "LLP PAN Card",
    "Cancelled Cheque",
    "KYC (PAN Card & Aadhaar Card of all Partners)",
    "GST Certificate",
  ],
  pvt_ltd: [
    "PAN Card of Company",
    "Certificate of Incorporation",
    "Board Resolution (in favour of authorised signatory executing membership agreement)",
    "MOA & AOA",
    "KYC (PAN Card & Aadhaar Card of all Directors)",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  public_ltd: [
    "PAN Card of Company",
    "Certificate of Incorporation",
    "Board Resolution (in favour of authorised signatory executing membership agreement)",
    "MOA & AOA",
    "KYC (PAN Card & Aadhaar Card of all Directors)",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  trust: [
    "PAN Card of Trust",
    "Trust Deed",
    "Registration Certificate (if registered)",
    "Authority Letter / Resolution (in favour of authorised signatory)",
    "KYC (PAN Card & Aadhaar Card of all Trustees)",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  society: [
    "PAN Card of Society",
    "Society Registration Certificate",
    "Bye-Laws / Rules & Regulations",
    "Resolution / Authority Letter (in favour of authorised signatory)",
    "KYC (PAN Card & Aadhaar Card of all Authorised Members)",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  huf: [
    "PAN Card of HUF",
    "HUF Declaration Deed",
    "KYC (PAN Card & Aadhaar Card of Karta)",
    "Cancelled Cheque",
    "GST Certificate",
  ],
  other: [
    "PAN Card",
    "Registration / Constitution Proof (if applicable)",
    "Authority Letter (in favour of authorised signatory, if applicable)",
    "KYC (PAN Card & Aadhaar Card of Authorised Signatory)",
    "Cancelled Cheque",
    "GST Certificate (if applicable)",
  ],
};

// ==========================================
// Case Status Constants
// ==========================================
// Event-derived pipeline. Each state is written by the system when the
// corresponding thing actually happens — see the write-sites listed in
// supabase/migrations/00521_case_status_paid.sql. "Change Status" remains as
// an admin override for corrections, not as the normal mechanism.
//
// Seven hand-off states were retired here (docs_requested, under_review,
// compliance_check, sent_for_client_approval, client_approved,
// signing_in_progress, executed): they described who was holding the file
// rather than what had happened, and had 3 cases between them across the
// product's entire history. The enum still carries them — Postgres cannot
// drop a value — so a code rollback restores the old pipeline unaided.
export const CASE_STATUSES = [
  "intake_received", "docs_received", "internal_approved",
  "invoiced", "paid", "active",
  "renewal_due", "grace_period", "renewed", "lapsed",
] as const;

// Retired states keep labels so historical rows and audit entries still read
// properly wherever they are displayed.
export const CASE_STATUS_LABELS: Record<string, string> = {
  intake_received: "Intake Received",
  docs_received: "Docs Received",
  internal_approved: "Approved",
  invoiced: "Invoiced",
  paid: "Paid",
  active: "Active",
  renewal_due: "Renewal Due",
  grace_period: "Grace Period",
  renewed: "Renewed",
  lapsed: "Lapsed",
  // Retired — retained for historical rows only.
  docs_requested: "Docs Requested",
  under_review: "Under Review",
  compliance_check: "Compliance Check",
  sent_for_client_approval: "Sent for Client Approval",
  client_approved: "Client Approved",
  signing_in_progress: "Signing in Progress",
  executed: "Executed",
};

export const CASE_STATUS_COLORS: Record<string, string> = {
  intake_received: "bg-gray-100 text-gray-800",
  docs_requested: "bg-yellow-100 text-yellow-800",
  docs_received: "bg-blue-100 text-blue-800",
  under_review: "bg-indigo-100 text-indigo-800",
  compliance_check: "bg-purple-100 text-purple-800",
  internal_approved: "bg-emerald-100 text-emerald-800",
  paid: "bg-green-100 text-green-800",
  sent_for_client_approval: "bg-cyan-100 text-cyan-800",
  client_approved: "bg-teal-100 text-teal-800",
  signing_in_progress: "bg-orange-100 text-orange-800",
  executed: "bg-green-100 text-green-800",
  invoiced: "bg-lime-100 text-lime-800",
  active: "bg-green-200 text-green-900",
  renewal_due: "bg-amber-100 text-amber-800",
  grace_period: "bg-orange-200 text-orange-900",
  renewed: "bg-blue-100 text-blue-800",
  lapsed: "bg-red-100 text-red-800",
};

// Valid status transitions for the case state machine
// Allowed manual overrides. The system writes these states from events; this
// map only constrains what a human may correct a case to via "Change Status".
// Retired states are keys-only (a case still sitting on one can be moved off
// it) and are never targets.
export const CASE_STATUS_TRANSITIONS: Record<string, string[]> = {
  intake_received: ["docs_received"],
  docs_received: ["internal_approved", "intake_received"],
  internal_approved: ["invoiced", "docs_received"],
  invoiced: ["paid", "internal_approved"],
  paid: ["active", "invoiced"],
  active: ["renewal_due", "lapsed"],
  renewal_due: ["grace_period", "renewed", "lapsed"],
  grace_period: ["renewed", "lapsed"],
  renewed: ["active"],
  lapsed: [],
  // Retired — exits only, so legacy rows are not stranded.
  docs_requested: ["docs_received", "intake_received"],
  under_review: ["docs_received", "internal_approved"],
  compliance_check: ["internal_approved", "docs_received"],
  sent_for_client_approval: ["internal_approved"],
  client_approved: ["internal_approved"],
  signing_in_progress: ["internal_approved"],
  executed: ["active", "paid"],
};

// Who may pass, fail or waive a case's compliance checks.
export const CASE_COMPLIANCE_ROLES = ["admin", "manager", "sales_rep", "office_admin", "coordinator"] as const;

// Who may approve or reject an uploaded case document.
export const CASE_DOCUMENT_REVIEW_ROLES = ["admin", "manager", "sales_rep", "office_admin", "coordinator"] as const;

// Waiving a check sets the requirement aside, so it takes more authority and a reason.
export const COMPLIANCE_WAIVE_ROLES = ["admin", "manager"] as const;
export const COMPLIANCE_NOTE_MIN = 10;

// Statuses before a case is live, where "what is still pending" applies.
export const CASE_PRE_ACTIVATION_STATUSES = [
  "intake_received", "docs_requested", "docs_received", "under_review",
  "compliance_check", "internal_approved", "sent_for_client_approval",
  "client_approved", "signing_in_progress", "executed", "invoiced", "paid",
] as const;

// Statuses that claim the money is in, so a prepaid or direct case needs it first.
export const CASE_PAYMENT_GATED_STATUSES = ["paid", "active"] as const;

export const CASE_PAYMENT_OVERRIDE_ROLES = ["admin"] as const;
export const CASE_PAYMENT_OVERRIDE_MIN_REASON = 10;

// The people behind a case, by ownership type. The minimums are what we expect to
// see and only ever raise a warning.
export const CASE_PEOPLE_RULES: Record<string, { role: string; title: string; min: number }> = {
  individual: { role: "Person", title: "Person", min: 1 },
  proprietorship: { role: "Proprietor", title: "Proprietor", min: 1 },
  partnership: { role: "Partner", title: "Partners", min: 2 },
  llp: { role: "Designated partner", title: "Designated partners", min: 2 },
  pvt_ltd: { role: "Director", title: "Directors", min: 2 },
  public_ltd: { role: "Director", title: "Directors", min: 3 },
  trust: { role: "Trustee", title: "Trustees", min: 2 },
  society: { role: "Office bearer", title: "Office bearers", min: 2 },
  huf: { role: "Karta", title: "Karta", min: 1 },
  other: { role: "Authorised person", title: "Authorised persons", min: 1 },
};

// Who may see and edit the people list, which holds PAN numbers.
export const CASE_PEOPLE_ROLES = ["admin", "manager", "sales_rep", "coordinator", "office_admin"] as const;
export const CASE_PEOPLE_MAX = 30;

// Statuses where the agreement is actually live, so its end_date means
// something. The 00525 backfill derived end_date for every case from
// start_date + tenure_months regardless of whether the agreement was ever
// executed — so a case still at intake carries a date for a term that never
// began. Expiry is only ever surfaced, filtered or highlighted for these.
//
// 'lapsed' is deliberately absent: it is terminal, and a permanently red row
// for a closed case is noise rather than a warning.
export const EXPIRY_RELEVANT_STATUSES = [
  "active", "renewal_due", "grace_period",
] as const;

// Group statuses for Kanban / pipeline view
export const CASE_STATUS_GROUPS: Record<string, { label: string; statuses: string[] }> = {
  intake: { label: "Intake", statuses: ["intake_received", "docs_requested", "docs_received"] },
  review_approval: { label: "Review & Approval", statuses: ["under_review", "compliance_check", "internal_approved", "sent_for_client_approval", "client_approved"] },
  execution: { label: "Execution", statuses: ["signing_in_progress", "executed", "invoiced", "paid"] },
  active: { label: "Active", statuses: ["active"] },
  closed: { label: "Closed", statuses: ["renewal_due", "grace_period", "renewed", "lapsed"] },
};

// ==========================================
// Case Document Status Constants
// ==========================================
export const CASE_DOC_STATUSES = ["pending", "uploaded", "approved", "rejected", "waived"] as const;

export const CASE_DOC_STATUS_LABELS: Record<string, string> = {
  pending: "Pending Upload",
  uploaded: "Uploaded",
  approved: "Approved",
  rejected: "Rejected",
  waived: "Waived",
};

export const CASE_DOC_STATUS_COLORS: Record<string, string> = {
  pending: "bg-gray-100 text-gray-800",
  uploaded: "bg-blue-100 text-blue-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  waived: "bg-slate-200 text-slate-700",
};

// ==========================================
// Compliance Check Status Constants
// ==========================================
export const COMPLIANCE_STATUSES = ["pending", "passed", "failed", "waived"] as const;

export const COMPLIANCE_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  passed: "Passed",
  failed: "Failed",
  waived: "Waived",
};

export const COMPLIANCE_STATUS_COLORS: Record<string, string> = {
  pending: "bg-gray-100 text-gray-800",
  passed: "bg-green-100 text-green-800",
  failed: "bg-red-100 text-red-800",
  waived: "bg-yellow-100 text-yellow-800",
};

// ==========================================
// Agreement Status Constants
// ==========================================
export const AGREEMENT_STATUSES = [
  "draft", "pending_internal_approval", "internally_approved",
  "sent_to_client", "client_approved", "signing", "executed", "expired",
] as const;

export const AGREEMENT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending_internal_approval: "Pending Internal Approval",
  internally_approved: "Internally Approved",
  sent_to_client: "Sent to Client",
  client_approved: "Client Approved",
  signing: "Signing in Progress",
  executed: "Executed",
  expired: "Expired",
};

export const AGREEMENT_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  pending_internal_approval: "bg-yellow-100 text-yellow-800",
  internally_approved: "bg-blue-100 text-blue-800",
  sent_to_client: "bg-cyan-100 text-cyan-800",
  client_approved: "bg-teal-100 text-teal-800",
  signing: "bg-orange-100 text-orange-800",
  executed: "bg-green-100 text-green-800",
  expired: "bg-red-100 text-red-800",
};

export const AGREEMENT_TYPE_LABELS: Record<string, string> = {
  proposal: "Proposal",
  leave_license: "Leave & License Agreement",
};

// ==========================================
// Case Lifecycle Substate Helpers (Proposal / Agreement / Invoice)
// ==========================================
// Shared by CaseStatusPipeline (case detail captions) and CaseLifecycleIcons
// (cases list row icons) so both surfaces derive the same tone/label from
// the same underlying proposal/agreement/billing-statement status instead
// of duplicating the mapping in two places.
export type LifecycleSubstateTone = "muted" | "amber" | "green" | "red";

export interface LifecycleSubstate {
  tone: LifecycleSubstateTone;
  label: string;
}

export const LIFECYCLE_SUBSTATE_TEXT_COLORS: Record<LifecycleSubstateTone, string> = {
  muted: "text-gray-400",
  amber: "text-amber-600",
  green: "text-green-600",
  red: "text-red-600",
};

export function agreementLifecycleSubstate(status?: string | null): LifecycleSubstate {
  if (!status) return { tone: "muted", label: "Not started" };
  const tone: LifecycleSubstateTone =
    status === "executed" ? "green" : status === "expired" ? "red" : "amber";
  return { tone, label: AGREEMENT_STATUS_LABELS[status] || status };
}

export function invoiceLifecycleSubstate(
  billingStatement?: { payment_status?: string | null } | null
): LifecycleSubstate {
  if (!billingStatement) return { tone: "muted", label: "Not generated" };
  if (billingStatement.payment_status === "paid") return { tone: "green", label: "Paid" };
  return { tone: "red", label: "Awaiting payment" };
}

// ==========================================
// Purpose-based Document Checklists
// ==========================================
export const DOCUMENT_CHECKLISTS: Record<string, Record<string, { type: string; label: string; required: boolean }[]>> = {
  gst_registration: {
    individual: [
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "aadhaar_card", label: "Aadhaar Card", required: true },
      { type: "photograph", label: "Passport Size Photo", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    proprietorship: [
      { type: "pan_card", label: "Proprietor PAN Card", required: true },
      { type: "aadhaar_card", label: "Proprietor Aadhaar Card", required: true },
      { type: "photograph", label: "Passport Size Photo", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "trade_license", label: "Trade License / Shop Establishment / Other certificates", required: false },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    partnership: [
      { type: "partnership_deed", label: "Partnership Deed", required: true },
      { type: "pan_card_firm", label: "Firm PAN Card", required: true },
      { type: "partner_pan", label: "All Partners PAN Cards", required: true },
      { type: "partner_aadhaar", label: "All Partners Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    llp: [
      { type: "llp_agreement", label: "LLP Agreement", required: true },
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_llp", label: "LLP PAN Card", required: true },
      { type: "partner_pan", label: "Designated Partners PAN Cards", required: true },
      { type: "partner_aadhaar", label: "Designated Partners Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    pvt_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "moa", label: "MOA", required: true },
      { type: "aoa", label: "AOA", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution for Address", required: true },
      { type: "director_pan", label: "All Directors PAN Cards", required: true },
      { type: "director_aadhaar", label: "All Directors Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    public_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "moa", label: "MOA", required: true },
      { type: "aoa", label: "AOA", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution for Address", required: true },
      { type: "director_pan", label: "All Directors PAN Cards", required: true },
      { type: "director_aadhaar", label: "All Directors Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    trust: [
      { type: "trust_deed", label: "Trust Deed", required: true },
      { type: "trust_registration_certificate", label: "Trust Registration Certificate (if registered)", required: false },
      { type: "pan_card_trust", label: "Trust PAN Card", required: true },
      { type: "trustee_authorization", label: "Authority Letter / Resolution (in favour of authorised signatory)", required: true },
      { type: "trustee_pan", label: "Trustees PAN Cards", required: true },
      { type: "trustee_aadhaar", label: "Trustees Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    society: [
      { type: "registration_certificate", label: "Society Registration Certificate", required: true },
      { type: "pan_card_society", label: "Society PAN Card", required: true },
      { type: "member_authorization", label: "Resolution / Authority Letter (in favour of authorised signatory)", required: true },
      { type: "member_pan", label: "Office Bearers PAN Cards", required: true },
      { type: "member_aadhaar", label: "Office Bearers Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    huf: [
      { type: "huf_deed", label: "HUF Deed", required: true },
      { type: "pan_card_huf", label: "HUF PAN Card", required: true },
      { type: "karta_pan", label: "Karta PAN Card", required: true },
      { type: "karta_aadhaar", label: "Karta Aadhaar Card", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
    other: [
      { type: "registration_proof", label: "Registration / Constitution Proof (if applicable)", required: false },
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "authorization_letter", label: "Authority Letter (in favour of authorised signatory, if applicable)", required: false },
      { type: "aadhaar_card", label: "Aadhaar Card of Authorised Signatory", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
      { type: "address_proof", label: "Registered Address Proof", required: true },
    ],
  },
  mca_registration: {
    individual: [
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "aadhaar_card", label: "Aadhaar Card", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
    proprietorship: [
      { type: "pan_card", label: "Proprietor PAN Card", required: true },
      { type: "aadhaar_card", label: "Proprietor Aadhaar Card", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
    partnership: [
      { type: "partnership_deed", label: "Partnership Deed", required: true },
      { type: "pan_card_firm", label: "Firm PAN Card", required: true },
      { type: "partner_pan", label: "All Partners PAN Cards", required: true },
      { type: "partner_aadhaar", label: "All Partners Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
    llp: [
      { type: "llp_agreement", label: "LLP Agreement", required: true },
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_llp", label: "LLP PAN Card", required: true },
      { type: "partner_pan", label: "Designated Partners PAN Cards", required: true },
      { type: "partner_aadhaar", label: "Designated Partners Aadhaar Cards", required: true },
      { type: "partner_dpin", label: "Partners DPIN Details", required: true },
    ],
    pvt_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "moa", label: "MOA", required: true },
      { type: "aoa", label: "AOA", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution for Registered Office", required: true },
      { type: "director_pan", label: "All Directors PAN Cards", required: true },
      { type: "director_aadhaar", label: "All Directors Aadhaar Cards", required: true },
      { type: "director_din", label: "Director DIN Details", required: true },
    ],
    public_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "moa", label: "MOA", required: true },
      { type: "aoa", label: "AOA", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution for Registered Office", required: true },
      { type: "director_pan", label: "All Directors PAN Cards", required: true },
      { type: "director_aadhaar", label: "All Directors Aadhaar Cards", required: true },
      { type: "director_din", label: "Director DIN Details", required: true },
    ],
    trust: [
      { type: "trust_deed", label: "Trust Deed", required: true },
      { type: "pan_card_trust", label: "Trust PAN Card", required: true },
      { type: "trustee_authorization", label: "Authority Letter / Resolution (in favour of authorised signatory)", required: true },
      { type: "trustee_pan", label: "Trustees PAN Cards", required: true },
      { type: "trustee_aadhaar", label: "Trustees Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
    society: [
      { type: "registration_certificate", label: "Society Registration Certificate", required: true },
      { type: "pan_card_society", label: "Society PAN Card", required: true },
      { type: "member_authorization", label: "Resolution / Authority Letter (in favour of authorised signatory)", required: true },
      { type: "member_pan", label: "Office Bearers PAN Cards", required: true },
      { type: "member_aadhaar", label: "Office Bearers Aadhaar Cards", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
    huf: [
      { type: "huf_deed", label: "HUF Deed", required: true },
      { type: "pan_card_huf", label: "HUF PAN Card", required: true },
      { type: "karta_pan", label: "Karta PAN Card", required: true },
      { type: "karta_aadhaar", label: "Karta Aadhaar Card", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
    other: [
      { type: "registration_proof", label: "Registration / Constitution Proof (if applicable)", required: false },
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "authorization_letter", label: "Authority Letter (in favour of authorised signatory, if applicable)", required: false },
      { type: "aadhaar_card", label: "Aadhaar Card of Authorised Signatory", required: true },
      { type: "cancelled_cheque", label: "Cancelled Cheque / Bank Statement", required: true },
    ],
  },
  branch_office: {
    individual: [
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "aadhaar_card", label: "Aadhaar Card", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
    ],
    proprietorship: [
      { type: "pan_card", label: "Proprietor PAN Card", required: true },
      { type: "aadhaar_card", label: "Proprietor Aadhaar Card", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
    ],
    partnership: [
      { type: "partnership_deed", label: "Partnership Deed", required: true },
      { type: "pan_card_firm", label: "Firm PAN Card", required: true },
      { type: "partner_authorization", label: "Partner Authorization Letter", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    llp: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_llp", label: "LLP PAN Card", required: true },
      { type: "partner_authorization", label: "Partner Authorization Letter", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    pvt_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution for Branch Office", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    public_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution for Branch Office", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    trust: [
      { type: "trust_deed", label: "Trust Deed", required: true },
      { type: "pan_card_trust", label: "Trust PAN Card", required: true },
      { type: "trustee_authorization", label: "Authority Letter / Resolution (in favour of authorised signatory)", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    society: [
      { type: "registration_certificate", label: "Society Registration Certificate", required: true },
      { type: "pan_card_society", label: "Society PAN Card", required: true },
      { type: "member_authorization", label: "Resolution / Authority Letter (in favour of authorised signatory)", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    huf: [
      { type: "huf_deed", label: "HUF Deed", required: true },
      { type: "pan_card_huf", label: "HUF PAN Card", required: true },
      { type: "karta_pan", label: "Karta PAN Card", required: true },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
    ],
    other: [
      { type: "registration_proof", label: "Registration / Constitution Proof (if applicable)", required: false },
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "authorization_letter", label: "Authority Letter (in favour of authorised signatory, if applicable)", required: false },
      { type: "gst_certificate", label: "Main Office GST Certificate", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
  },
  mail_handling: {
    individual: [
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "aadhaar_card", label: "Aadhaar Card", required: true },
    ],
    proprietorship: [
      { type: "pan_card", label: "Proprietor PAN Card", required: true },
      { type: "aadhaar_card", label: "Proprietor Aadhaar Card", required: true },
    ],
    partnership: [
      { type: "partnership_deed", label: "Partnership Deed", required: true },
      { type: "pan_card_firm", label: "Firm PAN Card", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    llp: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_llp", label: "LLP PAN Card", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    pvt_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    public_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    trust: [
      { type: "trust_deed", label: "Trust Deed", required: true },
      { type: "pan_card_trust", label: "Trust PAN Card", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    society: [
      { type: "registration_certificate", label: "Society Registration Certificate", required: true },
      { type: "pan_card_society", label: "Society PAN Card", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    huf: [
      { type: "huf_deed", label: "HUF Deed", required: true },
      { type: "pan_card_huf", label: "HUF PAN Card", required: true },
      { type: "karta_pan", label: "Karta PAN Card", required: true },
    ],
    other: [
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "authorization_letter", label: "Authority Letter (in favour of authorised signatory, if applicable)", required: false },
    ],
  },
  business_address: {
    individual: [
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "aadhaar_card", label: "Aadhaar Card", required: true },
      { type: "photograph", label: "Passport Size Photo", required: true },
    ],
    proprietorship: [
      { type: "pan_card", label: "Proprietor PAN Card", required: true },
      { type: "aadhaar_card", label: "Proprietor Aadhaar Card", required: true },
    ],
    partnership: [
      { type: "partnership_deed", label: "Partnership Deed", required: true },
      { type: "pan_card_firm", label: "Firm PAN Card", required: true },
      { type: "partner_authorization", label: "Partner Authorization Letter", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    llp: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_llp", label: "LLP PAN Card", required: true },
      { type: "partner_authorization", label: "Partner Authorization Letter", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    pvt_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    public_ltd: [
      { type: "coi", label: "Certificate of Incorporation", required: true },
      { type: "pan_card_company", label: "Company PAN Card", required: true },
      { type: "board_resolution", label: "Board Resolution", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    trust: [
      { type: "trust_deed", label: "Trust Deed", required: true },
      { type: "pan_card_trust", label: "Trust PAN Card", required: true },
      { type: "trustee_authorization", label: "Authority Letter / Resolution (in favour of authorised signatory)", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    society: [
      { type: "registration_certificate", label: "Society Registration Certificate", required: true },
      { type: "pan_card_society", label: "Society PAN Card", required: true },
      { type: "member_authorization", label: "Resolution / Authority Letter (in favour of authorised signatory)", required: true },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
    huf: [
      { type: "huf_deed", label: "HUF Deed", required: true },
      { type: "pan_card_huf", label: "HUF PAN Card", required: true },
      { type: "karta_pan", label: "Karta PAN Card", required: true },
    ],
    other: [
      { type: "registration_proof", label: "Registration / Constitution Proof (if applicable)", required: false },
      { type: "pan_card", label: "PAN Card", required: true },
      { type: "authorization_letter", label: "Authority Letter (in favour of authorised signatory, if applicable)", required: false },
      { type: "authorized_signatory_id", label: "Authorized Signatory ID Proof", required: true },
    ],
  },
};

// ==========================================
// Purpose-based Compliance Checklists
// ==========================================
export const COMPLIANCE_CHECKLISTS: Record<string, { check_name: string; check_category: string; sort_order: number }[]> = {
  gst_registration: [
    { check_name: "PAN number format verified", check_category: "identity", sort_order: 1 },
    { check_name: "Aadhaar linked to mobile (OTP capable)", check_category: "identity", sort_order: 2 },
    { check_name: "Entity name matches PAN records", check_category: "identity", sort_order: 3 },
    { check_name: "Address proof matches state of registration", check_category: "address", sort_order: 4 },
    { check_name: "No blacklist match on entity or directors", check_category: "legal", sort_order: 5 },
    { check_name: "Address unit available at requested location", check_category: "address", sort_order: 6 },
    { check_name: "All required documents approved", check_category: "documents", sort_order: 7 },
  ],
  mca_registration: [
    { check_name: "CIN format verified (if existing company)", check_category: "identity", sort_order: 1 },
    { check_name: "Director DIN status is active", check_category: "identity", sort_order: 2 },
    { check_name: "Entity name matches MCA records", check_category: "identity", sort_order: 3 },
    { check_name: "MOA/AOA consistent with registration purpose", check_category: "legal", sort_order: 4 },
    { check_name: "Board resolution authorizes address change", check_category: "legal", sort_order: 5 },
    { check_name: "No blacklist match on entity or directors", check_category: "legal", sort_order: 6 },
    { check_name: "Address unit available at requested location", check_category: "address", sort_order: 7 },
    { check_name: "All required documents approved", check_category: "documents", sort_order: 8 },
  ],
  branch_office: [
    { check_name: "Main office GST certificate verified", check_category: "tax", sort_order: 1 },
    { check_name: "Board resolution authorizes branch setup", check_category: "legal", sort_order: 2 },
    { check_name: "Authorized signatory identity verified", check_category: "identity", sort_order: 3 },
    { check_name: "No blacklist match on entity", check_category: "legal", sort_order: 4 },
    { check_name: "Address unit available at requested location", check_category: "address", sort_order: 5 },
    { check_name: "All required documents approved", check_category: "documents", sort_order: 6 },
  ],
  mail_handling: [
    { check_name: "Identity documents verified", check_category: "identity", sort_order: 1 },
    { check_name: "Address unit available at requested location", check_category: "address", sort_order: 2 },
    { check_name: "All required documents approved", check_category: "documents", sort_order: 3 },
  ],
  business_address: [
    { check_name: "Identity documents verified", check_category: "identity", sort_order: 1 },
    { check_name: "Entity type and purpose consistent", check_category: "legal", sort_order: 2 },
    { check_name: "Address unit available at requested location", check_category: "address", sort_order: 3 },
    { check_name: "All required documents approved", check_category: "documents", sort_order: 4 },
  ],
};

// ==========================================
// Aggregator Invoice Constants
// ==========================================
export const AGG_INVOICE_STATUSES = ["draft", "sent", "paid", "overdue", "cancelled"] as const;

export const AGG_INVOICE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Sent",
  paid: "Paid",
  overdue: "Overdue",
  cancelled: "Cancelled",
};

export const AGG_INVOICE_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  sent: "bg-blue-100 text-blue-800",
  paid: "bg-green-100 text-green-800",
  overdue: "bg-red-100 text-red-800",
  cancelled: "bg-gray-100 text-gray-600",
};

// ==========================================
// Support Ticket Constants
// ==========================================
export const TICKET_TYPES = ["bug", "feature_request", "feedback", "question"] as const;

export const TICKET_TYPE_LABELS: Record<string, string> = {
  bug: "Bug Report",
  feature_request: "Feature Request",
  feedback: "Feedback",
  question: "Question",
};

export const TICKET_TYPE_COLORS: Record<string, string> = {
  bug: "bg-red-100 text-red-800",
  feature_request: "bg-purple-100 text-purple-800",
  feedback: "bg-blue-100 text-blue-800",
  question: "bg-cyan-100 text-cyan-800",
};

export const TICKET_STATUSES = ["open", "in_progress", "resolved", "closed", "build_approved"] as const;

export const TICKET_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  in_progress: "In Progress",
  resolved: "Resolved",
  closed: "Closed",
  build_approved: "Build Approved",
};

export const TICKET_STATUS_COLORS: Record<string, string> = {
  open: "bg-yellow-100 text-yellow-800",
  in_progress: "bg-blue-100 text-blue-800",
  resolved: "bg-green-100 text-green-800",
  closed: "bg-gray-100 text-gray-800",
  build_approved: "bg-emerald-100 text-emerald-800",
};

// ==========================================
// Procurement Module
// ==========================================

export const PROCUREMENT_APPROVAL_THRESHOLDS = {
  ADMIN_REQUIRED_ABOVE: 20000, // INR — PRs above this amount require admin approval
};

// Price tolerance: how far the final vendor invoice may drift from the PO value
// without needing a special approval. Requested on the purchase request,
// accepted or changed by the approver, inherited by the PO. Goods POs only.
export const PRICE_TOLERANCE_OPTIONS = [0, 5, 10] as const;
export const PRICE_TOLERANCE_MAX_PERCENT = 10;

/** Vendor bill deductions (migration 00757): permanent reductions of what we owe on a bill. */
export const BILL_DEDUCTION_KINDS = ["credit_note", "discount", "damage_recovery"] as const;
export type BillDeductionKind = (typeof BILL_DEDUCTION_KINDS)[number];
export const BILL_DEDUCTION_KIND_LABELS: Record<BillDeductionKind, string> = {
  credit_note: "Credit note",
  discount: "Discount",
  damage_recovery: "Damage recovery",
};

export const BILL_DEDUCTION_REASONS = [
  "defective_material",
  "property_damage",
  "short_supply",
  "rate_correction",
  "negotiated_discount",
  "other",
] as const;
export type BillDeductionReason = (typeof BILL_DEDUCTION_REASONS)[number];
export const BILL_DEDUCTION_REASON_LABELS: Record<BillDeductionReason, string> = {
  defective_material: "Defective / wrong material",
  property_damage: "Damage to our property",
  short_supply: "Short supply",
  rate_correction: "Rate / price correction",
  negotiated_discount: "Negotiated discount",
  other: "Other",
};

export const BILL_DEDUCTION_STATUSES = ["claimed", "accepted", "rejected", "withdrawn"] as const;
export type BillDeductionStatus = (typeof BILL_DEDUCTION_STATUSES)[number];
export const BILL_DEDUCTION_STATUS_LABELS: Record<BillDeductionStatus, string> = {
  claimed: "Awaiting decision",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
export const BILL_DEDUCTION_STATUS_COLORS: Record<BillDeductionStatus, string> = {
  claimed: "bg-amber-100 text-amber-800",
  accepted: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  withdrawn: "bg-gray-100 text-gray-700",
};
export const PRICE_TOLERANCE_REASONS = [
  "Quantity not final",
  "Market rate varies",
  "Freight or installation extra",
  "Scope may change on site",
] as const;

export const PROCUREMENT_DEPARTMENTS = ["pantry", "maintenance", "administration", "asset", "amc", "reimbursement"] as const;
export type ProcurementDepartment = (typeof PROCUREMENT_DEPARTMENTS)[number];

/**
 * Departments a catalog item can be tagged with. Excludes "reimbursement" (a
 * billing treatment, not an item category — see items API) and "amc" (annual
 * service contracts, not one-off purchasable goods). Matches the department
 * enum accepted by POST/PATCH /api/procurement/items.
 */
export const ITEM_CATALOG_DEPARTMENTS = ["pantry", "maintenance", "administration", "asset"] as const;

/**
 * Departments offered when a catalog item is created or suggested. "asset" is left out: the catalog holds
 * what is bought and consumed, and a physical asset needs serial, location and more, which Facility → Assets
 * already holds. Existing items tagged "asset" stay (and stay editable); requests still use the department
 * for capex purchases, so ITEM_CATALOG_DEPARTMENTS and PROCUREMENT_DEPARTMENTS are unchanged.
 */
export const NEW_CATALOG_ITEM_DEPARTMENTS = ["pantry", "maintenance", "administration"] as const;

/**
 * Departments that are purchased centrally (from NUN 5th floor) and then
 * distributed to individual centers for consumption. These can have an
 * optional per-center monthly budget in addition to the company-wide cap, and
 * a material request must say which center it's for. AMC (annual contracts)
 * and reimbursement (billed back to a customer's contract) are not
 * center-specific spend and stay global-only. Currently the same set as
 * ITEM_CATALOG_DEPARTMENTS, but kept as its own export since budget scoping
 * and catalog tagging are separate concerns that could diverge later.
 */
export const CENTER_SCOPED_DEPARTMENTS = ["pantry", "maintenance", "administration", "asset"] as const;
export type CenterScopedDepartment = (typeof CENTER_SCOPED_DEPARTMENTS)[number];

/**
 * Departments whose items are physical, movable stock — the only ones that can
 * appear in Inventory and be transferred / consumed. Administration (office
 * supplies, utility bills) and AMC (service contracts) are excluded: they are
 * not branch stock that physically moves between locations.
 */
export const STOCK_DEPARTMENTS: readonly string[] = ["pantry", "maintenance", "asset"];

/**
 * Stock-aging thresholds (days) per department — how long held stock can sit
 * before it's considered "old / check condition". Items age differently:
 * pantry consumables faster, durable assets slower. "Age" is days since the
 * last inward (PO delivery / transfer received) — an estimate, not exact FIFO.
 */
export const STOCK_AGING_DAYS: Record<string, number> = {
  pantry: 60,
  maintenance: 180,
  asset: 365,
};
export const DEFAULT_AGING_DAYS = 180;

export type AgingStatus = "fresh" | "watch" | "old";

/** Classify an item's stock age against its department threshold. */
export function agingStatus(department: string, ageDays: number | null): AgingStatus | null {
  if (ageDays == null) return null;
  const limit = STOCK_AGING_DAYS[department] ?? DEFAULT_AGING_DAYS;
  if (ageDays >= limit) return "old";
  if (ageDays >= limit * 0.66) return "watch";
  return "fresh";
}

export const PROCUREMENT_DEPARTMENT_LABELS: Record<string, string> = {
  pantry: "Pantry",
  maintenance: "Maintenance",
  administration: "Administration",
  asset: "Asset",
  amc: "AMC",
  reimbursement: "Reimbursement",
};

/** Example items per department — shown as guidance when selecting a department on a Material Request. */
export const PROCUREMENT_DEPARTMENT_EXAMPLES: Record<string, string> = {
  pantry: "Coffee/tea, materials, water can, water bottles",
  maintenance: "HK consumables, pest control, spare parts for asset replacement",
  administration: "Machine rent, ISP bills, stationery",
  asset: "Chairs, AC, WS, vacuum cleaner, TV, projector, HVAC, UPS, DG, RO",
  amc: "HVAC, UPS, DG, RO and other AMC-covered assets",
  reimbursement: "Work done on behalf of a customer — furniture, maintenance, housekeeping — billed back to them with markup",
};

export const PROCUREMENT_DEPARTMENT_COLORS: Record<string, string> = {
  pantry: "bg-orange-100 text-orange-800",
  maintenance: "bg-blue-100 text-blue-800",
  administration: "bg-purple-100 text-purple-800",
  asset: "bg-emerald-100 text-emerald-800",
  amc: "bg-violet-100 text-violet-800",
  reimbursement: "bg-pink-100 text-pink-800",
};

export const VENDOR_CATEGORIES = ["pantry", "maintenance", "administration", "general"] as const;
export type VendorCategory = (typeof VENDOR_CATEGORIES)[number];

export const VENDOR_CATEGORY_LABELS: Record<string, string> = {
  pantry: "Pantry",
  maintenance: "Maintenance",
  administration: "Administration",
  general: "General",
};

/**
 * Units of measure for procurement items (catalog, material requests, POs).
 * Every value here must also exist in the Postgres `item_unit` enum — add new
 * ones via a migration (`ALTER TYPE item_unit ADD VALUE IF NOT EXISTS ...`)
 * before adding them here, or inserts fail with "invalid input value for enum".
 * Order matters: it drives the grouped dropdown via ITEM_UNIT_GROUPS below.
 */
export const ITEM_UNITS = [
  // Count & discrete
  "piece", "nos", "pair", "dozen", "set", "sheet", "ream", "roll", "bundle",
  // Packaging
  "packet", "sachet", "box", "carton", "bag", "bottle", "can", "tin", "tube", "drum", "cylinder",
  // Weight
  "gram", "kg", "ton",
  // Volume
  "ml", "litre",
  // Length
  "inch", "feet", "metre", "rft", "rmt", "km",
  // Area
  "sqft", "sqm",
  // Cubic
  "cft", "cbm",
  // Time & service
  "hr", "day", "month", "quarter", "half_year", "year", "manday", "visit",
  // Other
  "lumpsum", "kwh",
] as const;
export type ItemUnit = (typeof ITEM_UNITS)[number];

/** Display labels for units — the raw enum values are terse/lowercase. */
export const ITEM_UNIT_LABELS: Record<ItemUnit, string> = {
  piece: "Piece",
  nos: "Nos",
  pair: "Pair",
  dozen: "Dozen",
  set: "Set",
  sheet: "Sheet",
  ream: "Ream",
  roll: "Roll",
  bundle: "Bundle",
  packet: "Packet",
  sachet: "Sachet",
  box: "Box",
  carton: "Carton",
  bag: "Bag",
  bottle: "Bottle",
  can: "Can",
  tin: "Tin",
  tube: "Tube",
  drum: "Drum",
  cylinder: "Cylinder",
  gram: "Gram (g)",
  kg: "Kilogram (kg)",
  ton: "Tonne",
  ml: "Millilitre (ml)",
  litre: "Litre (L)",
  inch: "Inch",
  feet: "Feet",
  metre: "Metre (m)",
  rft: "Running Feet (Rft)",
  rmt: "Running Metre (Rmt)",
  km: "Kilometre (km)",
  sqft: "Square Feet (Sqft)",
  sqm: "Square Metre (Sqm)",
  cft: "Cubic Feet (Cft)",
  cbm: "Cubic Metre (Cbm)",
  hr: "Hour",
  day: "Day",
  month: "Month",
  quarter: "Quarter",
  half_year: "Half-Year",
  year: "Year",
  manday: "Man-day",
  visit: "Visit",
  lumpsum: "Lumpsum",
  kwh: "Unit (kWh)",
};

/** Grouped for the unit dropdown — 40+ flat options are unusable to scan. */
export const ITEM_UNIT_GROUPS: { label: string; units: readonly ItemUnit[] }[] = [
  { label: "Count", units: ["piece", "nos", "pair", "dozen", "set", "sheet", "ream", "roll", "bundle"] },
  { label: "Packaging", units: ["packet", "sachet", "box", "carton", "bag", "bottle", "can", "tin", "tube", "drum", "cylinder"] },
  { label: "Weight", units: ["gram", "kg", "ton"] },
  { label: "Volume", units: ["ml", "litre"] },
  { label: "Length", units: ["inch", "feet", "metre", "rft", "rmt", "km"] },
  { label: "Area", units: ["sqft", "sqm"] },
  { label: "Cubic", units: ["cft", "cbm"] },
  { label: "Time & Service", units: ["hr", "day", "month", "quarter", "half_year", "year", "manday", "visit"] },
  { label: "Other", units: ["lumpsum", "kwh"] },
];

/** Vending machine drink types tracked on the Consumption > Beverages tab. A pure usage tally — not linked to ingredient stock. */
export const BEVERAGE_TYPES = [
  "tea", "warm_milk", "espresso", "cappuccino",
  "coffee_latte", "flat_white", "ristretto", "milk_foam",
] as const;
export type BeverageType = (typeof BEVERAGE_TYPES)[number];

export const BEVERAGE_TYPE_LABELS: Record<string, string> = {
  tea: "Tea",
  warm_milk: "Warm Milk",
  espresso: "Espresso",
  cappuccino: "Cappuccino",
  coffee_latte: "Coffee Latte",
  flat_white: "Flat White",
  ristretto: "Ristretto",
  milk_foam: "Milk Foam",
};

export const GST_RATES = [0, 5, 12, 18, 28] as const;
export const GST_RATE_LABELS: Record<number, string> = {
  0: "0% (Exempt)",
  5: "5%",
  12: "12%",
  18: "18%",
  28: "28%",
};

export const PR_STATUSES = [
  "draft", "submitted", "approved", "rejected",
  "partially_ordered", "po_created", "cancelled",
] as const;
export type PrStatus = (typeof PR_STATUSES)[number];

/**
 * Statuses in which a Material Request can still be edited in full (department,
 * location, items, quantities, prices, AMC details). Once approved, the MR is a
 * committed spend that budgets and POs are already derived from, so it becomes
 * read-only — the remaining correction paths are the admin-only department fix
 * (PATCH `correct_department`) and, for cancelled MRs, raising a fresh request.
 */
export const MR_EDITABLE_STATUSES: readonly PrStatus[] = ["draft", "submitted", "rejected"];

export const PR_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  submitted: "Pending Approval",
  approved: "Approved",
  rejected: "Rejected",
  partially_ordered: "Partially Ordered",
  po_created: "PO Created",
  cancelled: "Cancelled",
};

export const PR_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  submitted: "bg-yellow-100 text-yellow-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  partially_ordered: "bg-amber-100 text-amber-800",
  po_created: "bg-blue-100 text-blue-800",
  cancelled: "bg-gray-100 text-gray-500",
};

export const PO_STATUSES = [
  "pending", "ordered", "partially_received", "received",
  "invoice_received", "invoice_approved", "cancelled", "partially_cancelled",
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const PO_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  ordered: "Ordered",
  partially_received: "Partially Received",
  received: "Received",
  invoice_received: "Invoice Received",
  invoice_approved: "Invoice Approved",
  cancelled: "Cancelled",
  partially_cancelled: "Closed Short",
};

export const PO_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  ordered: "bg-blue-100 text-blue-800",
  partially_received: "bg-orange-100 text-orange-800",
  received: "bg-green-100 text-green-800",
  invoice_received: "bg-purple-100 text-purple-800",
  invoice_approved: "bg-emerald-100 text-emerald-800",
  cancelled: "bg-gray-100 text-gray-500",
  partially_cancelled: "bg-orange-100 text-orange-700",
};

export const BILL_PAYMENT_STATUSES = ["unpaid", "partially_paid", "paid"] as const;
export type BillPaymentStatus = (typeof BILL_PAYMENT_STATUSES)[number];

export const BILL_PAYMENT_STATUS_LABELS: Record<string, string> = {
  unpaid: "Unpaid",
  partially_paid: "Partially Paid",
  paid: "Paid",
};

export const BILL_PAYMENT_STATUS_COLORS: Record<string, string> = {
  unpaid: "bg-red-100 text-red-800",
  partially_paid: "bg-yellow-100 text-yellow-800",
  paid: "bg-green-100 text-green-800",
};

export const BILL_PAYMENT_MODES = ["cash", "upi", "bank_transfer"] as const;
export type BillPaymentMode = (typeof BILL_PAYMENT_MODES)[number];

export const BILL_PAYMENT_MODE_LABELS: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank Transfer",
  advance: "PO advance",
};

// Bill Approval
export const BILL_APPROVAL_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;
export type BillApprovalStatus = (typeof BILL_APPROVAL_STATUSES)[number];

/**
 * Bills in these statuses are out of play: they never count toward a PO's
 * invoiced total, a billing-cycle cap, a duplicate-invoice check or any payable.
 * Use with `.not("approval_status", "in", DEAD_BILL_STATUSES_FILTER)`.
 * (rejected = admin said no; withdrawn = admin pulled it back, see 00599.)
 */
export const DEAD_BILL_STATUSES = ["rejected", "withdrawn"] as const;
export const DEAD_BILL_STATUSES_FILTER = `(${DEAD_BILL_STATUSES.join(",")})`;
export const isDeadBillStatus = (s: string | null | undefined): boolean =>
  !!s && (DEAD_BILL_STATUSES as readonly string[]).includes(s);

export const BILL_APPROVAL_STATUS_LABELS: Record<string, string> = {
  pending: "Pending Payment Approval",
  approved: "Approved for Payment",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export const BILL_APPROVAL_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  withdrawn: "bg-gray-100 text-gray-600",
};

// Recurring Bill Rules — auto-approval of pre-vetted vendor invoices
export const RECURRING_BILL_RULE_STATUSES = ["active", "paused"] as const;

export const RECURRING_BILL_RULE_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  paused: "Paused",
};

export const RECURRING_BILL_RULE_STATUS_COLORS: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  paused: "bg-gray-100 text-gray-600",
};

// Distinct from BILL_APPROVAL_STATUS_COLORS.approved — an auto-approved bill
// should always be visually distinguishable from a human approval.
export const AUTO_APPROVED_BADGE_CLASS = "bg-violet-100 text-violet-800";

export const RECURRING_BILL_RULE_DEFAULT_TOLERANCE_PERCENT = 10;
export const RECURRING_BILL_RULE_DEFAULT_MAX_AUTO_APPROVE_AMOUNT = 5000;

// amc is excluded — it already has its own visit-based recurring flow via Service POs.
// reimbursement is excluded — it's billed back to a customer, not a standing vendor expense.
export const RECURRING_BILL_RULE_DEPARTMENTS = ["pantry", "maintenance", "administration", "asset"] as const;

export const REJECTION_OUTCOME_LABELS: Record<string, string> = {
  return: "Return Goods & Cancel PO",
  replacement: "Request Replacement (New PR)",
  void: "Void (Service Invoice)",
};

// Payment Batch Scheduling
export const PAYMENT_BATCH_TYPES = ["immediate", "15th", "25th"] as const;

export const PAYMENT_BATCH_TYPE_LABELS: Record<string, string> = {
  immediate: "Immediate",
  "15th": "15th of Month",
  "25th": "25th of Month",
};

export const PAYMENT_BATCH_TYPE_COLORS: Record<string, string> = {
  immediate: "bg-blue-100 text-blue-800",
  "15th": "bg-violet-100 text-violet-800",
  "25th": "bg-indigo-100 text-indigo-800",
};

export const ITEM_TYPES = ["goods", "service"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_TYPE_LABELS: Record<string, string> = {
  goods: "Goods",
  service: "Service",
};

// Service PO billing cycles. Mirrors the contract-side BILLING_CYCLES.
export const SERVICE_PO_BILLING_CYCLES = ["monthly", "quarterly", "half_yearly", "yearly"] as const;
export type ServicePoBillingCycle = (typeof SERVICE_PO_BILLING_CYCLES)[number];

// PO Advance Payment
export const PO_ADVANCE_STATUSES = ["not_required", "pending", "processed"] as const;
export type PoAdvanceStatus = (typeof PO_ADVANCE_STATUSES)[number];

export const PO_ADVANCE_STATUS_LABELS: Record<string, string> = {
  not_required: "No Advance",
  pending: "Advance Pending",
  processed: "Advance Processed",
};

export const PO_ADVANCE_STATUS_COLORS: Record<string, string> = {
  not_required: "bg-gray-100 text-gray-600",
  pending: "bg-orange-100 text-orange-800",
  processed: "bg-green-100 text-green-800",
};

export const PO_ADVANCE_PAYMENT_MODES = ["cash", "upi", "bank_transfer"] as const;
export type PoAdvancePaymentMode = (typeof PO_ADVANCE_PAYMENT_MODES)[number];

export const PO_ADVANCE_PAYMENT_MODE_LABELS: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank Transfer",
};

// ─────────────────────────────────────────────────────────────────────────────
// Prepaid Package Constants
// ─────────────────────────────────────────────────────────────────────────────
export const CREDIT_TYPES = ["hours", "days", "bookings"] as const;

export const CREDIT_TYPE_LABELS: Record<string, string> = {
  hours: "Hours",
  days: "Days",
  bookings: "Booking Slots",
};

export const PREPAID_PURCHASE_STATUSES = ["active", "exhausted", "expired"] as const;

export const PREPAID_PURCHASE_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  exhausted: "Exhausted",
  expired: "Expired",
};

export const PREPAID_PURCHASE_STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-800",
  exhausted: "bg-gray-100 text-gray-600",
  expired: "bg-red-100 text-red-800",
};

// ==========================================
// Petty Cash Constants
// ==========================================

export const PC_REQUEST_STATUSES = ["pending", "approved", "issued", "rejected"] as const;

export const PC_REQUEST_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  approved: "Awaiting Issuance",
  issued: "Issued",
  rejected: "Rejected",
};

export const PC_REQUEST_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  approved: "bg-orange-100 text-orange-800",
  issued: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
};

export const PC_ENTRY_STATUSES = ["pending_manager", "pending_admin", "approved", "rejected"] as const;

export const PC_ENTRY_STATUS_LABELS: Record<string, string> = {
  pending_manager: "Pending Manager",
  pending_admin: "Pending Admin",
  approved: "Approved",
  rejected: "Rejected",
};

export const PC_ENTRY_STATUS_COLORS: Record<string, string> = {
  pending_manager: "bg-yellow-100 text-yellow-800",
  pending_admin: "bg-orange-100 text-orange-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
};

export const PC_ISSUANCE_METHODS = ["cash", "upi", "bank_transfer", "cheque"] as const;

export const PC_ISSUANCE_METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
};

// ─── Inventory & Stock Transfer Constants ────────────────────────────────────

export const TRANSFER_STATUSES = ["draft", "pending_approval", "approved", "dispatched", "received", "completed", "issue_raised"] as const;

export const TRANSFER_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Pending Approval",
  approved: "Approved",
  dispatched: "Dispatched",
  received: "Received",
  completed: "Completed",
  issue_raised: "Issue Raised",
};

export const TRANSFER_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-600",
  pending_approval: "bg-yellow-100 text-yellow-800",
  approved: "bg-blue-100 text-blue-800",
  dispatched: "bg-purple-100 text-purple-800",
  received: "bg-green-100 text-green-800",
  completed: "bg-emerald-100 text-emerald-800",
  issue_raised: "bg-red-100 text-red-800",
};

export const TRANSFER_ISSUE_TYPES = ["shortage", "excess", "damage", "wrong_item", "quality", "other"] as const;

export const TRANSFER_ISSUE_TYPE_LABELS: Record<string, string> = {
  shortage: "Shortage",
  excess: "Excess Received",
  damage: "Damaged Goods",
  wrong_item: "Wrong Item",
  quality: "Quality Issue",
  other: "Other",
};

export const TRANSFER_ISSUE_STATUSES = ["open", "investigating", "resolved"] as const;

export const TRANSFER_ISSUE_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  investigating: "Investigating",
  resolved: "Resolved",
};

export const TRANSFER_ISSUE_STATUS_COLORS: Record<string, string> = {
  open: "bg-red-100 text-red-800",
  investigating: "bg-amber-100 text-amber-800",
  resolved: "bg-green-100 text-green-800",
};

export const CONSUMPTION_STATUSES = ["active", "voided"] as const;

export const CONSUMPTION_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  voided: "Voided",
};

export const CONSUMPTION_STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-800",
  voided: "bg-red-100 text-red-800",
};

export const CORRECTION_TYPES = ["void", "adjust", "relog"] as const;

export const CORRECTION_TYPE_LABELS: Record<string, string> = {
  void: "Void Entry",
  adjust: "Adjust Quantity",
  relog: "Re-log (Void & Replace)",
};

// ── Expenditure Types ─────────────────────────────────────────────────────────
export const EXPENDITURE_TYPES = ["operational", "amc"] as const;
export type ExpenditureType = (typeof EXPENDITURE_TYPES)[number];

export const EXPENDITURE_TYPE_LABELS: Record<string, string> = {
  operational: "Operational",
  amc: "AMC / Annual Contract",
  capital: "Capital",
};

export const EXPENDITURE_TYPE_DESCRIPTIONS: Record<string, string> = {
  operational: "Counts against the monthly department budget",
  amc: "Annual maintenance contract — counts against the AMC annual budget (all departments share one AMC pool)",
};

export const EXPENDITURE_TYPE_COLORS: Record<string, string> = {
  operational: "bg-blue-100 text-blue-800",
  amc: "bg-purple-100 text-purple-800",
};

// ── Rent Management ───────────────────────────────────────────────────────────

// Full rent-management module (landlords, leases, escalations, assets): admin only
export const RENT_MANAGEMENT_ROLES = ["admin"] as const;
// Finance › Rent Payable tab (view + process approved payments): admin + accounts + viewer
export const RENT_PAYABLE_ROLES = ["admin", "accounts", "viewer"] as const;

/**
 * Why a missed rent month won't be billed through the CRM
 * (contract_rent_waivers.waiver_kind, migration 00615). A new waiver must be
 * one of the first two; rows made before the column existed read "unknown".
 */
export const RENT_WAIVER_KINDS = ["giveaway", "billed_elsewhere"] as const;
export type RentWaiverKind = (typeof RENT_WAIVER_KINDS)[number];
export type StoredRentWaiverKind = RentWaiverKind | "unknown";

export const RENT_WAIVER_KIND_LABELS: Record<StoredRentWaiverKind, string> = {
  giveaway: "Given to the customer",
  billed_elsewhere: "Billed outside the CRM",
  unknown: "Not classified",
};

export const RENT_WAIVER_KIND_HELP: Record<RentWaiverKind, string> = {
  giveaway: "The customer was deliberately not charged for this month. Counts as a concession.",
  billed_elsewhere: "The rent was collected outside the CRM, for example before rent billing moved in. No rent is given away.",
};

export const LEASE_STATUSES = ["active", "expired", "terminated", "on_hold"] as const;

export const LEASE_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  expired: "Expired",
  terminated: "Terminated",
  on_hold: "On Hold",
};

export const LEASE_STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-800",
  expired: "bg-gray-100 text-gray-800",
  terminated: "bg-red-100 text-red-800",
  on_hold: "bg-yellow-100 text-yellow-800",
};

export const LEASE_PAYMENT_STATUSES = ["pending", "approved", "paid", "overdue", "on_hold", "disputed", "cancelled"] as const;

export const LEASE_PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  paid: "Paid",
  overdue: "Overdue",
  on_hold: "On Hold",
  disputed: "Disputed",
  cancelled: "Cancelled",
};

export const LEASE_PAYMENT_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  approved: "bg-blue-100 text-blue-800",
  paid: "bg-green-100 text-green-800",
  overdue: "bg-red-100 text-red-800",
  on_hold: "bg-orange-100 text-orange-800",
  disputed: "bg-purple-100 text-purple-800",
  cancelled: "bg-gray-100 text-gray-600",
};

export const ESCALATION_TYPES = ["none", "percentage", "flat", "step_up"] as const;

export const ESCALATION_TYPE_LABELS: Record<string, string> = {
  none: "No Escalation",
  percentage: "Percentage (%)",
  flat: "Flat Amount (₹)",
  step_up: "Step-Up (₹/period)",
};

export const ESCALATION_STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  applied: "Applied",
  disputed: "Disputed",
  waived: "Waived",
};

export const ESCALATION_STATUS_COLORS: Record<string, string> = {
  scheduled: "bg-blue-100 text-blue-800",
  applied: "bg-green-100 text-green-800",
  disputed: "bg-red-100 text-red-800",
  waived: "bg-gray-100 text-gray-800",
};

export const ASSET_CATEGORIES = ["civil", "electrical", "furniture", "equipment", "it", "fitting", "other"] as const;

export const ASSET_CATEGORY_LABELS: Record<string, string> = {
  civil: "Civil / Structural",
  electrical: "Electrical",
  furniture: "Furniture",
  equipment: "Equipment",
  it: "IT / Technology",
  fitting: "Fixtures & Fittings",
  other: "Other",
};

export const ASSET_CONDITION_LABELS: Record<string, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
};

export const HANDOVER_TYPE_LABELS: Record<string, string> = {
  takeover: "Takeover",
  return: "Return",
  mid_term_addition: "Mid-Term Addition",
};

export const HANDOVER_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  completed: "bg-green-100 text-green-800",
  disputed: "bg-red-100 text-red-800",
};

export const LEASE_DOCUMENT_TYPES = ["lease_deed", "floor_plan", "electrical_drawing", "noc", "amendment", "correspondence", "other"] as const;

export const LEASE_DOCUMENT_TYPE_LABELS: Record<string, string> = {
  lease_deed: "Lease Deed",
  floor_plan: "Floor Plan",
  electrical_drawing: "Electrical Drawing",
  noc: "NOC",
  amendment: "Amendment",
  correspondence: "Correspondence",
  other: "Other",
};

export const LEASE_SERVICE_NAMES = ["electricity", "water", "cam", "security", "parking", "wifi", "generator", "hvac", "housekeeping", "other"] as const;

export const LEASE_SERVICE_NAME_LABELS: Record<string, string> = {
  electricity: "Electricity",
  water: "Water",
  cam: "Common Area Maintenance (CAM)",
  security: "Security",
  parking: "Parking",
  wifi: "WiFi / Internet",
  generator: "Generator / DG Set",
  hvac: "HVAC / Air Conditioning",
  housekeeping: "Housekeeping",
  other: "Other",
};

export const LANDLORD_KYC_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  verified: "Verified",
  incomplete: "Incomplete",
};

export const LANDLORD_KYC_STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  verified: "bg-green-100 text-green-800",
  incomplete: "bg-red-100 text-red-800",
};

export const LEASE_PAYMENT_MODE_LABELS: Record<string, string> = {
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
  neft: "NEFT",
  rtgs: "RTGS",
  upi: "UPI",
};

export const TDS_SECTIONS = ["194I", "194IB"] as const;

export const TDS_SECTION_LABELS: Record<string, string> = {
  "194I": "194I — Commercial Property (≥₹2.4L/yr)",
  "194IB": "194IB — Residential / Small Landlord",
};

export const TDS_DEFAULT_RATES: Record<string, number> = {
  "194I": 10,
  "194IB": 5,
};

// ─────────────────────────────────────────────────────────────────────────────
// Accounting Heads — Receivables
// ─────────────────────────────────────────────────────────────────────────────

export const ACCOUNTING_HEADS = [
  "security_deposit",
  "membership_fee",
  "usage_charge",
  "setup_fee",
  "late_fee",
  "other_income",
] as const;

export type AccountingHead = (typeof ACCOUNTING_HEADS)[number];

export const ACCOUNTING_HEAD_LABELS: Record<AccountingHead, string> = {
  security_deposit: "Security Deposit",
  membership_fee: "Membership Fee",
  usage_charge: "Usage Charges",
  setup_fee: "Setup Fee",
  late_fee: "Late Fee",
  other_income: "Other Income",
};

export const ACCOUNTING_HEAD_COLORS: Record<AccountingHead, string> = {
  security_deposit: "bg-purple-100 text-purple-800 border-purple-200",
  membership_fee: "bg-green-100 text-green-800 border-green-200",
  usage_charge: "bg-blue-100 text-blue-800 border-blue-200",
  setup_fee: "bg-indigo-100 text-indigo-800 border-indigo-200",
  late_fee: "bg-red-100 text-red-800 border-red-200",
  other_income: "bg-gray-100 text-gray-800 border-gray-200",
};

// What an ad-hoc invoice attributed to a contract is understood to cover.
// Mirrors the proforma_invoices_attribution_purpose_check constraint (00426).
export const ADHOC_ATTRIBUTION_PURPOSES = [
  "prorata_first_invoice",
  "monthly_rent",
  "security_deposit",
  "other",
] as const;

export type AdhocAttributionPurpose = (typeof ADHOC_ATTRIBUTION_PURPOSES)[number];

export const ADHOC_ATTRIBUTION_PURPOSE_LABELS: Record<AdhocAttributionPurpose, string> = {
  prorata_first_invoice: "Pro-rata / first invoice",
  monthly_rent: "Monthly rent",
  security_deposit: "Security deposit",
  other: "Other contract charge",
};

export const ADHOC_ATTRIBUTION_PURPOSE_DESCRIPTIONS: Record<AdhocAttributionPurpose, string> = {
  prorata_first_invoice:
    "The partial first month or first invoice for this contract. Once paid, this satisfies the activation payment gate.",
  monthly_rent: "A regular monthly charge billed ad hoc instead of through a billing statement.",
  security_deposit:
    "A security deposit collected through a paid ad-hoc invoice, before deposits were redirected to the proposal deposit link. Adds the amount to the customer's security deposit pool. Must be paid and GST-free.",
  other: "Belongs to this contract, but is neither the first invoice nor monthly rent.",
};

// The only purpose that may unblock contract activation. Keeping this as a
// named constant rather than an inline string makes the blast radius of the
// activation gate greppable.
export const ACTIVATION_UNBLOCKING_PURPOSE: AdhocAttributionPurpose = "prorata_first_invoice";

export const ACCOUNTING_HEAD_GST: Record<
  AccountingHead,
  { taxable: boolean; defaultRate: number }
> = {
  security_deposit: { taxable: false, defaultRate: 0 },
  membership_fee: { taxable: true, defaultRate: 18 },
  usage_charge: { taxable: true, defaultRate: 18 },
  setup_fee: { taxable: true, defaultRate: 18 },
  late_fee: { taxable: true, defaultRate: 18 },
  other_income: { taxable: true, defaultRate: 18 },
};

// ─────────────────────────────────────────────────────────────────────────────
// Expense Classification — Payables (OpEx vs CapEx)
// ─────────────────────────────────────────────────────────────────────────────

export type ExpenseClass = "opex" | "capex" | "unclassified";

/**
 * Derive OpEx / CapEx classification from department + expenditure type.
 * Rules:
 *   - asset department → always CapEx
 *   - expenditure_type = 'capital' → CapEx
 *   - everything else (operational, amc) → OpEx
 *   - no department at all → unclassified
 */
export function classifyExpense(
  dept: string | null | undefined,
  expType: string | null | undefined
): ExpenseClass {
  if (!dept) return "unclassified";
  if (dept === "asset") return "capex";
  if (expType === "capital") return "capex";
  return "opex";
}

export const EXPENSE_CLASS_LABELS: Record<ExpenseClass, string> = {
  opex: "OpEx",
  capex: "CapEx",
  unclassified: "Unclassified",
};

export const EXPENSE_CLASS_COLORS: Record<ExpenseClass, string> = {
  opex: "bg-blue-50 text-blue-700 border-blue-200",
  capex: "bg-amber-50 text-amber-700 border-amber-200",
  unclassified: "bg-gray-50 text-gray-500 border-gray-200",
};

// ── Payroll ───────────────────────────────────────────────────────────────────

export const PAYROLL_RUN_STATUSES = ["draft", "finalized"] as const;
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];

export const PAYROLL_RUN_STATUS_LABELS: Record<PayrollRunStatus, string> = {
  draft: "Draft",
  finalized: "Finalized",
};

export const PAYROLL_RUN_STATUS_COLORS: Record<PayrollRunStatus, string> = {
  draft: "bg-yellow-50 text-yellow-700 border-yellow-200",
  finalized: "bg-green-50 text-green-700 border-green-200",
};

export const LEAVE_TYPES = ["cl", "sl", "lop"] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  cl: "Casual Leave",
  sl: "Sick Leave",
  lop: "Loss of Pay",
};

export const LEAVE_TYPE_COLORS: Record<LeaveType, string> = {
  cl: "bg-blue-50 text-blue-700 border-blue-200",
  sl: "bg-purple-50 text-purple-700 border-purple-200",
  lop: "bg-red-50 text-red-700 border-red-200",
};

export const LEAVE_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

export const LEAVE_STATUS_LABELS: Record<LeaveStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

export const LEAVE_STATUS_COLORS: Record<LeaveStatus, string> = {
  pending: "bg-yellow-50 text-yellow-700 border-yellow-200",
  approved: "bg-green-50 text-green-700 border-green-200",
  rejected: "bg-red-50 text-red-700 border-red-200",
  cancelled: "bg-gray-50 text-gray-500 border-gray-200",
};

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "intern"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  intern: "Intern",
};

/** Tamil Nadu PT slabs — max ₹1,250/month. For display in UI. */
export const TN_PT_SLABS = [
  { maxGross: 21000, pt: 0, label: "Up to ₹21,000" },
  { maxGross: 30000, pt: 135, label: "₹21,001 – ₹30,000" },
  { maxGross: 45000, pt: 315, label: "₹30,001 – ₹45,000" },
  { maxGross: 60000, pt: 690, label: "₹45,001 – ₹60,000" },
  { maxGross: 75000, pt: 1025, label: "₹60,001 – ₹75,000" },
  { maxGross: Infinity, pt: 1250, label: "Above ₹75,000" },
] as const;

// ==========================================
// Electricity Sub-Billing
// ==========================================

export const ELECTRICITY_BILL_STATUSES = ["draft", "invoiced", "revised"] as const;

export const ELECTRICITY_BILL_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  invoiced: "Invoiced",
  revised: "Revised",
};

export const ELECTRICITY_BILL_STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  invoiced: "bg-green-100 text-green-800",
  revised: "bg-yellow-100 text-yellow-800",
};

export const ELECTRICITY_LINE_TYPE_LABELS: Record<string, string> = {
  utility: "Utility (TNEB)",
  generator: "Generator (DG)",
  other: "Other Charges",
};

export const ELECTRICITY_MARKUP_TYPE_LABELS: Record<string, string> = {
  per_unit: "₹ per unit",
  percent: "% on utility rate",
};

// Roles allowed to create/edit usage charges (ad-hoc contract/booking
// charges). No DELETE handler exists — once created, charges can only be
// voided/removed by admin via statement management. This is intentional:
// floor managers can submit charges but cannot remove them.
export const CHARGE_ALLOWED_ROLES = ["admin", "manager", "accounts", "floor_manager", "sales_rep"];

// Holding or waiving a specific charge — same admin/manager gate the
// PATCH /api/usage-charges/[id] waive branch already uses (narrower than
// CHARGE_ALLOWED_ROLES, which also covers everyday charge entry).
export const CHARGE_HOLD_ALLOWED_ROLES = ["admin", "manager"];

// A pending charge (any of the 3 usage sources) older than this many days
// drops out of generateUsageStatements' automatic sweep — it needs an
// explicit "Bill anyway" (sets reviewed_at), Waive, or Hold before it can
// reach an invoice. Protects against something genuinely stale silently
// reaching a customer months after the fact. Shared with the frontend so
// the Unbilled list's "needs review" flag matches what generation actually
// enforces.
export const USAGE_CHARGE_REVIEW_REQUIRED_AFTER_DAYS = 60;


/**
 * Reasons offered on the one-tap "Not interested" action in the Leads list. Each maps onto the
 * lead's existing lost reason (reports keep one vocabulary), except Junk, which is a status of its
 * own and hides the lead from the pipeline.
 */
/** Why a lead was marked junk (leads.junk_reason). */
export const JUNK_REASONS = ["job_seeker", "vendor_or_pitch", "spam_or_test", "wrong_number", "duplicate", "other"] as const;
export type JunkReason = (typeof JUNK_REASONS)[number];

export const JUNK_REASON_LABELS: Record<JunkReason, string> = {
  job_seeker: "Job seeker",
  vendor_or_pitch: "Vendor or sales pitch",
  spam_or_test: "Spam or test",
  wrong_number: "Wrong number",
  duplicate: "Duplicate",
  other: "Other",
};

export const NOT_INTERESTED_REASONS = ["junk", "price", "location", "space", "other"] as const;
export type NotInterestedReason = (typeof NOT_INTERESTED_REASONS)[number];

export const NOT_INTERESTED_REASON_LABELS: Record<NotInterestedReason, string> = {
  junk: "Junk",
  price: "Price",
  location: "Location",
  space: "Space",
  other: "Other",
};

/** The lost reason each Not interested reason is stored as. Junk has none: it sets status `junk`. */
export const NOT_INTERESTED_TO_LOST_REASON: Record<Exclude<NotInterestedReason, "junk">, string> = {
  price: "budget",
  location: "location",
  space: "requirements_not_met",
  other: "other",
};

/** Why a call got no answer, as picked on the one-tap "No answer" action. */
export const NO_ANSWER_REASONS = ["Switched off", "No response", "Not reachable (no incoming)"] as const;

/** Roles that can handle (own) a lead: follow-ups, reminders and tour alerts go to this person. */
export const LEAD_HANDLER_ROLES = ["admin", "manager", "sales_rep"] as const;
