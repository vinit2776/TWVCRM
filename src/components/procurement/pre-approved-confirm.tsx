import { AlertTriangle, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/utils";
import { PRE_APPROVED_PAYER, batchWhenText } from "@/lib/procurement/pre-approved-payment";

/** Shown before saving a bill that will skip approval, so the person entering it knows where it goes. */
export function PreApprovedConfirm({
  open,
  onOpenChange,
  onConfirm,
  amount,
  gst,
  batchType,
  notes = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /** Amount before GST. */
  amount: number;
  gst: number;
  batchType?: string | null;
  /** Differences found against the uploaded invoice. */
  notes?: string[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-violet-900">
            <ShieldCheck className="h-5 w-5" /> This bill is pre-approved
          </DialogTitle>
          <DialogDescription>
            It should go straight to payment with no approval. If it looks like a bill already entered, it is sent for approval
            instead, and you are told after saving.
          </DialogDescription>
        </DialogHeader>
        <dl className="space-y-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Amount to be paid</dt>
            <dd className="font-semibold">
              {formatCurrency(amount + gst)}
              {gst > 0 && <span className="font-normal text-muted-foreground"> ({formatCurrency(amount)} + GST {formatCurrency(gst)})</span>}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Who pays it</dt>
            <dd>{PRE_APPROVED_PAYER}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">When</dt>
            <dd>{batchWhenText(batchType)}</dd>
          </div>
        </dl>
        {gst <= 0 && (
          <p className="flex items-start gap-2 rounded border border-red-200 bg-red-50 px-2.5 py-2 text-sm text-red-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            No GST is entered. If the invoice charges GST, the payment will be short. Add it before it is paid.
          </p>
        )}
        {notes.map((note) => (
          <p key={note} className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {note}
          </p>
        ))}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Go back</Button>
          <Button onClick={onConfirm}>Save and send to payment</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
