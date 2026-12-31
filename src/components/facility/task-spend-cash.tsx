"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AttachmentPicker, uploadAttachments } from "@/components/petty-cash/attachments";
import { send, sendLine } from "@/components/petty-cash/slips/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCurrency } from "@/lib/utils";

export interface OpenSlip { id: string; slip_number: string; purpose: string; amount: number; confirm_receipt?: boolean }

/** "I used company cash": adds this ticket spend as a bill on cash the person already holds. */
export function UseCashForm({ prId, prNumber, remaining, defaultDescription, slips, onClose, onSaved }: {
  prId: string; prNumber: string; remaining: number; defaultDescription: string; slips: OpenSlip[];
  onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [slipId, setSlipId] = useState(slips[0]?.id ?? "");
  const [amount, setAmount] = useState(String(remaining));
  const [description, setDescription] = useState(defaultDescription);
  const [files, setFiles] = useState<File[]>([]);
  const [why, setWhy] = useState("");
  const [saving, setSaving] = useState(false);

  if (!slips.length) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm space-y-2">
        <p>You are not holding any company cash. Ask Accounts to record the cash they gave you, then add it here. If you paid with your own money, use the claim instead.</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" asChild><Link href="/petty-cash?tab=my-cash">Open My spends</Link></Button>
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
    );
  }

  const over = Number(amount) > remaining + 0.005;
  const ready = !!slipId && Number(amount) > 0 && !over && description.trim().length >= 3 && (files.length > 0 || why.trim().length >= 3);

  const chosen = slips.find((s) => s.id === slipId);

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await send<{ data: { id: string } }>(`/api/petty-cash/slips/${slipId}/lines`, "POST", {
        kind: files.length ? "bill" : "no_bill", amount: Number(amount), description: `${description.trim()} (${prNumber})`,
        no_bill_reason: files.length ? undefined : why.trim(), task_spend_pr_id: prId,
        received: !!chosen?.confirm_receipt,
      });
      const failed = files.length ? await uploadAttachments(files, { slipLineId: data.id }) : 0;
      if (failed) toast.warning("Saved but not sent: the photo did not upload. Add it on My spends, then press Submit.");
      else if (await sendLine(slipId, data.id, !!chosen?.confirm_receipt)) toast.success("Sent to Accounts.");
      else toast.warning("Saved but not sent. Press Submit on My spends.");
      await onSaved();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not add it"); }
    finally { setSaving(false); }
  };

  return (
    <div className="rounded-md border border-teal-200 bg-teal-50/50 p-3 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label>Which cash did you use?</Label>
          <Select value={slipId} onValueChange={setSlipId}>
            <SelectTrigger className="w-full" aria-label="Which cash"><SelectValue /></SelectTrigger>
            <SelectContent>
              {slips.map((s) => <SelectItem key={s.id} value={s.id}>{s.slip_number} · {formatCurrency(s.amount)} · {s.purpose}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="cash-amount">Amount you spent (₹)</Label>
          <Input id="cash-amount" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="cash-desc">What it was for</Label>
          <Input id="cash-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <AttachmentPicker files={files} onChange={setFiles} label="Bill or receipt" help="Photo or PDF." />
      {!files.length && (
        <div className="space-y-1">
          <Label htmlFor="cash-why">No bill? Say why</Label>
          <Input id="cash-why" value={why} onChange={(e) => setWhy(e.target.value)} />
        </div>
      )}
      {over && <p className="text-sm text-red-700">Only {formatCurrency(remaining)} of the approval is left. Ask the approver to approve the extra first.</p>}
      {chosen?.confirm_receipt && (
        <p className="text-sm text-amber-800">
          Adding this also confirms you received {formatCurrency(chosen.amount)}. If you did not, do not add it: tell Accounts.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!ready || saving} onClick={save}>
          {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
          {chosen?.confirm_receipt ? `Yes, I received ${formatCurrency(chosen.amount)} · add to my cash` : "Add to my cash"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}
