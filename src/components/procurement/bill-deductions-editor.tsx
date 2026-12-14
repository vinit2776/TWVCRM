"use client";

import { useRef } from "react";
import { Paperclip, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { formatCurrency } from "@/lib/utils";
import {
  BILL_DEDUCTION_KINDS,
  BILL_DEDUCTION_KIND_LABELS,
  BILL_DEDUCTION_REASONS,
  BILL_DEDUCTION_REASON_LABELS,
  type BillDeductionKind,
  type BillDeductionReason,
} from "@/lib/constants";
import {
  defaultDeductionGst,
  validateNewDeduction,
  type NewDeductionPayload,
} from "@/lib/procurement/bill-deductions";

/** One claim as typed on the screen; files are only uploaded when the bill is saved. */
export interface DeductionDraft {
  key: string;
  kind: BillDeductionKind;
  reason: BillDeductionReason;
  description: string;
  amount: string;
  gst: string;
  /** Once the person edits GST by hand, stop overwriting it from the amount. */
  gstTouched: boolean;
  creditNoteNumber: string;
  creditNoteDate: string;
  creditNoteFile: File | null;
  proofFiles: File[];
}

export const newDeductionDraft = (): DeductionDraft => ({
  key: Math.random().toString(36).slice(2),
  kind: "credit_note",
  reason: "defective_material",
  description: "",
  amount: "",
  gst: "",
  gstTouched: false,
  creditNoteNumber: "",
  creditNoteDate: "",
  creditNoteFile: null,
  proofFiles: [],
});

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const selectClass =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** The first problem with a draft, or null when it can be saved. */
export function draftProblem(d: DeductionDraft): string | null {
  const amount = parseFloat(d.amount);
  const gst = parseFloat(d.gst) || 0;
  const err = validateNewDeduction({ kind: d.kind, amount, gst, description: d.description });
  if (err) return err;
  if (d.kind === "credit_note" && !d.creditNoteFile && !d.creditNoteNumber.trim()) {
    return "A credit note needs its number or the file. If the vendor has not issued it yet, choose Discount or Damage recovery and attach the credit note later.";
  }
  return null;
}

export async function uploadDeductionFile(file: File): Promise<{ file_url: string; file_name: string }> {
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is over 10 MB`);
  const supabase = createBrowserClient();
  const ext = file.name.split(".").pop() ?? "bin";
  const path = `deduction-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const { error } = await supabase.storage.from("vendor-invoices").upload(path, file);
  if (error) throw new Error(`Upload of ${file.name} failed: ${error.message}`);
  const { data } = supabase.storage.from("vendor-invoices").getPublicUrl(path);
  return { file_url: data.publicUrl, file_name: file.name };
}

/** Uploads every draft's files and returns the payload the bills API takes. Throws on a failed upload. */
export async function draftsToPayload(drafts: DeductionDraft[]): Promise<NewDeductionPayload[]> {
  const out: NewDeductionPayload[] = [];
  for (const d of drafts) {
    const files: NewDeductionPayload["files"] = [];
    if (d.creditNoteFile) files.push({ ...(await uploadDeductionFile(d.creditNoteFile)), file_role: "credit_note" });
    for (const f of d.proofFiles) files.push({ ...(await uploadDeductionFile(f)), file_role: "proof" });
    out.push({
      kind: d.kind,
      reason: d.reason,
      description: d.description.trim(),
      claimed_amount: parseFloat(d.amount),
      claimed_gst: d.kind === "damage_recovery" ? 0 : parseFloat(d.gst) || 0,
      credit_note_number: d.creditNoteNumber.trim() || null,
      credit_note_date: d.creditNoteDate || null,
      files,
    });
  }
  return out;
}

interface Props {
  drafts: DeductionDraft[];
  onChange: (next: DeductionDraft[]) => void;
  /** Bill GST as a percentage of the pre-GST amount, to prefill GST on a credit note. 0 when unknown. */
  gstRatePercent: number;
  /** Bill amount before GST and its GST, for the summary. */
  billTotal: number;
  billGst: number;
  /** Deductions already accepted on this bill (the Add dialog on an existing bill), so the net shown is true. */
  alreadyDeducted?: number;
  /** One claim only (the Add dialog on an existing bill): no Remove, no second claim. */
  single?: boolean;
}

export function BillDeductionsEditor({ drafts, onChange, gstRatePercent, billTotal, billGst, alreadyDeducted = 0, single }: Props) {
  const update = (key: string, patch: Partial<DeductionDraft>) =>
    onChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  const claimedGross = drafts.reduce((s, d) => {
    const a = parseFloat(d.amount) || 0;
    const g = d.kind === "damage_recovery" ? 0 : parseFloat(d.gst) || 0;
    return s + a + g;
  }, 0);
  const gross = billTotal + billGst - alreadyDeducted;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Use this when the vendor owes money back: defective material, damage to our property, or an agreed discount.
        It lowers what we owe; it is not a payment hold. The approver decides each one.
      </p>

      {drafts.map((d) => {
        const problem = draftProblem(d);
        return (
          <div key={d.key} className="space-y-3 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">{BILL_DEDUCTION_KIND_LABELS[d.kind]}</span>
              {!single && (
                <Button type="button" variant="ghost" size="sm" className="h-7 text-red-600" onClick={() => onChange(drafts.filter((x) => x.key !== d.key))}>
                  <X className="mr-1 h-3.5 w-3.5" /> Remove
                </Button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Type</Label>
                <select
                  className={selectClass}
                  value={d.kind}
                  onChange={(e) => {
                    const kind = e.target.value as BillDeductionKind;
                    update(d.key, { kind, ...(kind === "damage_recovery" ? { gst: "", gstTouched: true } : {}) });
                  }}
                >
                  {BILL_DEDUCTION_KINDS.map((k) => (
                    <option key={k} value={k}>{BILL_DEDUCTION_KIND_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Reason</Label>
                <select className={selectClass} value={d.reason} onChange={(e) => update(d.key, { reason: e.target.value as BillDeductionReason })}>
                  {BILL_DEDUCTION_REASONS.map((r) => (
                    <option key={r} value={r}>{BILL_DEDUCTION_REASON_LABELS[r]}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Amount before GST (₹)</Label>
                <Input
                  type="number" min="0.01" step="0.01" placeholder="0.00" value={d.amount}
                  onChange={(e) => {
                    const amount = e.target.value;
                    update(d.key, {
                      amount,
                      ...(!d.gstTouched && d.kind !== "damage_recovery"
                        ? { gst: gstRatePercent > 0 && parseFloat(amount) > 0 ? String(defaultDeductionGst(d.kind, parseFloat(amount), gstRatePercent)) : "" }
                        : {}),
                    });
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label>GST on it (₹)</Label>
                <Input
                  type="number" min="0" step="0.01" placeholder="0.00"
                  disabled={d.kind === "damage_recovery"}
                  value={d.kind === "damage_recovery" ? "" : d.gst}
                  onChange={(e) => update(d.key, { gst: e.target.value, gstTouched: true })}
                />
                {d.kind === "damage_recovery" && <p className="text-xs text-muted-foreground">A damage recovery isn&apos;t a supply, so no GST.</p>}
              </div>
              {d.kind === "credit_note" && (
                <>
                  <div className="space-y-1.5">
                    <Label>Vendor credit note no.</Label>
                    <Input value={d.creditNoteNumber} onChange={(e) => update(d.key, { creditNoteNumber: e.target.value })} placeholder="e.g. CN/0087" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Credit note date</Label>
                    <Input type="date" value={d.creditNoteDate} onChange={(e) => update(d.key, { creditNoteDate: e.target.value })} />
                  </div>
                </>
              )}
            </div>
            <div className="space-y-1.5">
              <Label>What happened</Label>
              <Textarea rows={2} value={d.description} onChange={(e) => update(d.key, { description: e.target.value })} placeholder="e.g. Unit 2 delivered with a dented compressor casing" />
            </div>
            <div className="space-y-2">
              {d.kind === "credit_note" && (
                <FileRow
                  label="Vendor credit note (PDF or image)"
                  files={d.creditNoteFile ? [d.creditNoteFile] : []}
                  multiple={false}
                  onAdd={(f) => update(d.key, { creditNoteFile: f[0] ?? null })}
                  onRemove={() => update(d.key, { creditNoteFile: null })}
                />
              )}
              <FileRow
                label="Proof (photos, estimates, emails)"
                files={d.proofFiles}
                multiple
                onAdd={(f) => update(d.key, { proofFiles: [...d.proofFiles, ...f].slice(0, 8) })}
                onRemove={(i) => update(d.key, { proofFiles: d.proofFiles.filter((_, idx) => idx !== i) })}
              />
              {d.kind !== "credit_note" && d.proofFiles.length === 0 && (
                <p className="text-xs text-amber-700">No proof attached yet. The approver will see this flagged &ldquo;no proof&rdquo;; you can add proof later.</p>
              )}
            </div>
            {problem && (d.amount || d.description) && <p className="text-xs text-red-600">{problem}</p>}
          </div>
        );
      })}

      {!single && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...drafts, newDeductionDraft()])}>
          <Plus className="mr-1 h-4 w-4" /> Add a deduction
        </Button>
      )}

      {drafts.length > 0 && gross > 0 && (
        <div className="ml-auto max-w-xs space-y-1 rounded-md border bg-white p-3 text-sm">
          <div className="flex justify-between"><span className="text-muted-foreground">{alreadyDeducted > 0 ? "Payable after accepted deductions" : "Invoice incl. GST"}</span><span>{formatCurrency(gross)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Deductions claimed</span><span>− {formatCurrency(claimedGross)}</span></div>
          <div className="flex justify-between border-t pt-1 font-semibold"><span>Net if all accepted</span><span>{formatCurrency(Math.max(0, gross - claimedGross))}</span></div>
          <p className="text-xs text-muted-foreground">Nothing is deducted until the approver accepts it.</p>
        </div>
      )}
    </div>
  );
}

function FileRow({
  label, files, multiple, onAdd, onRemove,
}: {
  label: string;
  files: File[];
  multiple: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (index: number) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}:</span>
      {files.map((f, i) => (
        <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded border bg-white px-2 py-0.5 text-xs">
          <Paperclip className="h-3 w-3" /> {f.name}
          <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(i)}><X className="h-3 w-3" /></button>
        </span>
      ))}
      <input
        ref={ref} type="file" className="hidden" multiple={multiple} accept=".pdf,.jpg,.jpeg,.png,.webp"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          const tooBig = picked.find((f) => f.size > MAX_FILE_BYTES);
          if (tooBig) toast.error(`${tooBig.name} is over 10 MB`);
          onAdd(picked.filter((f) => f.size <= MAX_FILE_BYTES));
          e.target.value = "";
        }}
      />
      {(multiple || files.length === 0) && (
        <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => ref.current?.click()}>
          + Add file
        </Button>
      )}
    </div>
  );
}
