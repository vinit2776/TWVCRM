// Rules for spend raised from a task / work order. Pure, so the ticket, the task
// list and the approval surfaces all say the same thing about the same request.

export const SPEND_DEPARTMENTS = ["maintenance", "administration", "asset"] as const;
export type SpendDepartment = (typeof SPEND_DEPARTMENTS)[number];

export const SPEND_RAISER_FALLBACK_ROLES = ["admin", "manager", "office_admin"];

export interface SpendRequest {
  id: string;
  pr_number: string;
  status: string;
  total_estimated_amount: number;
  requested_by: string;
  requester_name?: string | null;
  spend_po_required: boolean | null;
  po_numbers?: string[];
}

export interface SpendPerson {
  id: string;
  full_name: string;
  role: string;
  phone?: string | null;
}

export type SpendBucket = "awaiting_approval" | "approved" | "sent_back" | "withdrawn";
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
  request: Pick<SpendRequest, "requested_by" | "total_estimated_amount">,
  threshold: number
): SpendPerson[] {
  const needsAdmin = Number(request.total_estimated_amount) > threshold;
  return people.filter(
    (p) =>
      p.id !== request.requested_by &&
      (p.role === "admin" || (p.role === "manager" && !needsAdmin))
  );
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

  switch (request.status) {
    case "draft":
    case "submitted": {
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
        nextStep: "Read the reason, then change it and send again, or withdraw it",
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
      const hasPo = (request.po_numbers?.length ?? 0) > 0;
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
        label: `${amount} · approved`,
        tone: "green",
        waitingOn: requesterName,
        nextStep:
          "Pay it the usual way (vendor bill or petty cash) and quote the request number. Payment status does not show here yet",
        contacts: requester ? [requester] : [],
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
