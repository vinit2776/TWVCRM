"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { BookingAggregator } from "@/lib/aggregator-booking";

const FIELDS = [
  { key: "name", label: "Name *" },
  { key: "company_name", label: "Company name *" },
  { key: "billing_email", label: "Send proformas to *", type: "email" },
  { key: "contact_mobile", label: "Contact mobile *", type: "tel" },
  { key: "gst_number", label: "GST number" },
  { key: "billing_address", label: "Billing address *" },
  { key: "billing_state", label: "State *" },
  { key: "payment_due_days", label: "Payment due after (days)", type: "number" },
] as const;

export function BookingAggregatorDialog({
  aggregator,
  onClose,
  onSaved,
}: {
  aggregator: BookingAggregator | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      FIELDS.map((f) => [f.key, String(aggregator?.[f.key] ?? (f.key === "payment_due_days" ? 7 : ""))]),
    ),
  );
  const [active, setActive] = useState(aggregator?.is_active ?? true);
  const [saving, setSaving] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const res = await fetch(aggregator ? `/api/booking-aggregators/${aggregator.id}` : "/api/booking-aggregators", {
      method: aggregator ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, is_active: active }),
    });
    const json = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      toast.error(json.error || "Couldn't save. Try again.");
      return;
    }
    toast.success("Saved");
    onSaved();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{aggregator ? "Edit booking aggregator" : "Add booking aggregator"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <div key={f.key} className="space-y-1.5">
                <Label htmlFor={`agg-${f.key}`}>{f.label}</Label>
                <Input
                  id={`agg-${f.key}`}
                  type={"type" in f ? f.type : "text"}
                  value={form[f.key]}
                  onChange={(e) => setForm((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Switch id="agg-active" checked={active} onCheckedChange={setActive} />
            <Label htmlFor="agg-active">Active (appears on new bookings)</Label>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
