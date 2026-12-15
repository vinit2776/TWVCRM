"use client";

import { ArrowRight, Check, CheckCircle2 } from "lucide-react";

export interface ReceiptNext {
  /** What is left, in one sentence. Leave out `label` when nothing is left. */
  text: string;
  label?: string;
  onGo?: () => void;
}

/**
 * The receipt after a click: what was done, where it went, and the next step
 * with a button to it. It stays until the person closes it.
 */
export function ActionReceipt({
  title,
  detail,
  next,
  onDismiss,
}: {
  title: React.ReactNode;
  detail?: React.ReactNode;
  next?: ReceiptNext;
  onDismiss: () => void;
}) {
  const finished = next && !next.label;
  return (
    <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-900 flex items-start gap-3">
      <CheckCircle2 className="h-4 w-4 mt-0.5 flex-shrink-0 text-green-600" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{title}</p>
        {detail && <p className="text-xs text-green-800">{detail}</p>}
        {next && (
          <div className={`mt-1 flex flex-wrap items-center gap-2 rounded-md px-2 py-1.5 text-xs ${finished ? "bg-green-100 text-green-900" : "bg-amber-50 border border-amber-200 text-amber-900"}`}>
            <span className="font-semibold">{finished ? "Done:" : "Next:"}</span>
            <span className="min-w-0 flex-1">{next.text}</span>
            {next.label && next.onGo && (
              <button
                type="button"
                onClick={next.onGo}
                className="inline-flex items-center gap-1 rounded bg-[#015E65] px-2 py-1 text-white hover:opacity-90"
              >
                {next.label} <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-green-300 text-green-800 hover:bg-green-100 flex-shrink-0"
      >
        <Check className="h-3 w-3" /> Dismiss
      </button>
    </div>
  );
}
