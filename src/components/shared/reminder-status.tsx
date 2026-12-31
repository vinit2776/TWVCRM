import { CheckCheck, Eye } from "lucide-react";
import { Badge } from "@/components/ui/badge";

const STYLES: Record<string, string> = {
  sent: "bg-emerald-50 text-emerald-700 border-emerald-200",
  delivered: "bg-emerald-100 text-emerald-800 border-emerald-300",
  read: "bg-blue-100 text-blue-800 border-blue-300",
  opened: "bg-teal-100 text-teal-800 border-teal-300",
};
const ICONS: Record<string, typeof Eye> = { delivered: CheckCheck, read: CheckCheck, opened: Eye };

/** How far a customer message got: sent, delivered, read, opened or failed. */
export function ReminderStatus({ status, error, note }: {
  status: string;
  error?: string | null;
  /** When it was delivered and read. */
  note?: string | null;
}) {
  const Icon = ICONS[status];
  return (
    <div className="space-y-0.5">
      <Badge
        className={`flex w-fit items-center gap-1 text-[10px] ${STYLES[status] ?? "bg-red-100 text-red-800 border-red-300"}`}
        title={error || ""}
      >
        {Icon && <Icon className="h-2.5 w-2.5" />} {status.toUpperCase()}
      </Badge>
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
      {error && <p className="max-w-48 break-words text-[11px] text-red-600">{error}</p>}
    </div>
  );
}
