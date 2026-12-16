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
import { cycleOfDate, unlockLine, unlockProgress, visitsRequiredPerCycle } from "@/lib/procurement/amc-visit-reports";
import { useCurrentUser } from "@/providers/current-user-provider";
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
    amc_visits_covered?: number | null;
  };
  /** Assets this contract covers. A contract covering several needs the visit's asset named. */
  assets?: Array<{ id: string; name: string; asset_code: string }>;
  defaultAssetId?: string | null;
  reports: Array<{ id: string; cycle_number: number; service_date?: string | null; period_to?: string | null; report_file_url?: string | null; notes?: string | null }>;
  /** Set to fix a saved report instead of recording a new one. */
  editReportId?: string | null;
  /** Edit only: the invoice tied to this cycle is waiting for approval. */
  invoicePending?: boolean;
  /** Leave out where invoices must not be shown; the history then lists visits only. */
  bills?: Array<{ service_report_id?: string | null; bill_number: string; payment_status: string }>;
  onSaved: () => void | Promise<void>;
}

/**
 * One upload that records the visit and its report. The cycle's invoice unlocks once every
 * visit due in the cycle has its report. Also fixes a saved cycle report, and lets an admin or
 * manager unlock a cycle early with a reason.
 */
export function ServiceReportDialog({ open, onOpenChange, po, reports, bills, editReportId, invoicePending, assets, defaultAssetId, onSaved }: Props) {
  const editing = reports.find((r) => r.id === editReportId) ?? null;
  const { user } = useCurrentUser();
  const canOverride = user?.role === "admin" || user?.role === "manager";
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState("");
  const [assetId, setAssetId] = useState("");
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
    setCycleNumber(String(editing?.cycle_number ?? nextCycle));
    setServiceDate(editing?.service_date ?? "");
    setFile(null);
    setNotes(editing?.notes ?? "");
    setOverride(false);
    setReason("");
    setAssetId(defaultAssetId ?? "");
  }, [open, nextCycle, editing, defaultAssetId]);

  const unit = po.billing_cycle ? CYCLE_UNIT_LABEL[po.billing_cycle as keyof typeof CYCLE_UNIT_LABEL] : "cycle";
  const total = (po.cycle_count ?? 0) + opening;
  const required = visitsRequiredPerCycle(po.amc_visits_covered, total);
  const isMultiAsset = (assets?.length ?? 0) > 1;
  // A new upload is a visit report unless an admin is unlocking a cycle early.
  const visitMode = !editing && !override;

  const submit = async () => {
    const cycle = parseInt(cycleNumber);
    if (!visitMode && (!cycleNumber || isNaN(cycle) || cycle < 1)) { toast.error("Cycle number is required"); return; }
    if (!serviceDate) { toast.error("Enter the date the service visit happened"); return; }
    if (!file && !editing) { toast.error("Please upload the service report file"); return; }
    if (visitMode && isMultiAsset && !assetId) { toast.error("Select which asset this visit was for"); return; }
    if (override && reason.trim().length < 5) { toast.error("Say why the invoice may be unlocked early"); return; }

    setSaving(true);
    try {
      let fileUrl: string | null = editing?.report_file_url ?? null;
      if (file) {
        try {
          fileUrl = await uploadFile(file, "service-reports");
        } catch (err) {
          toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
          return;
        }
      }
      if (!fileUrl) { toast.error("Please upload the service report file"); return; }
      const url = editing ? `/api/procurement/service-reports/${editing.id}`
        : visitMode ? `/api/procurement/amc/${po.id}/visit-report`
        : "/api/procurement/service-reports";
      const body = editing
        ? { service_date: serviceDate, report_file_url: fileUrl, notes: notes.trim() || null }
        : visitMode
          ? { event_date: serviceDate, report_file_url: fileUrl, asset_id: assetId || null, notes: notes.trim() || null }
          : { po_id: po.id, cycle_number: cycle, service_date: serviceDate, report_file_url: fileUrl, notes: notes.trim() || null, override_reason: reason.trim() };
      const res = await fetch(url, { method: editing ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Failed to record service report");
        return;
      }
      if (editing) {
        showReceipt(`Service report for cycle ${cycle} updated.`, po.id);
      } else if (visitMode) {
        const d = json.data as { cycle: number; required: number; have: number; unlocked: boolean };
        showReceipt(
          d.unlocked
            ? `Visit and report saved. The invoice for ${unit} ${d.cycle} can now be uploaded.`
            : `Visit and report saved. ${unlockLine(unlockProgress(d.required, d.have), unit)}`,
          po.id
        );
      } else {
        showReceipt(`Service report for cycle ${cycle} saved with your reason. The cycle invoice can now be uploaded.`, po.id);
      }
      onOpenChange(false);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const done = opening + reports.length;
  const sorted = [...reports].sort((x, y) => x.cycle_number - y.cycle_number);
  const visitCycle = visitMode && serviceDate ? cycleOfDate(po, serviceDate) : null;
  const span = visitMode ? visitCycle : cycleSpan(po, parseInt(cycleNumber) || 0);
  const warn = serviceDate ? outsideCycleWarning(serviceDate, span) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Fix service report" : override ? "Unlock invoice early" : "Upload visit report"} — {po.po_number}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className={visitMode ? "space-y-1.5" : "grid grid-cols-3 gap-3"}>
            {!visitMode && (
              <div className="space-y-1.5">
                <Label>Cycle # <span className="text-red-500">*</span></Label>
                <Input type="number" min="1" placeholder="e.g. 1" disabled={!!editing} value={cycleNumber} onChange={(e) => setCycleNumber(e.target.value)} />
              </div>
            )}
            <div className={visitMode ? "space-y-1.5" : "space-y-1.5 col-span-2"}>
              <Label>{visitMode ? "Visit date" : "Service date"} <span className="text-red-500">*</span></Label>
              <Input type="date" max={new Date().toISOString().slice(0, 10)} value={serviceDate} onChange={(e) => setServiceDate(e.target.value)} />
            </div>
          </div>

          {visitMode && isMultiAsset && (
            <div className="space-y-1.5">
              <Label>Asset serviced <span className="text-red-500">*</span></Label>
              <select value={assetId} onChange={(e) => setAssetId(e.target.value)} className="w-full h-9 px-2 rounded-md border bg-background text-sm">
                <option value="">— Select the asset —</option>
                {assets!.map((a) => <option key={a.id} value={a.id}>{a.asset_code} — {a.name}</option>)}
              </select>
            </div>
          )}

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
            {visitMode && span && <p className="text-muted-foreground">This visit is in {unit} {visitCycle?.n}, {formatDate(span.from)} – {formatDate(span.to)}.</p>}
            {visitMode && serviceDate && !visitCycle && <p className="text-amber-800">That date is outside this contract&apos;s dates.</p>}
            {visitMode && required > 1 && <p className="text-muted-foreground">Each {unit} needs {required} visit reports before its invoice unlocks.</p>}
            {!visitMode && span && <p className="text-muted-foreground">Cycle {cycleNumber} runs {formatDate(span.from)} – {formatDate(span.to)}. The visit date is the day the technician came.</p>}
            {!visitMode && warn && <p className="text-amber-800">{warn}</p>}
          </div>

          <div className="space-y-1.5">
            <Label>Service Report File <span className="text-red-500">*</span></Label>
            {editing?.report_file_url && !file && (
              <p className="text-xs text-muted-foreground">Saved file: <a href={editing.report_file_url} target="_blank" rel="noopener noreferrer" className="text-primary underline">view</a>. Choose a new file only to replace it. The old file is kept.</p>
            )}
            {file ? (
              <FileAttachment file={file} onRemove={() => { setFile(null); if (fileRef.current) fileRef.current.value = ""; }} />
            ) : (
              <FileDropzone fileRef={fileRef} label="Take a photo or choose a file (PDF, JPG, PNG — max 10 MB)" required={!editing} onChange={setFile} />
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea placeholder="Optional notes about this service cycle..." value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
          {editing && invoicePending && (
            <p className="text-sm rounded-md border border-amber-300 bg-amber-50 px-3 py-2">The invoice for this cycle is waiting for approval. If you replace the file, the approvers are told to check it again.</p>
          )}
          {override && (
            <div className="space-y-1.5">
              <Label>Why unlock now? <span className="text-red-500">*</span></Label>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="For example: the other visit report was lost; the vendor confirmed by email." />
              <p className="text-xs text-muted-foreground">The reason is kept on the cycle report and in the audit log.</p>
            </div>
          )}
          {!editing && required > 1 && canOverride && (
            <button type="button" className="text-xs text-primary hover:underline" onClick={() => setOverride((o) => !o)}>
              {override ? "Back to the visit report" : `Unlock this ${unit}'s invoice without all ${required} visit reports`}
            </button>
          )}
          <WhatHappens action={editing ? "fixReport" : "report"} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button className="bg-teal-600 hover:bg-teal-700" disabled={saving} onClick={submit}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {editing ? "Save changes" : override ? "Unlock invoice" : "Save visit report"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
