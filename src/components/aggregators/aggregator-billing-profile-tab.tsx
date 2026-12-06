"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LocationSelector } from "@/components/shared/location-selector";
import { VO_PURPOSES, VO_PURPOSE_LABELS } from "@/lib/constants";
import { VO_TERMS, VO_TERM_OTHER_KEY, termLabel } from "@/lib/vo-term";
import { formatCurrency, formatDate } from "@/lib/utils";

interface ProfileLine {
  purpose: string;
  location_id: string | null;
  location?: { name: string } | null;
  term_months: number;
  term_extra_days: number;
  fee: number;
  keep_percentage: number | null;
}
interface Profile {
  id: string;
  version: number;
  pricing_mode: "fixed" | "variable" | "ratio";
  bill_to: "aggregator" | "client" | "per_case";
  payment_timing: "prepaid" | "postpaid";
  invoice_type: "proforma_first" | "gst_direct";
  payment_due_days: number;
  invoice_email: string | null;
  effective_from: string;
  reason: string;
  lines: ProfileLine[];
}

const MODE_LABELS = { fixed: "Fixed fee", variable: "Variable (typed on each case)", ratio: "Sharing ratio" };
const BILL_TO_LABELS = { aggregator: "The aggregator", client: "The end client", per_case: "Chosen on each case" };
const TIMING_LABELS = { prepaid: "Prepaid (paid before activation)", postpaid: "Postpaid (invoiced on case creation)" };
const INVOICE_LABELS = { proforma_first: "Proforma first", gst_direct: "GST invoice direct" };

interface DraftLine {
  purpose: string;
  location_id: string | null;
  term: string; // a VO_TERMS key or "other"
  otherMonths: string;
  fee: string;
  keep: string;
}
const emptyLine = (): DraftLine => ({ purpose: "", location_id: null, term: "", otherMonths: "", fee: "", keep: "" });

export function AggregatorBillingProfileTab({ aggregatorId }: { aggregatorId: string }) {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Nothing is preselected: every choice starts empty.
  const [mode, setMode] = useState("");
  const [billTo, setBillTo] = useState("");
  const [timing, setTiming] = useState("");
  const [invoiceType, setInvoiceType] = useState("");
  const [dueDays, setDueDays] = useState("");
  const [email, setEmail] = useState("");
  const [from, setFrom] = useState("");
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([emptyLine()]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/aggregators/${aggregatorId}/billing-profile`);
      if (res.ok) {
        const json = await res.json();
        setProfiles(json.data || []);
        setSchemaMissing(!!json.schema_missing);
      }
    } finally {
      setLoading(false);
    }
  }, [aggregatorId]);

  useEffect(() => {
    load();
    fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((me) => setCanEdit(["admin", "manager"].includes(me?.role)));
  }, [load]);

  const termFor = (l: DraftLine) => {
    const t = VO_TERMS.find((x) => x.key === l.term);
    if (t) return { months: t.months, days: t.extraDays };
    return { months: parseInt(l.otherMonths, 10), days: 0 };
  };

  const save = async () => {
    const payload = {
      pricing_mode: mode || undefined,
      bill_to: billTo || undefined,
      payment_timing: timing || undefined,
      invoice_type: invoiceType || undefined,
      payment_due_days: dueDays === "" ? undefined : parseInt(dueDays, 10),
      invoice_email: email.trim() || null,
      effective_from: from || undefined,
      reason,
      lines:
        mode === "variable"
          ? []
          : lines.map((l) => ({
              purpose: l.purpose || undefined,
              location_id: l.location_id,
              term_months: termFor(l).months,
              term_extra_days: termFor(l).days,
              fee: l.fee === "" ? undefined : Number(l.fee),
              keep_percentage: mode === "ratio" && l.keep !== "" ? Number(l.keep) : null,
            })),
    };
    setSaving(true);
    try {
      const res = await fetch(`/api/aggregators/${aggregatorId}/billing-profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error((await res.json()).error || "Could not save the profile");
      toast.success("Billing profile saved as a new version");
      setOpen(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the profile");
    } finally {
      setSaving(false);
    }
  };

  const setLine = (i: number, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const current = profiles[0];
  const SelectField = (p: { label: string; value: string; set: (v: string) => void; options: Record<string, string> }) => (
    <div className="space-y-2">
      <Label>{p.label} *</Label>
      <Select value={p.value} onValueChange={p.set}>
        <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
        <SelectContent>
          {Object.entries(p.options).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          How this aggregator&apos;s cases are priced and invoiced. A saved profile is never edited: a change is a new version, and cases already created keep the profile they were created under.
        </p>
        {canEdit && !schemaMissing && (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            {current ? "New version" : "Set up profile"}
          </Button>
        )}
      </div>

      {loading ? (
        <div className="py-8 text-center text-sm text-muted-foreground">Loading...</div>
      ) : schemaMissing ? (
        <div className="py-8 text-center text-sm text-muted-foreground">Billing profiles are not set up in this database yet.</div>
      ) : profiles.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted-foreground">No billing profile yet. The old rate card applies until one is saved.</div>
      ) : (
        profiles.map((p, idx) => (
          <div key={p.id} className="rounded-md border p-4 space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">Version {p.version}{idx === 0 ? " (latest)" : ""}</span>
              <span className="text-muted-foreground">From {formatDate(p.effective_from)}</span>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm md:grid-cols-3">
              <div><dt className="text-muted-foreground">Pricing</dt><dd>{MODE_LABELS[p.pricing_mode]}</dd></div>
              <div><dt className="text-muted-foreground">Billed to</dt><dd>{BILL_TO_LABELS[p.bill_to]}</dd></div>
              <div><dt className="text-muted-foreground">Payment</dt><dd>{TIMING_LABELS[p.payment_timing]}</dd></div>
              <div><dt className="text-muted-foreground">Invoice</dt><dd>{INVOICE_LABELS[p.invoice_type]}</dd></div>
              <div><dt className="text-muted-foreground">Due in</dt><dd>{p.payment_due_days} days</dd></div>
              <div><dt className="text-muted-foreground">Invoice email</dt><dd>{p.invoice_email || "Default recipient"}</dd></div>
            </dl>
            <p className="text-xs text-muted-foreground">Reason: {p.reason}</p>
            {p.lines.length > 0 && (
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground">
                  <th className="py-1 font-medium">Purpose</th><th className="font-medium">Location</th><th className="font-medium">Term</th>
                  <th className="font-medium">{p.pricing_mode === "ratio" ? "Customer price" : "Fee"}</th>
                  {p.pricing_mode === "ratio" && <th className="font-medium">Aggregator keeps</th>}
                </tr></thead>
                <tbody>
                  {p.lines.map((l, i) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="py-1">{VO_PURPOSE_LABELS[l.purpose] || l.purpose}</td>
                      <td>{l.location?.name ?? "Any location"}</td>
                      <td>{termLabel(l.term_months, l.term_extra_days)}</td>
                      <td>{formatCurrency(l.fee)}</td>
                      {p.pricing_mode === "ratio" && <td>{l.keep_percentage}%</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader><DialogTitle>{current ? `New version (after version ${current.version})` : "Set up billing profile"}</DialogTitle></DialogHeader>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <SelectField label="Pricing" value={mode} set={setMode} options={MODE_LABELS} />
            <SelectField label="Billed to" value={billTo} set={setBillTo} options={BILL_TO_LABELS} />
            <SelectField label="Payment" value={timing} set={setTiming} options={TIMING_LABELS} />
            <SelectField label="Invoice type" value={invoiceType} set={setInvoiceType} options={INVOICE_LABELS} />
            <div className="space-y-2"><Label>Payment due after (days) *</Label>
              <Input type="number" min={0} max={365} value={dueDays} onChange={(e) => setDueDays(e.target.value)} /></div>
            <div className="space-y-2"><Label>Invoice email (optional)</Label>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div className="space-y-2"><Label>Effective from *</Label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div className="space-y-2"><Label>Reason for this version *</Label>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          </div>

          {(mode === "fixed" || mode === "ratio") && (
            <div className="space-y-2">
              <Label>{mode === "ratio" ? "Customer prices and the share the aggregator keeps" : "Fees"} (one upfront amount per term, never multiplied)</Label>
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-md border p-2 md:grid-cols-6">
                  <Select value={l.purpose} onValueChange={(v) => setLine(i, { purpose: v })}>
                    <SelectTrigger><SelectValue placeholder="Purpose" /></SelectTrigger>
                    <SelectContent>{VO_PURPOSES.map((p) => <SelectItem key={p} value={p}>{VO_PURPOSE_LABELS[p]}</SelectItem>)}</SelectContent>
                  </Select>
                  <LocationSelector value={l.location_id} onValueChange={(v) => setLine(i, { location_id: v })} includeAllOption placeholder="Any location" />
                  <div className="flex gap-1">
                    <Select value={l.term} onValueChange={(v) => setLine(i, { term: v })}>
                      <SelectTrigger><SelectValue placeholder="Term" /></SelectTrigger>
                      <SelectContent>
                        {VO_TERMS.map((t) => <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>)}
                        <SelectItem value={VO_TERM_OTHER_KEY}>Other (months)</SelectItem>
                      </SelectContent>
                    </Select>
                    {l.term === VO_TERM_OTHER_KEY && (
                      <Input className="w-16" type="number" min={1} placeholder="Mo" value={l.otherMonths} onChange={(e) => setLine(i, { otherMonths: e.target.value })} />
                    )}
                  </div>
                  <Input type="number" min={0} placeholder={mode === "ratio" ? "Customer price" : "Fee"} value={l.fee} onChange={(e) => setLine(i, { fee: e.target.value })} />
                  {mode === "ratio" ? (
                    <Input type="number" min={1} max={99} placeholder="Keeps %" value={l.keep} onChange={(e) => setLine(i, { keep: e.target.value })} />
                  ) : <span />}
                  <Button type="button" variant="ghost" size="icon" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, emptyLine()])}>
                <Plus className="mr-2 h-4 w-4" />Add line
              </Button>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save new version</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
