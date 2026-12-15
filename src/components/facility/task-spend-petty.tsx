"use client";

// Pay an approved task spend (no PO) from the person's own petty cash. The expense is logged in
// Petty Cash and keeps its normal petty cash approval; it names the spend it pays.

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AttachmentPicker, uploadAttachments } from "@/components/petty-cash/attachments";
import { usePettyCashCategories } from "@/hooks/use-petty-cash";
import { todayIst } from "@/lib/payment-dates";
import { formatCurrency } from "@/lib/utils";

const NO_CATEGORY = "none";

export function PettyForm({
  prId,
  prNumber,
  remaining,
  defaultDescription,
  onClose,
  onSaved,
}: {
  prId: string;
  prNumber: string;
  remaining: number;
  defaultDescription: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { data: categories } = usePettyCashCategories();
  const [amount, setAmount] = useState(String(remaining));
  const [date, setDate] = useState(todayIst());
  const [category, setCategory] = useState(NO_CATEGORY);
  const [description, setDescription] = useState(defaultDescription);
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);

  const over = Number(amount) > remaining + 0.005;
  const ready = Number(amount) > 0 && !over && !!date && description.trim().length >= 3;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/petty-cash/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          amount: Number(amount),
          category_id: category !== NO_CATEGORY ? category : undefined,
          description: `${description.trim()} (${prNumber})`,
          task_spend_pr_id: prId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? "Could not log the expense");
        return;
      }
      const failed = files.length && json.data?.id ? await uploadAttachments(files, { entryId: json.data.id }) : 0;
      if (failed) toast.warning(`Expense logged, but ${failed} file${failed > 1 ? "s" : ""} did not upload. Add the bill from Petty Cash → My Expenses.`);
      else toast.success("Logged in petty cash and sent to your manager for approval");
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-md border border-teal-200 bg-teal-50/50 p-3 space-y-3">
      <p className="text-sm">
        Paying this from your petty cash? Log it here with the bill. It goes to your manager like any petty cash expense (a second approval from the usual amount),
        and this task shows where it is. You can log up to {formatCurrency(remaining)} more against this approval.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="pc-amount">Amount you spent (₹)</Label>
          <Input id="pc-amount" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="pc-date">Date</Label>
          <Input id="pc-date" type="date" max={todayIst()} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Category (optional)</Label>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="w-full" aria-label="Category"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_CATEGORY}>No category</SelectItem>
              {categories.filter((c) => c.is_active).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="pc-desc">What it was for</Label>
          <Input id="pc-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <AttachmentPicker files={files} onChange={setFiles} label="Bill or receipt" help="Photo or PDF. Your manager checks it before approving." />
      {over && <p className="text-sm text-red-700">Only {formatCurrency(remaining)} of the approval is left. Ask the approver to approve the extra first.</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={!ready || saving} onClick={save}>
          {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Log in petty cash
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}
