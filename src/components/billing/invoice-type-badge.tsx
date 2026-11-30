import { Badge } from "@/components/ui/badge";
import { INVOICE_TYPE_COLORS, INVOICE_TYPE_HINTS, INVOICE_TYPE_LABELS, type InvoiceType } from "@/lib/invoice-type";

/** Renders nothing when the mode is unknown, so rows without an invoice-type choice stay clean. */
export function InvoiceTypeBadge({ mode, from, className = "" }: { mode?: string | null; from?: string; className?: string }) {
  if (mode !== "proforma_first" && mode !== "gst_direct") return null;
  const type: InvoiceType = mode;
  return (
    <Badge
      variant="outline"
      className={`text-[10px] ${INVOICE_TYPE_COLORS[type]} ${className}`}
      title={`${INVOICE_TYPE_HINTS[type]}${from ? ` Set on ${from}.` : ""}`}
    >
      {INVOICE_TYPE_LABELS[type]}
    </Badge>
  );
}
