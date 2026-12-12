"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FileAttachment, FileDropzone, uploadFile } from "@/components/procurement/file-picker";
import { CYCLE_UNIT_LABEL } from "@/lib/procurement/amc-billing";
import { cycleSpan, outsideCycleWarning } from "@/lib/procurement/service-report-period";
import { formatDate } from "@/lib/utils";
import { WhatHappens, showReceipt } from "@/components/procurement/what-happens";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  po: {
    id: string;
    po_number: string;
    amc_start_date?: string | null;
    amc_end_date?: string | null;
    service_start_date?: string | null;
    billing_cycle?: string | null;
    cycle_count?: number | null;
    opening_cycles?: number | null;
  };
  reports: Array<{ id: string; cycle_number: number; service_date?: string | null; period_to?: string | null }>;
  /** Leave out where invoices must not be shown; the history then lists visits only. */
  bills?: Array<{ service_report_id?: string | null; bill_number: string; payment_status: string }>;
  onSaved: () => void | Promise<void>;
}

/** Files the vendor's report for one billing cycle, which unlocks that cycle's invoice. */
export function ServiceReportDialog({ open, onOpenChange, po, reports, bills, onSaved }: Props) {
  const [cycleNumber, setCycleNumber] = useState("");
  const [serviceDate, setServiceDate] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const opening = po.opening_cycles ?? 0;
  const nextCycle = opening + reports.length + 1;

  useEffect(() => {
    if (!open) return;
    setCycleNumber(String(nextCycle));
    setServiceDate("");
    setFile(null);
    setNotes("");
  }, [open, nextCycle]);

  const submit = async () => {
    const cycle = parseInt(cycleNumber);
    if (!cycleNumber || isNaN(cycle) || cycle < 1) { toast.error("Cycle number is required"); return; }
    if (!serviceDate) { toast.error("Enter the date the service visit happened"); return; }
    if (!file) { toast.error("Please upload the service report file"); return; }

    setSaving(true);
    try {
      let fileUrl: string;
      try {
        fileUrl = await uploadFile(file, "service-reports");
      } catch (err) {
        toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
        return;
      }
      const res = await fetch("/api/procurement/service-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          po_id: po.id,
          cycle_number: cycle,
          service_date: serviceDate,
          report_file_url: fileUrl,
          notes: notes.trim() || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Failed to record service report");
        return;
      }
      showReceipt(`Service report for cycle ${cycle} saved. The cycle invoice can now be uploaded.`, po.id);
      onOpenChange(false);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const unit = po.billing_cycle ? CYCLE_UNIT_LABEL[po.billing_cycle as keyof typeof CYCLE_UNIT_LABEL] : "cycle";
  const total = (po.cycle_count ?? 0) + opening;
  const done = opening + reports.length;
  const sorted = [...reports].sort((x, y) => x.cycle_number - y.cycle_number);
  const span = cycleSpan(po, parseInt(cycleNumber) || 0);
  const warn = serviceDate ? outsideCycleWarning(serviceDate, span) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Record Service Report — {po.po_number}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>Cycle # <span className="text-red-500">*</span></Label>
              <Input type="number" min="1" placeholder="e.g. 1" value={cycleNumber} onChange={(e) => setCycleNumber(e.target.value)} />
            </div>
            <div className="space-y-1.5 col-span-2">
              <Label>Service date <span className="text-red-500">*</span></Label>
              <Input type="date" max={new Date().toISOString().slice(0, 10)} value={serviceDate} onChange={(e) => setServiceDate(e.target.value)} />
            </div>
          </div>

          <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-2">
            <p>
              <span className="font-medium">{done} of {total} {unit}s serviced</span>
              <span className="text-muted-foreground"> · {Math.max(0, total - done)} to go</span>
            </p>
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">Previous {unit}s ({done})</summary>
              <ul className="mt-2 space-y-1.5 text-xs">
                {done === 0 && <li className="text-muted-foreground">None yet. This is the first.</li>}
                {opening > 0 && (
                  <li className="text-muted-foreground">
                    {opening === 1 ? `${unit} 1` : `${unit}s 1 to ${opening}`}: settled before this contract was entered here.
                  </li>
                )}
                {sorted.map((r) => {
                  const bill = bills?.find((b) => b.service_report_id === r.id);
                  const when = r.service_date ?? r.period_to;
                  return (
                    <li key={r.id} className="flex flex-wrap justify-between gap-x-3">
                      <span><span className="font-medium">{unit} {r.cycle_number}</span>{when ? `: serviced ${formatDate(when)}` : ""}</span>
                      {bills && (
                        <span className="text-muted-foreground">
                          {bill ? `Invoiced ${bill.bill_number} · ${bill.payment_status === "paid" ? "paid" : "not paid yet"}` : "Not invoiced yet"}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          </div>

          <div className="space-y-1 -mt-2 text-xs">
            {span && <p className="text-muted-foreground">Cycle {cycleNumber} runs {formatDate(span.from)} – {formatDate(span.to)}. The visit date is the day the technician came.</p>}
            {warn && <p className="text-amber-800">{warn}</p>}
          </div>

          <div className="space-y-1.5">
            <Label>Service Report File <span className="text-red-500">*</span></Label>
            {file ? (
              <FileAttachment file={file} onRemove={() => { setFile(null); if (fileRef.current) fileRef.current.value = ""; }} />
            ) : (
              <FileDropzone fileRef={fileRef} label="Take a photo or choose a file (PDF, JPG, PNG — max 10 MB)" required onChange={setFile} />
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea placeholder="Optional notes about this service cycle..." value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
          <WhatHappens action="report" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button className="bg-teal-600 hover:bg-teal-700" disabled={saving} onClick={submit}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            Record Report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
