"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AttachmentPicker, uploadAttachments } from "@/components/petty-cash/attachments";
import { returnLimit, type PcLineKind, type PcSlip } from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";
import { send, sendLine } from "./shared";

const CHOICES: { kind: PcLineKind; label: string }[] = [
  { kind: "bill", label: "I have a bill" },
  { kind: "payment_proof", label: "Only a payment screenshot" },
  { kind: "no_bill", label: "No bill" },
  { kind: "return", label: "Returning money" },
];

/** One spend (or money going back) on a slip, sent to Accounts as soon as it is added. */
export function AddLineForm({ slip, confirmFirst, onDone, onClose, initialKind = "bill", canReturn }: {
  slip: PcSlip; initialKind?: PcLineKind; confirmFirst: boolean; canReturn: boolean; onDone: () => void; onClose: () => void;
}) {
  const [kind, setKind] = useState<PcLineKind>(initialKind);
  const [amount, setAmount] = useState("");
  const [what, setWhat] = useState("");
  const [why, setWhy] = useState("");
  const [via, setVia] = useState<"cash" | "transfer">("cash");
  const [reference, setReference] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const isReturn = kind === "return";
  const left = returnLimit(slip.amount, slip.lines);

  const save = async () => {
    const value = parseFloat(amount);
    if (!value || value <= 0) return toast.error("Enter the amount.");
    if (!isReturn && !what.trim()) return toast.error("Say what it was for.");
    if (kind === "no_bill" && !why.trim()) return toast.error("Say why there is no bill.");
    if (isReturn && via === "transfer" && !reference.trim()) return toast.error("Enter the transfer reference.");
    setSaving(true);
    try {
      const { data } = await send<{ data: { id: string } }>(`/api/petty-cash/slips/${slip.id}/lines`, "POST", {
        kind, amount: value, description: what.trim() || undefined,
        no_bill_reason: kind === "no_bill" ? why.trim() : undefined,
        return_via: isReturn ? via : undefined,
        reference: isReturn && via === "transfer" ? reference.trim() : undefined,
        received: confirmFirst,
      });
      const failed = files.length ? await uploadAttachments(files, { slipLineId: data.id }) : 0;
      // A photo that did not upload keeps the line unsent, so it can still be attached.
      if (failed) toast.warning("Saved but not sent: the photo did not upload. Add it on the line, then press Submit.");
      else if (await sendLine(slip.id, data.id, confirmFirst)) toast.success("Sent to Accounts.");
      else toast.warning("Saved but not sent. Press Submit to send it to Accounts.");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg bg-muted/50 p-3 space-y-3">
      <div className="flex flex-wrap gap-2">
        {CHOICES.filter((c) => c.kind !== "return" || canReturn).map((c) => (
          <Button key={c.kind} type="button" size="sm" variant={kind === c.kind ? "default" : "outline"} onClick={() => { setKind(c.kind); setFiles([]); }}>
            {c.label}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`amt-${slip.id}`}>Amount (₹)</Label>
          <Input id={`amt-${slip.id}`} type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)}
            placeholder={isReturn ? `Up to ${formatCurrency(left)}` : undefined} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`what-${slip.id}`}>{isReturn ? "Note (optional)" : "What it was for"}</Label>
          <Input id={`what-${slip.id}`} value={what} onChange={(e) => setWhat(e.target.value)}
            placeholder={isReturn ? "" : kind === "no_bill" ? "e.g. Loading labour" : "e.g. Goods auto"} />
        </div>
      </div>
      {kind === "no_bill" && (
        <div className="space-y-1">
          <Label htmlFor={`why-${slip.id}`}>Why is there no bill?</Label>
          <Input id={`why-${slip.id}`} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. The loader does not give receipts" />
        </div>
      )}
      {isReturn && (
        <div className="flex flex-wrap items-end gap-2">
          <Button type="button" size="sm" variant={via === "cash" ? "default" : "outline"} onClick={() => setVia("cash")}>Cash to Accounts</Button>
          <Button type="button" size="sm" variant={via === "transfer" ? "default" : "outline"} onClick={() => setVia("transfer")}>Transfer to the company</Button>
          {via === "transfer" && <Input className="max-w-xs" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transfer reference" />}
        </div>
      )}
      {(kind === "bill" || kind === "payment_proof") && (
        <AttachmentPicker files={files} onChange={setFiles}
          label={kind === "bill" ? "Photo or PDF of the bill" : "UPI or bank screenshot"}
          help="You can send it without one, but Accounts may reject it." />
      )}
      {confirmFirst && (
        <p className="text-sm text-amber-800">
          Sending this also confirms you received {formatCurrency(slip.amount)}. If you did not, do not send it: tell Accounts.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={save} disabled={saving}>{saving ? "Sending…" : confirmFirst ? `Yes, I received ${formatCurrency(slip.amount)} · send to Accounts` : "Send to Accounts"}</Button>
        <Button size="sm" variant="outline" onClick={onClose} disabled={saving}>Close</Button>
      </div>
    </div>
  );
}
