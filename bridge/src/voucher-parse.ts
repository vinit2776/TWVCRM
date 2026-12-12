/**
 * Pure parsing helpers for the read-only snapshot poller (no Tally I/O, so
 * they can be unit-tested with inline XML).
 */

export type VoucherKind = "sales" | "receipt" | "credit_note";

/**
 * Maps a Tally VOUCHERTYPENAME to the kind the CRM mirrors.
 *
 * Our sales vouchers are the SDIPL-REG / SDIPL-UNREG series, whose names do
 * not contain "sales" or "invoice" — matching only those words silently
 * dropped every invoice from the snapshot. Credit notes are checked first so
 * a "CREDIT NOTE-REG" type is never mistaken for a sale.
 */
export function classifyVoucherKind(voucherTypeName: string): VoucherKind | null {
  const t = voucherTypeName.trim().toLowerCase();
  if (t.includes("credit note")) return "credit_note";
  if (t.includes("receipt")) return "receipt";
  if (t.includes("sales") || t.includes("invoice") || t.startsWith("sdipl")) return "sales";
  return null;
}

/**
 * Invoice numbers a receipt / credit note clears: the <NAME> of every
 * bill allocation whose BILLTYPE is "Agst Ref". Empty allocation lists and
 * "New Ref" allocations (a bill being created, not cleared) are ignored.
 * De-duplicated, in document order.
 */
export function extractAgainstRefs(voucherXml: string): string[] {
  const refs: string[] = [];
  for (const m of voucherXml.matchAll(/<BILLALLOCATIONS\.LIST>([\s\S]*?)<\/BILLALLOCATIONS\.LIST>/gi)) {
    const body = m[1];
    const type = body.match(/<BILLTYPE>([\s\S]*?)<\/BILLTYPE>/i)?.[1]?.trim().toLowerCase();
    if (type !== "agst ref") continue;
    const name = body.match(/<NAME>([\s\S]*?)<\/NAME>/i)?.[1]?.trim();
    if (name && !refs.includes(name)) refs.push(name);
  }
  return refs;
}
