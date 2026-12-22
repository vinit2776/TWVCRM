"use client";

import { useEffect, useState } from "react";
import { AttachToAccount, type AttachTarget } from "@/components/procurement/attach-to-account";

/** On a bill with no account: attach it to one of the vendor's pre-approved accounts. Shows nothing when there is none. */
export function BillAttachToAccount({ vendorId, billId, onDone }: { vendorId: string; billId: string; onDone: () => void }) {
  const [accounts, setAccounts] = useState<AttachTarget[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(`/api/procurement/vendors/${vendorId}/billing-accounts`).then((r) => r.json()).catch(() => ({})),
      fetch(`/api/procurement/vendors/${vendorId}/recurring-bill-rules`).then((r) => r.json()).catch(() => ({})),
    ]).then(([acc, rules]) => {
      if (cancelled) return;
      const withRule = new Set(((rules.data ?? []) as { account_id?: string | null; status?: string }[])
        .filter((r) => r.account_id && (r.status ?? "active") === "active")
        .map((r) => r.account_id as string));
      setAccounts(((acc.data ?? []) as AttachTarget[]).filter((a) => withRule.has(a.id)));
    });
    return () => { cancelled = true; };
  }, [vendorId]);

  if (!accounts || accounts.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm">
      <p>This bill has no account. If it belongs to a recurring account, attach it.</p>
      <AttachToAccount billIds={[billId]} accounts={accounts} onDone={onDone} buttonLabel="Attach bill" />
    </div>
  );
}
