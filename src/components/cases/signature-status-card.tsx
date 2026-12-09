"use client";

import { CheckCircle2, Circle } from "lucide-react";
import {
  companyStamped,
  customerSigned,
  isAwaitingCompanyStamp,
  type SignatureFacts,
} from "@/lib/agreement-signature-state";
import { formatDate } from "@/lib/utils";

/** Who has signed this agreement, and what is still needed. */
export function SignatureStatusCard({ agreement }: { agreement: SignatureFacts }) {
  const us = companyStamped(agreement);
  const them = customerSigned(agreement);
  const rows = [
    {
      who: "The WorkVilla",
      done: us,
      detail: us
        ? [
            agreement.stamp_reference ? `Stamped, ref ${agreement.stamp_reference}` : agreement.leegality_status === "COMPLETED" ? "E-signed" : "Stamped by hand",
            agreement.company_stamped_at ? formatDate(agreement.company_stamped_at) : null,
          ].filter(Boolean).join(" · ")
        : "Not stamped yet",
    },
    {
      who: "Customer",
      done: them,
      detail: them
        ? ["Signed", agreement.customer_signed_at ? formatDate(agreement.customer_signed_at) : null].filter(Boolean).join(" · ")
        : "No signed copy yet",
    },
  ];

  return (
    <div className="rounded-md border p-3 text-sm">
      <p className="mb-2 font-medium">Signatures</p>
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.who} className="flex items-center gap-2">
            {r.done
              ? <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
              : <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />}
            <span className="w-32 shrink-0">{r.who}</span>
            <span className="text-muted-foreground">{r.detail}</span>
          </li>
        ))}
      </ul>
      {isAwaitingCompanyStamp(agreement) && (
        <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
          The customer&apos;s copy is on file. An admin needs to stamp it, or record that it was stamped by hand,
          before the agreement is executed.
        </p>
      )}
    </div>
  );
}
