"use client";

import { useState } from "react";
import { Paperclip } from "lucide-react";
import { toast } from "sonner";
import { AttachmentDialog, AttachmentPicker, uploadAttachments } from "@/components/petty-cash/attachments";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { PcSlip, PcSlipLine } from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useHeads } from "./checking";
import { send, VoucherFill } from "./shared";

/** Accounts pays something straight from the box: no slip to a person, no admin check of the bill. */
export function BoxSpendDialog({ open, onOpenChange, onDone, leftThisMonth, approvalAbove }: {
  open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void; leftThisMonth: number; approvalAbove: number;
}) {
  const heads = useHeads();
  const [amount, setAmount] = useState("");
  const [what, setWhat] = useState("");
  const [head, setHead] = useState("");
  const [voucher, setVoucher] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const value = parseFloat(amount) || 0;
  const over = value > 0 && value > leftThisMonth;
  const waits = over || value > approvalAbove;

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await send<{ data: { line_id: string; status: string } }>("/api/petty-cash/slips/box-spends", "POST", {
        amount: value, purpose: what.trim(), head_id: head, has_bill: files.length > 0, voucher_no: waits ? undefined : voucher.trim(),
      });
      const failed = files.length ? await uploadAttachments(files, { slipLineId: data.line_id }) : 0;
      if (failed) toast.warning("Recorded, but the photo did not upload. Press \"Add photo\" under Spent from box.");
      else toast.success(data.status === "waiting_admin" ? "Sent to admin. Do not pay until it is approved." : "Recorded.");
      setAmount(""); setWhat(""); setHead(""); setFiles([]); setVoucher("");
      onOpenChange(false);
      onDone();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not record it"); }
    finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Spend from box</DialogTitle>
          <DialogDescription>For money you pay out yourself. To hand cash to someone else, use Give petty cash.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="spend-amount">Amount (₹)</Label>
          <Input id="spend-amount" type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="spend-what">What it was for</Label>
          <Input id="spend-what" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="e.g. Drinking water cans" />
        </div>
        <div className="space-y-1">
          <Label>Accounting head</Label>
          <Select value={head} onValueChange={setHead}>
            <SelectTrigger><SelectValue placeholder="Choose a head" /></SelectTrigger>
            <SelectContent>
              {heads.data.filter((h) => h.is_active).map((h) => <SelectItem key={h.id} value={h.id}>{h.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {!waits && (
          <div className="space-y-1">
            <Label htmlFor="spend-voucher">Tally voucher number</Label>
            <Input id="spend-voucher" value={voucher} onChange={(e) => setVoucher(e.target.value)} placeholder="Enter it in Tally first, e.g. PV-231" />
          </div>
        )}
        <AttachmentPicker files={files} onChange={setFiles} label="Bill photo or PDF" help="You can also add it later." />
        {over && (
          <p className="rounded-md bg-amber-50 text-amber-800 text-sm px-3 py-2">
            This goes {formatCurrency(value - leftThisMonth)} past the monthly limit. An admin must approve before you pay.
          </p>
        )}
        {!over && waits && (
          <p className="rounded-md bg-amber-50 text-amber-800 text-sm px-3 py-2">Above {formatCurrency(approvalAbove)}, an admin must approve before you pay.</p>
        )}
        <Button disabled={saving || (!waits && !voucher.trim()) || value <= 0 || what.trim().length < 3 || !head} onClick={save}>
          {saving ? "Saving…" : waits ? "Send to admin" : "Record spend"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

const STATE: Partial<Record<PcSlip["status"], [string, string]>> = {
  waiting_admin: ["Waiting for admin", "bg-amber-100 text-amber-800"],
  ready: ["Approved · pay it above", "bg-blue-100 text-blue-800"],
  rejected: ["Rejected by admin", "bg-red-100 text-red-800"],
  cancelled: ["Cancelled", "bg-gray-100 text-gray-600"],
};

export function BoxSpends({ slips, onChanged, emptyText }: { slips: PcSlip[]; onChanged: () => void; emptyText?: string }) {
  const [cancelling, setCancelling] = useState<PcSlip | null>(null);
  const [reason, setReason] = useState("");
  const [proofOf, setProofOf] = useState<{ line: PcSlipLine; locked: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const spends = slips.filter((s) => s.kind === "box");

  const cancel = async () => {
    if (!cancelling) return;
    setBusy(true);
    try {
      await send(`/api/petty-cash/slips/${cancelling.id}`, "PATCH", { action: "cancel_spend", reason: reason.trim() });
      toast.success(cancelling.given_at ? "Cancelled. The money is back in the box." : "Cancelled.");
      setCancelling(null); setReason("");
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not cancel"); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <CardContent className="divide-y pt-4">
        {spends.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{emptyText ?? "Nothing has been spent straight from the box."}</p>}
        {spends.map((s) => {
          const line = s.lines[0];
          const dead = s.status === "cancelled" || s.status === "rejected";
          const posted = !!line?.voucher_no;
          const state = STATE[s.status];
          return (
            <div key={s.id} className={`flex flex-wrap items-start justify-between gap-3 py-3 text-sm ${dead ? "opacity-60" : ""}`}>
              <div className="min-w-0">
                <p className="font-medium">
                  {s.purpose}{" "}
                  {line && <Badge variant="secondary" className={`text-xs ${line.kind === "bill" ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>{line.kind === "bill" ? "Bill" : "No bill"}</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">{s.slip_number} · {line?.head_name} · entered by {s.created_by_name} · {formatDate(s.given_at ?? s.due_date)}</p>
                {dead && s.decision_note && <p className="text-xs text-red-600">{s.decision_note}</p>}
                {posted && <p className="text-xs text-muted-foreground">Tally {line.voucher_no}</p>}
                {!posted && line?.status === "accepted" && <VoucherFill lineId={line.id} onChanged={onChanged} />}
                {line?.kind === "bill" && line.attachment_count === 0 && !dead && (
                  <p className="text-xs text-amber-700">No photo attached. Press &quot;Add photo&quot; to attach it.</p>
                )}
                {line && (!dead || line.attachment_count > 0) && (
                  <Button size="sm" variant="ghost" className="h-7 px-1 text-xs" onClick={() => setProofOf({ line, locked: dead })}>
                    <Paperclip className="h-3 w-3 mr-1" />{line.attachment_count > 0 ? `View (${line.attachment_count})` : "Add photo"}
                  </Button>
                )}
              </div>
              <div className="text-right space-y-1">
                <p className={`font-semibold ${dead ? "line-through" : ""}`}>{formatCurrency(s.amount)}</p>
                {state && <Badge variant="secondary" className={`text-xs ${state[1]}`}>{state[0]}</Badge>}
                {!dead && <div><Button size="sm" variant="outline" onClick={() => setCancelling(s)}>Cancel entry</Button></div>}
              </div>
            </div>
          );
        })}
      </CardContent>
      <Dialog open={!!cancelling} onOpenChange={(o) => !o && setCancelling(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel this entry</DialogTitle>
            <DialogDescription>
              {cancelling?.given_at ? `${formatCurrency(cancelling.amount)} goes back into the box. ` : ""}The entry stays on record with your reason.{cancelling?.lines[0]?.voucher_no ? ` Reverse ${cancelling.lines[0].voucher_no} in Tally.` : ""}
            </DialogDescription>
          </DialogHeader>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is it wrong?" />
          <Button variant="destructive" disabled={busy || reason.trim().length < 3} onClick={cancel}>Cancel entry</Button>
        </DialogContent>
      </Dialog>
      {proofOf && (
        <AttachmentDialog
          open
          onOpenChange={(o) => { if (!o) { setProofOf(null); onChanged(); } }}
          title={proofOf.line.description}
          description="The bill for this spend."
          target={{ slipLineId: proofOf.line.id }}
          canAdd={!proofOf.locked}
          canRemove={() => false}
          addLabel="Add a photo or PDF"
          emptyText="Nothing is attached."
        />
      )}
    </Card>
  );
}
