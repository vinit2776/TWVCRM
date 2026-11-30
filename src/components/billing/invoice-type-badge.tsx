import { Badge } from "@/components/ui/badge";
import { INVOICE_TYPE_COLORS, INVOICE_TYPE_LABELS, describeInvoiceType, type InvoiceType } from "@/lib/invoice-type";

/** Renders nothing when there is no invoice type to show, so rows without that choice stay clean.
 *  `stamped` = type recorded when the invoice was raised; `mode` + `from` = today's setting. */
export function InvoiceTypeBadge({ stamped, mode, from, className = "" }: { stamped?: string | null; mode?: string | null; from?: string; className?: string }) {
  const isType = (v: unknown): v is InvoiceType => v === "proforma_first" || v === "gst_direct";
  const d = describeInvoiceType(isType(stamped) ? stamped : null, isType(mode) ? { type: mode, from: from ?? "the setting" } : null);
  if (!d) return null;
  return (
    <Badge variant="outline" className={`text-[10px] ${INVOICE_TYPE_COLORS[d.type]} ${className}`} title={d.tip}>
      {INVOICE_TYPE_LABELS[d.type]}
    </Badge>
  );
}
