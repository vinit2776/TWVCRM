"use client";

import { useState, useRef, useEffect } from "react";
import { Loader2, Paperclip, X, FileText, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import type { AmcEventType } from "@/types";
import { countsTowardVisits } from "@/lib/amc-lifecycle";

// Breakdowns have their own form (breakdown-dialogs.tsx); this one is for scheduled visits and phone help.
const EVENT_TYPE_LABELS: Partial<Record<AmcEventType, string>> = {
  preventive:      "Preventive Maintenance Visit",
  remote_support:  "Remote / Phone Support",
  annual_service:  "Annual Full Service",
};

const ACCEPTED_FILE_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_FILE_SIZE = 10 * 1024 * 1024;

interface AssetOption { id: string; name: string; asset_code: string }

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poId: string;
  eventNumber: number;
  visitsCovered: number | null;
  visitsUsed: number;
  defaultAssetId?: string | null;
  /** Assets on this PO. More than one = a combined PO: the visit must name one of them. */
  poAssets?: AssetOption[];
  /** Counted visits per asset, for the "used" figure on a combined PO. */
  perAssetUsed?: Record<string, number>;
  onSuccess: () => void;
}

export function AmcEventDialog({
  open, onOpenChange, poId, eventNumber, visitsCovered, visitsUsed, defaultAssetId, poAssets, perAssetUsed, onSuccess
}: Props) {
  const [eventType, setEventType] = useState<AmcEventType>("preventive");
  const [eventDate, setEventDate] = useState(new Date().toISOString().split("T")[0]);
  const [technicianName, setTechnicianName] = useState("");
  const [issueDescription, setIssueDescription] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [nextScheduledDate, setNextScheduledDate] = useState("");
  const [assetId, setAssetId] = useState<string>(defaultAssetId || "");
  const [assets, setAssets] = useState<AssetOption[]>([]);
  const [reportFile, setReportFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    fetch("/api/facility/assets?status=active")
      .then((r) => r.json())
      .then((j) => setAssets((j.data || []).map((a: AssetOption) => ({ id: a.id, name: a.name, asset_code: a.asset_code }))));
    setAssetId(defaultAssetId || "");
  }, [open, defaultAssetId]);

  const isMultiAsset = (poAssets?.length ?? 0) > 1;
  // On a combined PO visits are counted per asset, so use the chosen asset's own count.
  const usedHere = isMultiAsset ? (assetId ? perAssetUsed?.[assetId] ?? 0 : 0) : visitsUsed;
  const countsAsVisit = countsTowardVisits(eventType);
  const atLimit = countsAsVisit && visitsCovered !== null && usedHere >= visitsCovered;

  // Breakdown and remote help are calls; the other two are scheduled visits.
  const dialogTitle = countsAsVisit ? "Log scheduled visit" : "Log remote support call";

  function reset() {
    setEventType("preventive");
    setEventDate(new Date().toISOString().split("T")[0]);
    setTechnicianName("");
    setIssueDescription("");
    setResolutionNotes("");
    setNextScheduledDate("");
    setAssetId(defaultAssetId || "");
    setReportFile(null);
  }

  async function handleSubmit() {
    if (isMultiAsset && !assetId) {
      toast.error("Select which asset this visit was for");
      return;
    }
    if (!issueDescription.trim()) {
      toast.error("Please describe the issue or work done");
      return;
    }

    setUploading(true);
    try {
      let reportFileUrl: string | undefined;

      if (reportFile) {
        const supabase = createClient();
        const ext = reportFile.name.split(".").pop() ?? "pdf";
        const filePath = `amc-reports/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("procurement-docs")
          .upload(filePath, reportFile);
        if (uploadErr) throw new Error(uploadErr.message);
        const { data: urlData } = supabase.storage
          .from("procurement-docs")
          .getPublicUrl(filePath);
        reportFileUrl = urlData.publicUrl;
      }

      const res = await fetch(`/api/procurement/amc/${poId}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_type: eventType,
          event_date: eventDate,
          technician_name: technicianName || undefined,
          issue_description: issueDescription,
          resolution_notes: resolutionNotes || undefined,
          next_scheduled_date: nextScheduledDate || undefined,
          report_file_url: reportFileUrl,
          asset_id: assetId || null,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Failed to log event");

      toast.success(`Service event #${eventNumber} logged successfully`);

      if (data.at_limit) {
        toast.warning(
          `AMC visit limit reached (${data.visits_used}/${data.visits_covered}). Verify contract scope before logging further events.`,
          { duration: 8000 }
        );
      }

      reset();
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to log event");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!uploading) { onOpenChange(o); if (!o) reset(); } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{dialogTitle} #{eventNumber}</DialogTitle>
        </DialogHeader>

        <p className="text-xs text-muted-foreground">
          This does not unlock payment. To get a visit invoiced, upload the vendor&apos;s service report.
        </p>

        {/* Visit limit warning */}
        {atLimit && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
            <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5 text-amber-600" />
            <span>
              Preventive visit limit reached ({usedHere}/{visitsCovered}). Logging this visit will exceed the contracted coverage.
              Please verify with the vendor before proceeding.
            </span>
          </div>
        )}

        {/* Visit count info */}
        {!atLimit && visitsCovered !== null && (
          <div className="text-xs text-muted-foreground bg-muted/40 rounded-md px-3 py-2">
            {countsAsVisit
              ? `${usedHere} of ${visitsCovered} preventive visits used${isMultiAsset ? " on this asset" : ""} · ${visitsCovered - usedHere} remaining after this visit`
              : `This doesn't use up a contract visit (${usedHere} of ${visitsCovered} preventive visits used${isMultiAsset ? " on this asset" : ""})`}
          </div>
        )}

        <div className="space-y-4">
          {/* Event type */}
          <div className="space-y-1.5">
            <Label>Event Type *</Label>
            <Select value={eventType} onValueChange={(v) => setEventType(v as AmcEventType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.entries(EVENT_TYPE_LABELS) as [AmcEventType, string][]).map(([val, label]) => (
                  <SelectItem key={val} value={val}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Asset */}
          {(isMultiAsset || assets.length > 0) && (
            <div className="space-y-1.5">
              <Label>Asset{isMultiAsset && " *"}</Label>
              <select
                value={assetId}
                onChange={(e) => setAssetId(e.target.value)}
                className="w-full h-9 px-2 rounded-md border bg-background text-sm"
              >
                <option value="">{isMultiAsset ? "— Select the asset —" : "— No specific asset —"}</option>
                {(isMultiAsset ? poAssets! : assets).map((a) => (
                  <option key={a.id} value={a.id}>{a.asset_code} — {a.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Date + Technician */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Event Date *</Label>
              <Input
                type="date"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Technician Name</Label>
              <Input
                placeholder="Who attended?"
                value={technicianName}
                onChange={(e) => setTechnicianName(e.target.value)}
              />
            </div>
          </div>

          {/* Issue description */}
          <div className="space-y-1.5">
            <Label>Issue / Work Done *</Label>
            <Textarea
              placeholder="Describe the problem reported or maintenance work performed..."
              value={issueDescription}
              onChange={(e) => setIssueDescription(e.target.value)}
              rows={3}
            />
          </div>

          {/* Resolution */}
          <div className="space-y-1.5">
            <Label>Resolution / Outcome</Label>
            <Textarea
              placeholder="What was done to resolve the issue? Parts replaced, settings changed, etc."
              value={resolutionNotes}
              onChange={(e) => setResolutionNotes(e.target.value)}
              rows={2}
            />
          </div>

          {/* Next visit + file */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Next Scheduled Visit</Label>
              <Input
                type="date"
                value={nextScheduledDate}
                onChange={(e) => setNextScheduledDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Job Card / Report</Label>
              {reportFile ? (
                <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
                  <FileText className="h-4 w-4 text-primary flex-shrink-0" />
                  <span className="text-xs flex-1 truncate">{reportFile.name}</span>
                  <button type="button" onClick={() => setReportFile(null)}>
                    <X className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                  </button>
                </div>
              ) : (
                <div
                  className="flex items-center justify-center rounded-md border-2 border-dashed border-muted-foreground/25 px-3 py-2 cursor-pointer hover:border-muted-foreground/50 transition-colors"
                  onClick={() => fileRef.current?.click()}
                >
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Paperclip className="h-4 w-4" />
                    <span>Attach file</span>
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (!ACCEPTED_FILE_TYPES.includes(f.type)) {
                        toast.error("Only PDF, JPEG, PNG, or WebP files are accepted");
                        return;
                      }
                      if (f.size > MAX_FILE_SIZE) {
                        toast.error("File size must be under 10 MB");
                        return;
                      }
                      setReportFile(f);
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0 pt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={uploading}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={uploading || !issueDescription.trim()}>
            {uploading && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            Save #{eventNumber}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
