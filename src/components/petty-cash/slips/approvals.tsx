"use client";

import { useState } from "react";
import { Paperclip } from "lucide-react";
import { toast } from "sonner";
import { AttachmentDialog } from "@/components/petty-cash/attachments";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useFetch } from "@/hooks/use-fetch";
import type { PcSlipLine } from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";
import { send } from "./shared";

interface Item { slip_id: string; person_name: string; line: PcSlipLine }

/** Large spends waiting for this admin or manager. Renders nothing when there are none. */
export function SpendApprovals({ onDecided }: { onDecided: () => void }) {
  const { data, refetch } = useFetch<Item[]>("/api/petty-cash/slips/approvals", {
    initialData: [],
    select: (json) => (json as unknown as { items: Item[] }).items ?? [],
  });
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [bill, setBill] = useState<PcSlipLine | null>(null);

  if (!data.length) return null;

  const decide = async (item: Item, approve: boolean) => {
    setBusy(true);
    try {
      await send(`/api/petty-cash/slips/${item.slip_id}/lines/${item.line.id}/approve`, "POST", { approve, note: approve ? undefined : note.trim() });
      toast.success(approve ? "Approved. Accounts can now account it." : "Rejected.");
      setRejecting(null); setNote("");
      refetch();
      onDecided();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  };

  return (
    <Card className="border-purple-300"><CardContent className="space-y-2 pt-6">
      <p className="text-sm font-medium">Spends waiting for your approval</p>
      <ul className="divide-y text-sm">
        {data.map((item) => (
          <li key={item.line.id} className="space-y-2 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p>{item.line.description} · <strong>{formatCurrency(item.line.amount)}</strong></p>
                <p className="text-xs text-muted-foreground">{item.person_name} · {formatDate(item.line.created_at)}{item.line.attachment_count ? "" : " · no bill attached"}</p>
              </div>
              <div className="flex gap-2">
                {item.line.attachment_count > 0 && <Button size="sm" variant="outline" onClick={() => setBill(item.line)}><Paperclip className="mr-1 h-3 w-3" />Bill</Button>}
                <Button size="sm" disabled={busy} onClick={() => decide(item, true)}>Approve</Button>
                <Button size="sm" variant="outline" className="text-red-600" disabled={busy} onClick={() => { setRejecting(item.line.id); setNote(""); }}>Reject</Button>
              </div>
            </div>
            {rejecting === item.line.id && (
              <div className="flex flex-wrap gap-2">
                <Input className="max-w-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why? The person reads this." aria-label="Reason" />
                <Button size="sm" variant="destructive" disabled={busy || note.trim().length < 3} onClick={() => decide(item, false)}>Reject it</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {bill && (
        <AttachmentDialog open onOpenChange={(o) => !o && setBill(null)} title={bill.description}
          description={`${formatCurrency(bill.amount)} claimed. Check the amount on it.`} target={{ slipLineId: bill.id }}
          canAdd={false} canRemove={() => false} addLabel="" emptyText="Nothing is attached to this line." />
      )}
    </CardContent></Card>
  );
}
