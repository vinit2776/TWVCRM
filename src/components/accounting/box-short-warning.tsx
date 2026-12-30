"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { boxShortfall } from "@/lib/petty-cash-box";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";

/** Says when a cash payment is more than the petty cash box holds. It warns and never blocks. */
export function BoxShortWarning({ amount }: { amount: number }) {
  const [box, setBox] = useState<{ balance: number; role: string } | null>(null);

  useEffect(() => {
    let live = true;
    // No warning if the balance cannot be read: the payment itself does not depend on it.
    fetch("/api/petty-cash/box/balance")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setBox(d); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const short = box ? boxShortfall(box.balance, amount) : 0;
  if (!box || !short) return null;

  return (
    <div role="alert" className="col-span-full flex gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        The petty cash box has {formatCurrency(box.balance)}, which is {formatCurrency(short)} short of this payment.
        You can still record it, and the box will show a minus balance.{" "}
        {canHandleCash(box.role)
          ? <Link href="/petty-cash?tab=cash-desk" target="_blank" className="font-medium underline">Request more cash on the Cash desk</Link>
          : "Ask Accounts to request more cash."}
      </p>
    </div>
  );
}
