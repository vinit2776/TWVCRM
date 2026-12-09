export interface AttachBill {
  id: string;
  vendor_id: string;
  billing_account_id: string | null;
  approval_status: string;
}

export interface AttachSplit {
  ok: string[];
  skipped: { id: string; reason: string }[];
}

/**
 * Which bills may be attached to an account: same vendor, not rejected or withdrawn, and not
 * already on a different account. Moving a bill between accounts is a correction, done through
 * the bill's own recurring setup, not here.
 */
export function splitAttachable(bills: AttachBill[], account: { id: string; vendor_id: string }): AttachSplit {
  const out: AttachSplit = { ok: [], skipped: [] };
  for (const b of bills) {
    if (b.vendor_id !== account.vendor_id) out.skipped.push({ id: b.id, reason: "different vendor" });
    else if (b.approval_status === "rejected" || b.approval_status === "withdrawn") out.skipped.push({ id: b.id, reason: "rejected or withdrawn" });
    else if (b.billing_account_id === account.id) out.skipped.push({ id: b.id, reason: "already on this account" });
    else if (b.billing_account_id) out.skipped.push({ id: b.id, reason: "already on another account" });
    else out.ok.push(b.id);
  }
  return out;
}
