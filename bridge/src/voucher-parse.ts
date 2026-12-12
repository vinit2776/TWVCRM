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

/**
 * The voucher's headline amount: the party ledger's own entry (absolute
 * value). The first <AMOUNT> in a sales voucher is the pre-tax item line, so
 * using it would make every invoice look short by its GST. Returns null when
 * the party entry can't be found, so the caller can fall back.
 */
export function extractPartyAmount(voucherXml: string, partyName: string | null): number | null {
  if (!partyName) return null;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const want = norm(partyName);
  for (const m of voucherXml.matchAll(/<(ALL)?LEDGERENTRIES\.LIST>([\s\S]*?)<\/(?:ALL)?LEDGERENTRIES\.LIST>/gi)) {
    const entry = m[2];
    const name = entry.match(/<LEDGERNAME>([\s\S]*?)<\/LEDGERNAME>/i)?.[1];
    if (!name || norm(name) !== want) continue;
    const amt = entry.match(/<AMOUNT>([\s\S]*?)<\/AMOUNT>/i)?.[1];
    const n = amt ? Number(amt.replace(/[^\d.-]/g, "")) : NaN;
    if (Number.isFinite(n)) return Math.abs(n);
  }
  return null;
}
