"use client";

/** How a customer's follow-up stands: the badge and the last attempt by a person. */

import { Badge } from "@/components/ui/badge";
import type { CallStatus, LastContact } from "@/lib/collection-calls";
import { formatDate } from "@/lib/utils";

const DAY = 86_400_000;
export function ago(at: string): string {
  const days = Math.floor((Date.now() - Date.parse(at)) / DAY);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

export function CallStatusBadge({ status }: { status: CallStatus }) {
  const date = status.date ? formatDate(status.date) : "";
  const look = {
    today: ["border-amber-200 bg-amber-50 text-amber-800", `Call due ${date}`],
    broken: ["border-red-200 bg-red-50 text-red-700", `Promise missed ${date}`],
    promised: ["border-emerald-200 bg-emerald-50 text-emerald-700", `Promised ${date}`],
    later: ["", `Next call ${date}`],
    never: ["border-blue-200 bg-blue-50 text-blue-700", "Never called"],
  } as const;
  if (status.key === "nophone" || status.key === "none") return null;
  const [className, text] = look[status.key];
  return <Badge variant="outline" className={`text-[10px] ${className}`}>{text}</Badge>;
}

export function LastContactLine({ last, reminderAt }: { last: LastContact | null | undefined; reminderAt?: string | null }) {
  return (
    <div className="text-xs">
      {last ? (
        <div title={formatDate(last.at)}>
          <span className="font-semibold">{ago(last.at)}</span>
          <span className="text-muted-foreground"> · {last.by ?? "Someone"} · {last.label}</span>
        </div>
      ) : (
        <div className="text-muted-foreground">No call or email yet</div>
      )}
      {reminderAt && <div className="text-muted-foreground">Auto reminder {ago(reminderAt)}</div>}
    </div>
  );
}
