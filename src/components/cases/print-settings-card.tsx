"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { EstampCertificateUpload } from "@/components/cases/estamp-certificate-upload";
import {
  PRINT_FORMATS, PRINT_FORMAT_LABELS, checkAgreementDates, needsStampDate, todayInIndia, type PrintFormat,
} from "@/lib/agreement-dates";
import {
  DEFAULT_STAMP_START_MM, MAX_STAMP_START_MM, MIN_STAMP_START_MM, STAMP_PAPER_SIZES, STAMP_PAPER_SIZE_LABELS,
} from "@/lib/stamp-paper";

interface Props {
  caseId: string;
  agreementId: string;
  savedFormat: PrintFormat | null;
  savedStampIssueDate?: string | null;
  savedExecutionDate?: string | null;
  startDate?: string | null;
  savedPaperSize?: string | null;
  savedStartMm?: number | null;
  certificateDocumentId?: string | null;
  certificateNumber?: string | null;
  /** Signed or out for e-signing: shown, not editable. */
  locked: boolean;
  onSaved: () => void;
}

export function PrintSettingsCard(props: Props) {
  const { caseId, agreementId, locked, onSaved } = props;
  const [format, setFormat] = useState<string>(props.savedFormat ?? "");
  const [issued, setIssued] = useState(props.savedStampIssueDate ?? "");
  const [executed, setExecuted] = useState(props.savedExecutionDate ?? "");
  const savedValidFrom = props.startDate?.slice(0, 10) ?? "";
  const [validFrom, setValidFrom] = useState(savedValidFrom);
  const [paper, setPaper] = useState<string>(props.savedPaperSize ?? "a4");
  const [startMm, setStartMm] = useState(String(props.savedStartMm ?? DEFAULT_STAMP_START_MM));
  const [saving, setSaving] = useState(false);
  const startValid = Number(startMm) >= MIN_STAMP_START_MM && Number(startMm) <= MAX_STAMP_START_MM;

  const executionShown = executed || (format === "a4" ? todayInIndia() : "");
  const check = checkAgreementDates({ format, stampIssueDate: issued, executionDate: executionShown, startDate: validFrom });
  // "Enter both dates" is a prompt, not a mistake; only a wrong order is shown in red.
  const wrongOrder = needsStampDate(format) && !!issued && !!executed && !!check.error;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/leave-license/print-settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agreement_id: agreementId, print_format: format, stamp_issue_date: issued, execution_date: executionShown,
          // Only when changed: it moves the case's own start date.
          ...(validFrom && validFrom !== savedValidFrom ? { valid_from: validFrom } : {}),
          ...(format === "stamp" ? { stamp_paper_size: paper, stamp_start_mm: Number(startMm) } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not save");
      toast.success("Saved. The agreement now carries these dates.");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div id="printing-and-dates" className="rounded-md border p-3 text-sm">
      <p className="mb-2 font-medium">Printing and dates</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label>Print on</Label>
          <Select value={format} onValueChange={setFormat} disabled={locked}>
            <SelectTrigger aria-label="Print on"><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>
              {PRINT_FORMATS.map((f) => <SelectItem key={f} value={f}>{PRINT_FORMAT_LABELS[f]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {needsStampDate(format) && (
          <div className="space-y-1">
            <Label htmlFor="stamp-issue-date">Stamp issue date</Label>
            <Input id="stamp-issue-date" type="date" value={issued} onChange={(e) => setIssued(e.target.value)} disabled={locked} />
          </div>
        )}
        {format && (
          <div className="space-y-1">
            <Label htmlFor="execution-date">Execution date</Label>
            <Input id="execution-date" type="date" value={executionShown} onChange={(e) => setExecuted(e.target.value)} disabled={locked} />
          </div>
        )}
        {format && (
          <div className="space-y-1">
            <Label htmlFor="valid-from">Valid from</Label>
            <Input id="valid-from" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} disabled={locked} />
            {validFrom !== savedValidFrom && (
              <p className="text-xs text-muted-foreground">Saving also moves the case&apos;s start and end dates.</p>
            )}
          </div>
        )}
      </div>
      {format === "stamp" && (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <Label>Stamp paper size</Label>
            <Select value={paper} onValueChange={setPaper} disabled={locked}>
              <SelectTrigger aria-label="Stamp paper size"><SelectValue /></SelectTrigger>
              <SelectContent>
                {STAMP_PAPER_SIZES.map((p) => <SelectItem key={p} value={p}>{STAMP_PAPER_SIZE_LABELS[p]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="stamp-start">Start printing at (mm from top)</Label>
            <Input id="stamp-start" type="number" min={MIN_STAMP_START_MM} max={MAX_STAMP_START_MM} value={startMm}
              onChange={(e) => setStartMm(e.target.value)} disabled={locked} />
          </div>
          <div className="flex items-end">
            {startValid && (
              <a className="text-sm underline" target="_blank" rel="noopener noreferrer"
                href={`/api/cases/${caseId}/leave-license/stamp-test-sheet?paper=${paper}&start=${Number(startMm)}`}>
                Print a test sheet
              </a>
            )}
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-3">
            Page 1 goes on the stamp paper, in black with no letterhead. The other pages print on plain A4.
          </p>
        </div>
      )}
      {wrongOrder && <p className="mt-2 text-xs text-red-600">{check.error}</p>}
      {check.warning && <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-900">{check.warning}</p>}
      {!props.savedFormat && !locked && (
        <p className="mt-2 text-xs text-muted-foreground">Needed before this agreement can be stamped or e-signed.</p>
      )}
      {!locked && (
        <Button size="sm" variant="outline" className="mt-3" onClick={save} disabled={saving || !format || !!check.error || (format === "stamp" && !startValid)}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Save printing and dates
        </Button>
      )}
      {/* Offered once e-stamp is saved: the upload is refused until then. */}
      {format === "estamp" && props.savedFormat === "estamp" && (
        <EstampCertificateUpload
          caseId={caseId}
          agreementId={agreementId}
          documentId={props.certificateDocumentId ?? null}
          certificateNumber={props.certificateNumber ?? null}
          locked={locked}
          onSaved={onSaved}
        />
      )}
      {format === "estamp" && props.savedFormat !== "estamp" && (
        <p className="mt-2 text-xs text-muted-foreground">Save printing and dates, then upload the certificate here.</p>
      )}
    </div>
  );
}
