// A person's cash book: money given to them is a debit, what they spent or returned is a credit.
// A balance above zero is company cash in their hand; below zero the company owes them.
// Pure, so it is unit-tested and shared by the API and the screens.

import type { PcSlip, PcSlipLine } from "@/lib/petty-cash-slips";

export interface LedgerRow {
  key: string;
  at: string;
  text: string;
  debit: number;
  credit: number;
  /** Balance after this row. */
  balance: number;
  /** A rejected line stays on the page but never moves the balance. */
  counted: boolean;
  slip: PcSlip;
  line: PcSlipLine | null;
}

const paise = (n: number) => Math.round(n * 100) / 100;

export const personKey = (s: Pick<PcSlip, "person_id" | "person_name">) => s.person_id ?? `name:${s.person_name}`;

const inBook = (s: PcSlip) => s.kind !== "box" && s.status !== "cancelled" && s.status !== "rejected";

export function buildLedger(slips: PcSlip[]): LedgerRow[] {
  const rows: Omit<LedgerRow, "balance">[] = [];
  for (const slip of slips.filter(inBook)) {
    if (slip.kind === "cash" && slip.given_at && slip.status !== "waiting_admin" && slip.status !== "ready") {
      rows.push({ key: `given:${slip.id}`, at: slip.given_at, text: `Money given: ${slip.purpose}`,
        debit: Number(slip.amount), credit: 0, counted: true, slip, line: null });
    }
    for (const line of slip.lines) {
      rows.push({ key: line.id, at: line.created_at, text: line.description,
        debit: 0, credit: Number(line.amount), counted: line.status !== "sent_back", slip, line });
    }
    if (slip.paid_back_at && slip.payback_amount) {
      rows.push({ key: `paid:${slip.id}`, at: slip.paid_back_at, text: "Paid back to you by Accounts",
        debit: Number(slip.payback_amount), credit: 0, counted: true, slip, line: null });
    }
  }
  let balance = 0;
  return rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || b.debit - a.debit).map((r) => {
    if (r.counted) balance = paise(balance + r.debit - r.credit);
    return { ...r, balance };
  });
}

export function ledgerTotals(rows: LedgerRow[]) {
  const counted = rows.filter((r) => r.counted);
  const debit = paise(counted.reduce((t, r) => t + r.debit, 0));
  const credit = paise(counted.reduce((t, r) => t + r.credit, 0));
  return { debit, credit, balance: paise(debit - credit) };
}

/** YYYY-MM in India. */
export const monthOf = (at: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(at)).slice(0, 7);

/** One month of the book, with the balance carried into it. */
export function ledgerMonth(rows: LedgerRow[], month: string) {
  const before = rows.filter((r) => monthOf(r.at) < month);
  const inMonth = rows.filter((r) => monthOf(r.at) === month);
  return { opening: before.length ? before[before.length - 1].balance : 0, rows: inMonth };
}

export interface LedgerPerson { key: string; name: string; debit: number; credit: number; balance: number; toCheck: number }

export function ledgerPeople(slips: PcSlip[]): LedgerPerson[] {
  const groups = new Map<string, PcSlip[]>();
  for (const s of slips.filter(inBook)) groups.set(personKey(s), [...(groups.get(personKey(s)) ?? []), s]);
  return [...groups.entries()].map(([key, own]) => ({
    key,
    name: own[0].person_name,
    ...ledgerTotals(buildLedger(own)),
    toCheck: own.reduce((n, s) => n + s.lines.filter((l) => l.status === "sent").length, 0),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Money on a cash slip that no spend or return explains yet. */
export function unexplained(s: PcSlip): number {
  if (s.kind !== "cash" || (s.status !== "with_person" && s.status !== "sent")) return 0;
  const used = s.lines.filter((l) => l.status !== "sent_back").reduce((t, l) => t + Number(l.amount), 0);
  return Math.max(0, paise(Number(s.amount) - used));
}

/**
 * Where a new spend goes: the oldest money still unexplained, else an open claim.
 * Null means a new claim is needed. Money can only be returned against cash still unexplained.
 */
export function slipForNewLine(slips: PcSlip[], returning = false): PcSlip | null {
  const open = slips.filter((s) => inBook(s) && (s.status === "with_person" || s.status === "sent"));
  const holding = open.filter((s) => unexplained(s) > 0)
    .sort((a, b) => Date.parse(a.given_at ?? "") - Date.parse(b.given_at ?? ""))[0];
  if (holding || returning) return holding ?? null;
  return open.find((s) => s.kind === "claim") ?? null;
}

/**
 * What a closed line on the Cash desk says about one person: the notes they hold now (company cash
 * plus booking cash, which cannot be spent) and what is waiting for Accounts to act on.
 */
export function deskLine(
  balance: number, slips: PcSlip[], booking: { amount: number; handover_requested_at: string | null }[],
) {
  const sent = slips.flatMap((s) => s.lines).filter((l) => l.status === "sent");
  const approve = sent.filter((l) => !l.needs_approval);
  const total = (list: { amount: number }[]) => paise(list.reduce((t, l) => t + Number(l.amount), 0));
  const petty = Math.max(0, balance);
  const bookingCash = total(booking);
  return {
    petty, bookingCash, onHand: paise(petty + bookingCash), owed: Math.max(0, -balance),
    toApprove: approve.length, toApproveAmount: total(approve),
    toReceive: booking.filter((b) => b.handover_requested_at).length,
    withAdmin: sent.length - approve.length,
  };
}
