"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock, Loader2, Receipt } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FileAttachment, FileDropzone } from "@/components/procurement/file-picker";
import { createClient } from "@/lib/supabase/client";
import type { CoverStatus } from "@/lib/procurement/amc-breakdown";

export interface BreakdownAsset { id: string; name: string; asset_code: string }

const today = () => new Date().toISOString().slice(0, 10);

/** Same bucket and prefix as the other AMC job cards. */
async function uploadJobCard(file: File): Promise<string> {
  const supabase = createClient();
  const ext = file.name.split(".").pop() ?? "pdf";
  const path = `amc-reports/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const { error } = await supabase.storage.from("procurement-docs").upload(path, file);
  if (error) throw new Error(error.message);
  return supabase.storage.from("procurement-docs").getPublicUrl(path).data.publicUrl;
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, json: await res.json().catch(() => ({})) };
}

const COVER_OPTIONS: Array<{ value: CoverStatus; label: string; hint: string }> = [
  { value: "covered", label: "Covered by the AMC", hint: "Most breakdowns. No bill. Logged and closed." },
  { value: "unsure", label: "Not sure", hint: "The office checks the contract and decides." },
  { value: "not_covered", label: "Not covered", hint: "Spare parts, damage or out of scope. The vendor bills it separately." },
];

export function CoverEffect({ value }: { value: CoverStatus | "" }) {
  if (!value) return null;
  const view = {
    covered: { icon: <CheckCircle2 className="h-4 w-4 text-green-700 shrink-0" />, text: "No payment. Logged and closed." },
    unsure: { icon: <Clock className="h-4 w-4 text-amber-700 shrink-0" />, text: "The office decides. Nothing is paid until they confirm." },
    not_covered: { icon: <Receipt className="h-4 w-4 text-purple-700 shrink-0" />, text: "A separate repair bill follows, through Vendor Bills." },
  }[value];
  return <div className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm">{view.icon}<span>{view.text}</span></div>;
}

export function CoverChoice({ value, onChange, reason, onReason }: {
  value: CoverStatus | ""; onChange: (v: CoverStatus) => void; reason: string; onReason: (v: string) => void;
}) {
  return (
    <div className="space-y-2">
      <Label>Is this covered by the AMC? <span className="text-red-500">*</span></Label>
      {COVER_OPTIONS.map((o) => (
        <label key={o.value} className="flex items-start gap-2 rounded-md border p-2.5 cursor-pointer">
          <input type="radio" name="breakdown-cover" className="mt-1" checked={value === o.value} onChange={() => onChange(o.value)} />
          <span><span className="text-sm font-medium">{o.label}</span><br /><span className="text-xs text-muted-foreground">{o.hint}</span></span>
        </label>
      ))}
      {value === "not_covered" && (
        <div className="space-y-1.5">
          <Label>Why is it not covered? <span className="text-red-500">*</span></Label>
          <Input placeholder="e.g. Spare parts, damage" value={reason} onChange={(e) => onReason(e.target.value)} />
        </div>
      )}
      <CoverEffect value={value} />
    </div>
  );
}

interface VendorReportProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poId: string;
  event: { id: string; issue_description: string; event_date: string } | null;
  onSaved: () => void | Promise<void>;
}

/** Step 2: the vendor attended. Their job card, the work done, and whether the AMC covers it. */
export function VendorReportDialog({ open, onOpenChange, poId, event, onSaved }: VendorReportProps) {
  const [attendedOn, setAttendedOn] = useState(today());
  const [workDone, setWorkDone] = useState("");
  const [parts, setParts] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [cover, setCover] = useState<CoverStatus | "">("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setAttendedOn(today()); setWorkDone(""); setParts(false); setFile(null); setCover(""); setReason("");
  }, [open, event?.id]);

  const submit = async () => {
    if (!event) return;
    if (!workDone.trim()) { toast.error("Say what work was done"); return; }
    if (!file) { toast.error("Attach the vendor's job card or report"); return; }
    if (!cover) { toast.error("Choose whether the AMC covers it"); return; }
    if (cover === "not_covered" && !reason.trim()) { toast.error("Say why the AMC does not cover it"); return; }
    setSaving(true);
    try {
      let url: string;
      try { url = await uploadJobCard(file); } catch (err) {
        toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
        return;
      }
      const { ok, json } = await postJson(`/api/procurement/amc/${poId}/events/${event.id}/breakdown`, {
        action: "report", attended_on: attendedOn, work_done: workDone.trim(), parts_replaced: parts,
        report_file_url: url, cover_status: cover, not_covered_reason: cover === "not_covered" ? reason.trim() : null,
      });
      if (!ok) { toast.error(typeof json.error === "string" ? json.error : "Couldn't save the report"); return; }
      toast.success(cover === "covered" ? "Report saved. Covered by the AMC, closed." : cover === "unsure" ? "Report saved. The office will confirm the cover." : "Report saved. A separate repair bill is needed.");
      onOpenChange(false);
      await onSaved();
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Vendor&apos;s breakdown report</DialogTitle>
          <DialogDescription>{event?.issue_description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-1">
          <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
            <b>Step 2 of 2.</b> This is not the scheduled service report and does not release any payment.
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Date the vendor attended <span className="text-red-500">*</span></Label>
              <Input type="date" min={event?.event_date} max={today()} value={attendedOn} onChange={(e) => setAttendedOn(e.target.value)} />
            </div>
            <label className="flex items-end gap-2 pb-2 text-sm">
              <input type="checkbox" checked={parts} onChange={(e) => { setParts(e.target.checked); if (e.target.checked && !cover) setCover("unsure"); }} />
              Parts were replaced
            </label>
          </div>
          <div className="space-y-1.5">
            <Label>Work done <span className="text-red-500">*</span></Label>
            <Textarea rows={2} placeholder="e.g. Cleaned the drain line, no parts used" value={workDone} onChange={(e) => setWorkDone(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Vendor&apos;s job card or report <span className="text-red-500">*</span></Label>
            {file
              ? <FileAttachment file={file} onRemove={() => { setFile(null); if (fileRef.current) fileRef.current.value = ""; }} />
              : <FileDropzone fileRef={fileRef} label="Take a photo or choose a file (PDF, JPG, PNG, max 10 MB)" onChange={setFile} />}
          </div>
          <CoverChoice value={cover} onChange={setCover} reason={reason} onReason={setReason} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save report</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface RaiseProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poId: string;
  poNumber: string;
  assets: BreakdownAsset[];
  defaultAssetId?: string | null;
  onSaved: () => void | Promise<void>;
  /** Called with the new breakdown when the person says the vendor has already attended. */
  onAttended: (event: { id: string; issue_description: string; event_date: string }) => void;
}

/** Step 1: raise it. What stopped working, which unit, when. */
export function RaiseBreakdownDialog({ open, onOpenChange, poId, poNumber, assets, defaultAssetId, onSaved, onAttended }: RaiseProps) {
  const [date, setDate] = useState(today());
  const [what, setWhat] = useState("");
  const [assetId, setAssetId] = useState("");
  const [attended, setAttended] = useState(false);
  const [saving, setSaving] = useState(false);
  const needsAsset = assets.length > 1;

  useEffect(() => {
    if (!open) return;
    setDate(today()); setWhat(""); setAttended(false);
    setAssetId(defaultAssetId ?? (assets.length === 1 ? assets[0].id : ""));
  }, [open, defaultAssetId, assets]);

  const submit = async () => {
    if (!what.trim()) { toast.error("Say what went wrong"); return; }
    if (needsAsset && !assetId) { toast.error("Choose which unit broke down"); return; }
    setSaving(true);
    try {
      const { ok, json } = await postJson(`/api/procurement/amc/${poId}/events`, {
        event_type: "breakdown", event_date: date, issue_description: what.trim(), asset_id: assetId || null,
      });
      if (!ok) { toast.error(typeof json.error === "string" ? json.error : "Couldn't save the breakdown"); return; }
      const created = json.data as { id: string };
      onOpenChange(false);
      await onSaved();
      if (attended) onAttended({ id: created.id, issue_description: what.trim(), event_date: date });
      else toast.success("Breakdown raised. Upload the vendor's report once they have attended.");
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Report a breakdown</DialogTitle>
          <DialogDescription>{poNumber}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-1">
          <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
            <b>Step 1 of 2: raise it.</b> You add the vendor&apos;s report after they attend.
          </div>
          <div className="grid grid-cols-2 gap-3">
            {assets.length > 0 && (
              <div className="space-y-1.5">
                <Label>Which unit{needsAsset && <span className="text-red-500"> *</span>}</Label>
                <select value={assetId} onChange={(e) => setAssetId(e.target.value)} className="w-full h-9 px-2 rounded-md border bg-background text-sm">
                  <option value="">{needsAsset ? "Select the unit" : "No specific unit"}</option>
                  {assets.map((a) => <option key={a.id} value={a.id}>{a.asset_code} — {a.name}</option>)}
                </select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label>Date <span className="text-red-500">*</span></Label>
              <Input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>What went wrong <span className="text-red-500">*</span></Label>
            <Textarea rows={2} placeholder="e.g. Compressor not starting" value={what} onChange={(e) => setWhat(e.target.value)} />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={attended} onChange={(e) => setAttended(e.target.checked)} />
            <span>The vendor has already attended. Add their report now.</span>
          </label>
          <div className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
            <CheckCircle2 className="h-4 w-4 text-green-700 shrink-0 mt-0.5" />
            <span><b>The service report is not affected.</b> A breakdown never counts as the scheduled visit.</span>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save breakdown</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Settle "not sure", or (admin and manager) change an earlier answer. */
export function DecideCoverDialog({ open, onOpenChange, poId, event, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; poId: string;
  event: { id: string; issue_description: string } | null; onSaved: () => void | Promise<void>;
}) {
  const [cover, setCover] = useState<CoverStatus | "">("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setCover(""); setReason(""); } }, [open, event?.id]);

  const submit = async () => {
    if (!event || (cover !== "covered" && cover !== "not_covered")) { toast.error("Choose Covered or Not covered"); return; }
    if (cover === "not_covered" && !reason.trim()) { toast.error("Say why the AMC does not cover it"); return; }
    setSaving(true);
    try {
      const { ok, json } = await postJson(`/api/procurement/amc/${poId}/events/${event.id}/breakdown`, {
        action: "decide", cover_status: cover, not_covered_reason: cover === "not_covered" ? reason.trim() : null,
      });
      if (!ok) { toast.error(typeof json.error === "string" ? json.error : "Couldn't save the decision"); return; }
      toast.success(cover === "covered" ? "Marked as covered. Closed." : "Marked as not covered. A separate repair bill is needed.");
      onOpenChange(false);
      await onSaved();
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Is this covered by the AMC?</DialogTitle>
          <DialogDescription>{event?.issue_description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-1">
          {COVER_OPTIONS.filter((o) => o.value !== "unsure").map((o) => (
            <label key={o.value} className="flex items-start gap-2 rounded-md border p-2.5 cursor-pointer">
              <input type="radio" name="decide-cover" className="mt-1" checked={cover === o.value} onChange={() => setCover(o.value)} />
              <span><span className="text-sm font-medium">{o.label}</span><br /><span className="text-xs text-muted-foreground">{o.hint}</span></span>
            </label>
          ))}
          {cover === "not_covered" && (
            <div className="space-y-1.5">
              <Label>Why is it not covered? <span className="text-red-500">*</span></Label>
              <Input placeholder="e.g. Spare parts, damage" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          )}
          <CoverEffect value={cover} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
