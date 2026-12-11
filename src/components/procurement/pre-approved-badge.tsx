import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { AUTO_APPROVED_BADGE_CLASS } from "@/lib/constants";

export const PRE_APPROVED_LABEL = "Pre-approved · Auto";

/** Whether a bill skipped manual approval and is on its way to payment (or already paid). */
export function isPreApproved(bill: { auto_approved?: boolean | null; approval_status?: string | null }) {
  return !!bill.auto_approved && (!bill.approval_status || bill.approval_status === "approved");
}

/** The one label for an auto-approved bill, so it reads the same wherever a bill is shown. */
export function PreApprovedBadge({
  bill,
  className,
}: {
  bill: { auto_approved?: boolean | null; approval_status?: string | null };
  className?: string;
}) {
  if (!isPreApproved(bill)) return null;
  return (
    <Badge
      variant="secondary"
      className={cn("w-fit whitespace-nowrap text-[10px] font-medium", AUTO_APPROVED_BADGE_CLASS, className)}
      title="Approved automatically from a pre-approval. It goes straight to payment."
    >
      {PRE_APPROVED_LABEL}
    </Badge>
  );
}
