export interface CandidateBill {
  id: string;
  vendor_id: string;
  billing_account_id: string | null;
  invoice_date: string;
  total_amount: number;
}

export interface RecurringCandidate {
  vendor_id: string;
  account_id: string | null;
  months: number;
  typical_amount: number;
  latest_bill_id: string;
  latest_invoice_date: string;
  bill_ids: string[];
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Bills that look like one recurring charge: the same vendor and account billing a similar
 * amount in at least `minMonths` different months. Accounts that already have an active
 * pre-approval, vendors still holding an unmapped vendor-wide one, and groups marked
 * "Not recurring" are left out.
 */
/** One suggestion per vendor and account; bills with no account form their own. */
export const candidateKey = (vendorId: string, accountId: string | null) => `${vendorId}|${accountId ?? ""}`;

export function findRecurringCandidates(
  bills: CandidateBill[],
  opts: { activeAccountIds: Set<string>; vendorsWithUnmappedRule: Set<string>; dismissedKeys?: Set<string>; minMonths?: number; spread?: number },
): RecurringCandidate[] {
  const minMonths = opts.minMonths ?? 2;
  const spread = opts.spread ?? 0.2;
  const groups = new Map<string, CandidateBill[]>();
  for (const b of bills) {
    if (b.billing_account_id && opts.activeAccountIds.has(b.billing_account_id)) continue;
    if (!b.billing_account_id && opts.vendorsWithUnmappedRule.has(b.vendor_id)) continue;
    const key = candidateKey(b.vendor_id, b.billing_account_id);
    if (opts.dismissedKeys?.has(key)) continue;
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }

  const out: RecurringCandidate[] = [];
  for (const group of groups.values()) {
    const mid = median(group.map((b) => Number(b.total_amount)));
    if (!(mid > 0)) continue;
    const similar = group.filter((b) => Math.abs(Number(b.total_amount) - mid) <= mid * spread);
    const months = new Set(similar.map((b) => b.invoice_date.slice(0, 7)));
    if (months.size < minMonths) continue;
    const newest = [...similar].sort((a, b) => b.invoice_date.localeCompare(a.invoice_date))[0];
    out.push({
      vendor_id: newest.vendor_id,
      account_id: newest.billing_account_id,
      months: months.size,
      typical_amount: Math.round(mid * 100) / 100,
      latest_bill_id: newest.id,
      latest_invoice_date: newest.invoice_date,
      bill_ids: similar.map((b) => b.id),
    });
  }
  return out.sort((a, b) => b.months - a.months || b.latest_invoice_date.localeCompare(a.latest_invoice_date));
}
