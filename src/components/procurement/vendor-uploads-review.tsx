"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDate } from "@/lib/utils";
import { showReceipt } from "@/components/procurement/what-happens";
import { unlockLine, unlockProgress } from "@/lib/procurement/amc-visit-reports";

export interface VendorUpload {
  id: string;
  asset_id: string;
  file_url: string;
  file_name: string;
  notes: string | null;
  vendor_name: string | null;
  created_at: string;
  asset: { id: string; name: string; asset_code: string } | null;
  contracts: Array<{ id: string; po_number: string }>;
}

const istDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));

/**
 * Files a vendor uploaded through an asset's QR page. Each one is checked here: accepted as the
 * visit's report on a contract covering the asset, or rejected. Nothing else shows these files.
 */
export function VendorUploadsReview({ onChanged }: { onChanged: () => void | Promise<void> }) {
  const [rows, setRows] = useState<VendorUpload[]>([]);
  const [open, setOpen] = useState<{ row: VendorUpload; mode: "accept" | "reject" } | null>(null);
  const [poId, setPoId] = useState("");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/procurement/amc/vendor-uploads");
      const json = await res.json();
      setRows(json.data ?? []);
    } catch {
      setRows([]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const start = (row: VendorUpload, mode: "accept" | "reject") => {
    setOpen({ row, mode });
    setPoId(row.contracts.length === 1 ? row.contracts[0].id : "");
    setDate(istDay(row.created_at));
    setNote("");
  };

  const submit = async () => {
    if (!open) return;
    if (open.mode === "accept" && (!poId || !date)) { toast.error("Choose the contract and the visit date"); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/procurement/amc/vendor-uploads/${open.row.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(open.mode === "accept" ? { action: "accept", po_id: poId, event_date: date } : { action: "reject", note: note.trim() || null }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(typeof json.error === "string" ? json.error : "Could not save"); return; }
      if (open.mode === "accept") {
        const d = json.data as { cycle: number; required: number; have: number; unlocked: boolean };
        showReceipt(
          d.unlocked ? "Visit and report saved. The cycle invoice can now be uploaded." : `Visit and report saved. ${unlockLine(unlockProgress(d.required, d.have), "cycle")}`,
          poId
        );
      } else {
        toast.success("Upload rejected");
      }
      setOpen(null);
      await Promise.all([load(), onChanged()]);
    } finally {
      setSaving(false);
    }
  };

  if (rows.length === 0) return null;
  const row = open?.row;

  return (
    <section className="space-y-2">
      <h2 className="pt-2 text-sm font-semibold text-muted-foreground">Vendor uploads to check ({rows.length})</h2>
      {rows.map((r) => (
        <div key={r.id} className="border rounded-lg bg-card p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium">
              {r.asset ? `${r.asset.asset_code} · ${r.asset.name}` : "Unknown asset"}
            </p>
            <p className="text-xs text-muted-foreground">
              Uploaded {formatDate(r.created_at)}{r.vendor_name ? ` by ${r.vendor_name}` : ""} through the asset QR code
            </p>
            <a href={r.file_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
              <FileText className="h-3 w-3" /> {r.file_name}
            </a>
            {r.notes && <p className="text-xs text-muted-foreground">Vendor note: {r.notes}</p>}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => start(r, "accept")} disabled={r.contracts.length === 0} title={r.contracts.length === 0 ? "No live AMC contract covers this asset" : undefined}>
              Accept as report
            </Button>
            <Button size="sm" variant="outline" onClick={() => start(r, "reject")}>Reject</Button>
          </div>
        </div>
      ))}

      <Dialog open={!!open} onOpenChange={(o) => { if (!saving && !o) setOpen(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{open?.mode === "accept" ? "Accept as visit report" : "Reject this upload"}</DialogTitle>
            <DialogDescription>
              {open?.mode === "accept"
                ? "Records a visit on the contract with this file as its report. The visit count goes up by one."
                : "The file is kept but no visit is recorded. Nobody is notified."}
            </DialogDescription>
          </DialogHeader>
          {open?.mode === "accept" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Contract</Label>
                <select value={poId} onChange={(e) => setPoId(e.target.value)} className="w-full h-9 px-2 rounded-md border bg-background text-sm">
                  <option value="">— Select the contract —</option>
                  {row?.contracts.map((c) => <option key={c.id} value={c.id}>{c.po_number}</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Visit date</Label>
                <Input type="date" max={istDay(new Date().toISOString())} value={date} onChange={(e) => setDate(e.target.value)} />
                <p className="text-xs text-muted-foreground">Starts as the day it was uploaded. Change it if the visit was earlier.</p>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>Reason (optional)</Label>
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: not a service report." />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(null)} disabled={saving}>Cancel</Button>
            <Button onClick={submit} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              {open?.mode === "accept" ? "Accept" : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
