// Rules for spend raised from a task / work order. Pure, so the ticket, the task
// list and the approval surfaces all say the same thing about the same request.

export const SPEND_DEPARTMENTS = ["maintenance", "administration", "asset"] as const;
export type SpendDepartment = (typeof SPEND_DEPARTMENTS)[number];

export const SPEND_RAISER_FALLBACK_ROLES = ["admin", "manager", "office_admin"];

export const PAID_MODES = ["cash", "upi", "bank_transfer", "cheque", "card"] as const;
export const REPAY_MODES = ["cash", "upi", "bank_transfer", "cheque"] as const;
export const PAID_BY = ["company", "petty_cash", "staff"] as const;
export const PAID_MODE_LABELS: Record<(typeof PAID_MODES)[number], string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  card: "Card",
};
export const PAID_BY_LABELS: Record<(typeof PAID_BY)[number], string> = {
  company: "Company account",
  petty_cash: "Petty cash",
  staff: "A staff member's own money",
};

/** A vendor bill that pays a task spend, through its PO or named on it directly. */
export interface SpendBill {
  id: string;
  bill_number: string;
  approval_status: string;
  payment_status: string | null;
  total_amount: number;
  amount_paid: number;
  created_at?: string | null;
  approved_at?: string | null;
  payment_batch_date?: string | null;
}

/** A petty cash expense that pays a task spend with no PO. */
export interface SpendPettyEntry {
  id: string;
  entry_number: string;
  status: string; // pending_manager | pending_admin | approved | rejected
  amount: number;
  rejection_note?: string | null;
  withdrawn_at?: string | null;
  created_at?: string | null;
  submitter_name?: string | null;
  /** A bill on a cash slip (company cash), not an old petty cash expense. */
  slip?: "draft" | "sent" | "accepted" | "sent_back";
}

/** Live means still counting towards the spend: not rejected, not withdrawn. */
export const livePettyEntries = (entries: SpendPettyEntry[] | undefined) =>
  (entries ?? []).filter((e) => e.status !== "rejected" && !e.withdrawn_at);

/** How much of an approved spend petty cash expenses may still cover. */
export function pettyRemaining(approved: number, entries: SpendPettyEntry[] | undefined): number {
  const used = livePettyEntries(entries).reduce((n, e) => n + Number(e.amount), 0);
  return Math.max(0, Math.round((Number(approved) - used) * 100) / 100);
}

export interface SpendRequest {
  id: string;
  pr_number: string;
  status: string;
  total_estimated_amount: number;
  requested_by: string;
  requester_name?: string | null;
  spend_po_required: boolean | null;
  po_numbers?: string[];
  /** Live vendor bills (not rejected or withdrawn) that pay this spend. */
  bills?: SpendBill[];
  /** Petty cash expenses that pay this spend. */
  petty?: SpendPettyEntry[];
  // Set on a record of money already paid, approved verbally.
  spend_paid_on?: string | null;
  spend_paid_by?: string | null;
  spend_paid_staff_id?: string | null;
  spend_verbal_approver_id?: string | null;
  spend_repaid_on?: string | null;
  /** Set when a staff member claims an approved spend back; never above the approved amount. */
  spend_claim_amount?: number | null;
}

export interface SpendPerson {
  id: string;
  full_name: string;
  role: string;
  phone?: string | null;
}

export type SpendBucket = "awaiting_approval" | "approved" | "sent_back" | "withdrawn" | "to_repay" | "paid";
export type SpendTone = "amber" | "blue" | "green" | "red" | "grey";

export interface SpendState {
  bucket: SpendBucket;
  label: string;
  tone: SpendTone;
  /** Plain-language owner of the next move; null when nothing is waiting. */
  waitingOn: string | null;
  nextStep: string;
  /** People who can move it, for the contact buttons. */
  contacts: SpendPerson[];
  /** Whether the viewer is one of the people it is waiting on. */
  waitingOnViewer: boolean;
}

/** Managers approve up to the threshold; above it only admins. Nobody approves their own. */
export function eligibleApprovers(
  people: SpendPerson[],
  request: Pick<SpendRequest, "requested_by" | "total_estimated_amount" | "spend_verbal_approver_id">,
  threshold: number
): SpendPerson[] {
  // A past payment can only be confirmed by the person said to have approved it.
  if (request.spend_verbal_approver_id) {
    return people.filter((p) => p.id === request.spend_verbal_approver_id);
  }
  const needsAdmin = Number(request.total_estimated_amount) > threshold;
  return people.filter(
    (p) =>
      p.id !== request.requested_by &&
      (p.role === "admin" || (p.role === "manager" && !needsAdmin))
  );
}

/** Why this person cannot be named as having approved a past payment; null when they can. */
export function verbalApproverBlockReason(
  approver: { id: string; role: string } | undefined,
  input: { amount: number; staffPaidId: string | null },
  threshold: number
): string | null {
  if (!approver || !["admin", "manager"].includes(approver.role)) return "Name the manager or admin who approved it";
  if (input.staffPaidId === approver.id) return "Nobody can approve money that is owed back to themselves";
  if (approver.role !== "admin" && input.amount > threshold) {
    return `Above ₹${threshold.toLocaleString("en-IN")}, name the admin who approved it`;
  }
  return null;
}

export function decisionBlockReason(
  viewer: { id: string; role: string },
  request: Pick<SpendRequest, "requested_by" | "total_estimated_amount">,
  threshold: number
): string | null {
  if (!["admin", "manager"].includes(viewer.role)) return "Only a manager or admin can decide this";
  if (viewer.id === request.requested_by) return "You raised this, so someone else has to approve it";
  if (viewer.role !== "admin" && Number(request.total_estimated_amount) > threshold) {
    return `Above ₹${threshold.toLocaleString("en-IN")}, only an admin can approve`;
  }
  return null;
}

export function spendState(
  request: SpendRequest,
  ctx: { people: SpendPerson[]; threshold: number; viewerId?: string | null }
): SpendState {
  const amount = `₹${Number(request.total_estimated_amount).toLocaleString("en-IN")}`;
  const requester = ctx.people.find((p) => p.id === request.requested_by);
  const requesterName = request.requester_name ?? requester?.full_name ?? "the person who raised it";
  const done = (s: Omit<SpendState, "waitingOnViewer">): SpendState => ({
    ...s,
    waitingOnViewer: !!ctx.viewerId && s.contacts.some((c) => c.id === ctx.viewerId),
  });

  const paidEarlier = !!request.spend_paid_on;
  const approver = ctx.people.find((p) => p.id === request.spend_verbal_approver_id);

  switch (request.status) {
    case "draft":
    case "submitted": {
      if (paidEarlier) {
        return done({
          bucket: "awaiting_approval",
          label: `${amount} · paid, to be confirmed`,
          tone: "amber",
          waitingOn: approver?.full_name ?? "The person named as approver",
          nextStep: "Confirm you approved this payment, or say you did not",
          contacts: approver ? [approver] : [],
        });
      }
      const approvers = eligibleApprovers(ctx.people, request, ctx.threshold);
      const adminOnly = Number(request.total_estimated_amount) > ctx.threshold;
      return done({
        bucket: "awaiting_approval",
        label: `${amount} · awaiting approval`,
        tone: "amber",
        waitingOn: approvers.length === 0
          ? "No one can approve this yet — ask for another admin to be added"
          : adminOnly ? "An admin" : "A manager or admin",
        nextStep: "Approve or reject",
        contacts: approvers,
      });
    }
    case "rejected":
      return done({
        bucket: "sent_back",
        label: `${amount} · rejected`,
        tone: "red",
        waitingOn: requesterName,
        nextStep: paidEarlier
          ? "Read the reason, check with the approver, then withdraw it and enter it again"
          : "Read the reason, then change it and send again, or withdraw it",
        contacts: requester ? [requester] : [],
      });
    case "cancelled":
      return done({
        bucket: "withdrawn",
        label: `${amount} · withdrawn`,
        tone: "grey",
        waitingOn: null,
        nextStep: "Nothing to do",
        contacts: [],
      });
    default: {
      if (paidEarlier) {
        if (request.spend_paid_by === "staff" && !request.spend_repaid_on) {
          const staff = ctx.people.find((p) => p.id === request.spend_paid_staff_id);
          const isClaim = request.spend_claim_amount != null;
          const owed = `₹${Number(request.spend_claim_amount ?? request.total_estimated_amount).toLocaleString("en-IN")}`;
          return done({
            bucket: "to_repay",
            label: `${owed} · ${isClaim ? "claim to be repaid" : "to be repaid"}`,
            tone: "blue",
            waitingOn: "Accounts",
            nextStep: isClaim
              ? `Check the bill, then repay ${staff?.full_name ?? "the staff member"} ${owed} from Acc Payables → Staff claims (or send it back with a reason)`
              : `Repay ${staff?.full_name ?? "the staff member"} and record it here`,
            contacts: ctx.people.filter((p) => p.role === "accounts" && p.id !== request.spend_paid_staff_id),
          });
        }
        return done({
          bucket: "paid",
          label: `${request.spend_claim_amount != null ? `₹${Number(request.spend_claim_amount).toLocaleString("en-IN")}` : amount} · ${request.spend_repaid_on ? "repaid" : "paid earlier"}`,
          tone: "green",
          waitingOn: null,
          nextStep: "Nothing to do",
          contacts: [],
        });
      }
      const hasPo = (request.po_numbers?.length ?? 0) > 0;
      const bills = request.bills ?? [];
      if (bills.length > 0) {
        const unapproved = bills.filter((b) => b.approval_status !== "approved");
        const billed = bills.reduce((n, b) => n + Number(b.total_amount), 0);
        const paid = bills.reduce((n, b) => n + Number(b.amount_paid ?? 0), 0);
        if (unapproved.length > 0) {
          return done({
            bucket: "approved",
            label: `${amount} · bill awaiting approval`,
            tone: "blue",
            waitingOn: "An admin",
            nextStep: `Approve vendor bill ${unapproved[0].bill_number}`,
            contacts: ctx.people.filter((p) => p.role === "admin"),
          });
        }
        if (paid + 0.005 < billed) {
          return done({
            bucket: "approved",
            label: `${amount} · bill approved, to be paid`,
            tone: "blue",
            waitingOn: "Accounts",
            nextStep: `Pay vendor bill ${bills[0].bill_number}${bills.length > 1 ? " and the others" : ""} from Acc Payables`,
            contacts: ctx.people.filter((p) => p.role === "accounts"),
          });
        }
        return done({
          bucket: "paid",
          label: `${amount} · paid`,
          tone: "green",
          waitingOn: null,
          nextStep: "Nothing to do",
          contacts: [],
        });
      }
      const petty = livePettyEntries(request.petty);
      if (petty.length > 0) {
        const waiting = petty.filter((e) => e.status !== "approved");
        const onSlip = waiting.find((e) => e.slip);
        if (onSlip) {
          const sent = onSlip.slip === "sent";
          return done({
            bucket: "approved",
            label: `${amount} · company cash used, bill to be checked`,
            tone: "blue",
            waitingOn: sent ? "Accounts" : "The person holding the cash",
            nextStep: sent ? `Check the bill on ${onSlip.entry_number} in the Cash desk` : `Submit the bill on ${onSlip.entry_number} from My spends`,
            contacts: ctx.people.filter((p) => p.role === "accounts"),
          });
        }
        if (waiting.length > 0) {
          const first = waiting.find((e) => e.status === "pending_admin") ?? waiting[0];
          const second = first.status === "pending_admin";
          return done({
            bucket: "approved",
            label: `${amount} · petty cash expense awaiting approval`,
            tone: "blue",
            waitingOn: second ? "Accounts or an admin" : "A manager or admin",
            nextStep: `Approve petty cash expense ${first.entry_number} on the Petty Cash page${second ? " (second approval)" : ""}`,
            contacts: ctx.people.filter((p) => (second ? p.role === "accounts" || p.role === "admin" : p.role === "manager" || p.role === "admin")),
          });
        }
        const paidOut = petty.reduce((n, e) => n + Number(e.amount), 0);
        return done({
          bucket: "paid",
          label: `₹${paidOut.toLocaleString("en-IN")} of ${amount} · paid from ${petty.some((e) => e.slip) ? "company cash" : "petty cash"}`,
          tone: "green",
          waitingOn: null,
          nextStep: "Nothing to do",
          contacts: [],
        });
      }
      if (request.spend_po_required && !hasPo) {
        return done({
          bucket: "approved",
          label: `${amount} · approved, PO to issue`,
          tone: "blue",
          waitingOn: "Office admin",
          nextStep: "Issue the purchase order from the material request",
          contacts: ctx.people.filter((p) => p.role === "office_admin"),
        });
      }
      if (hasPo) {
        return done({
          bucket: "approved",
          label: `${amount} · PO issued`,
          tone: "green",
          waitingOn: "Office admin",
          nextStep: "Add the vendor's bill against the purchase order",
          contacts: ctx.people.filter((p) => p.role === "office_admin"),
        });
      }
      return done({
        bucket: "approved",
        label: `${amount} · approved, bill to add`,
        tone: "green",
        waitingOn: "Office admin",
        nextStep: "Add the vendor's bill against this approval, or add it as a bill on company cash. If a staff member paid from their own pocket, they claim it back here instead",
        contacts: ctx.people.filter((p) => p.role === "office_admin"),
      });
    }
  }
}

/**
 * The one request that speaks for a ticket: one waiting on this viewer first, so an
 * approver never misses theirs behind someone else's, then the one most in need of action.
 */
export function headlineRequest<T extends { status: string }>(
  requests: T[],
  waitsOnViewer: (request: T) => boolean = () => false
): T | null {
  const rank = (s: string) => (s === "submitted" ? 0 : s === "rejected" ? 1 : s === "cancelled" ? 3 : 2);
  const live = requests.filter((r) => r.status !== "cancelled");
  const score = (r: T) => (waitsOnViewer(r) && r.status === "submitted" ? -1 : rank(r.status));
  return [...live].sort((a, b) => score(a) - score(b))[0] ?? null;
}

/** wa.me wants digits with country code. Ten digits are taken to be Indian numbers. */
export function whatsappLink(phone: string | null | undefined, message: string): string | null {
  const digits = (phone ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length < 10) return null;
  const e164 = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${e164}?text=${encodeURIComponent(message)}`;
}

export function spendShareMessage(input: {
  issueNumber: string;
  title: string;
  amount: number;
  prNumber: string;
  nextStep: string;
  url: string;
}): string {
  return `${input.issueNumber} ${input.title}\n₹${input.amount.toLocaleString("en-IN")} (${input.prNumber}) — ${input.nextStep}\n${input.url}`;
}

/** Error codes meaning migration 00787 has not been applied yet. */
export function isSpendSchemaMissing(error: { code?: string } | null | undefined): boolean {
  return !!error?.code && ["42P01", "42703", "PGRST200", "PGRST204", "PGRST205"].includes(error.code);
}
