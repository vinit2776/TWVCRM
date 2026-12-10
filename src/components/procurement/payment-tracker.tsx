import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { PRE_APPROVED_PAYER, paymentSteps, type TrackedBill } from "@/lib/procurement/pre-approved-payment";

/** Payment status of a pre-approved bill, for whoever entered it to follow. */
export function PaymentTracker({ bill, holdReason }: { bill: TrackedBill; holdReason?: string | null }) {
  return (
    <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
      <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {paymentSteps(bill).map((step, i) => (
          <li key={step.label} className="flex items-start gap-2" aria-current={step.state === "current" ? "step" : undefined}>
            <span
              className={cn(
                "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold",
                step.state === "done" && "border-green-600 bg-green-600 text-white",
                step.state === "current" && "border-violet-600 bg-white text-violet-700",
                step.state === "upcoming" && "border-gray-300 bg-white text-gray-400",
              )}
            >
              {step.state === "done" ? <Check className="h-3 w-3" aria-hidden /> : i + 1}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium">{step.label}</span>
              <span className="block text-xs text-muted-foreground">{step.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-xs text-muted-foreground">
        Paid by: {PRE_APPROVED_PAYER}
        {holdReason ? ` · Hold reason: ${holdReason}` : ""}
      </p>
    </div>
  );
}
