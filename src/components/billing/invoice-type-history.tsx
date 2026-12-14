"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, History } from "lucide-react";
import { INVOICE_TYPE_LABELS, type InvoiceType } from "@/lib/invoice-type";
import { formatDate } from "@/lib/utils";

interface Entry { id: string; at: string; by: string | null; from: string | null; to: string }

const label = (m: string | null) => (m && m in INVOICE_TYPE_LABELS ? INVOICE_TYPE_LABELS[m as InvoiceType] : "—");

/** Who changed the invoice-type setting, when, and from what. Collapsed by default.
 *  Pass `refreshKey` (e.g. the current mode) so a change just made shows up at once. */
export function InvoiceTypeHistory({ entityType, entityId, refreshKey }: { entityType: "aggregator" | "contract" | "case"; entityId: string; refreshKey?: string | null }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    fetch(`/api/billing-mode-history?entity_type=${entityType}&entity_id=${entityId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => { if (live) setEntries(j.data ?? []); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [entityType, entityId, refreshKey]);

  if (failed) return null; // history is a nicety; never get in the way of the setting itself
  const count = entries?.length ?? 0;

  return (
    <div className="pt-1">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
        <History className="h-3 w-3" />
        Change history{entries ? ` (${count})` : ""}
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
      </button>
      {open && (
        <ul className="mt-1.5 space-y-1 border-l pl-3">
          {entries === null ? (
            <li className="text-[11px] text-muted-foreground">Loading…</li>
          ) : count === 0 ? (
            <li className="text-[11px] text-muted-foreground">No changes recorded since this setting started being tracked.</li>
          ) : (
            entries.map((e) => (
              <li key={e.id} className="text-[11px]">
                <span className="font-medium">{e.from ? `${label(e.from)} → ${label(e.to)}` : `Set to ${label(e.to)}`}</span>
                <span className="text-muted-foreground"> · {e.by ?? "Unknown user"} · {formatDate(e.at)} {new Date(e.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
