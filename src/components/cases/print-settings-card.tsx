"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  PRINT_FORMATS, PRINT_FORMAT_LABELS, checkAgreementDates, needsStampDate, todayInIndia, type PrintFormat,
} from "@/lib/agreement-dates";

interface Props {
  caseId: string;
  agreementId: string;
  savedFormat: PrintFormat | null;
  savedStampIssueDate?: string | null;
  savedExecutionDate?: string | null;
  startDate?: string | null;
  /** Signed or out for e-signing: shown, not editable. */
  locked: boolean;
  onSaved: () => void;
}

export function PrintSettingsCard(props: Props) {
  const { caseId, agreementId, locked, onSaved } = props;
  const [format, setFormat] = useState<string>(props.savedFormat ?? "");
  const [issued, setIssued] = useState(props.savedStampIssueDate ?? "");
  const [executed, setExecuted] = useState(props.savedExecutionDate ?? "");
  const [saving, setSaving] = useState(false);

  const executionShown = executed || (format === "a4" ? todayInIndia() : "");
  const check = checkAgreementDates({ format, stampIssueDate: issued, executionDate: executionShown, startDate: props.startDate });
  // "Enter both dates" is a prompt, not a mistake; only a wrong order is shown in red.
  const wrongOrder = needsStampDate(format) && !!issued && !!executed && !!check.error;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/leave-license/print-settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agreement_id: agreementId, print_format: format, stamp_issue_date: issued, execution_date: executionShown }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not save");
      toast.success("Saved. The agreement now carries this date.");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-md border p-3 text-sm">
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
      </div>
      {wrongOrder && <p className="mt-2 text-xs text-red-600">{check.error}</p>}
      {check.warning && <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-900">{check.warning}</p>}
      {!props.savedFormat && !locked && (
        <p className="mt-2 text-xs text-muted-foreground">Needed before this agreement can be stamped or e-signed.</p>
      )}
      {!locked && (
        <Button size="sm" variant="outline" className="mt-3" onClick={save} disabled={saving || !format || !!check.error}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Save printing and dates
        </Button>
      )}
    </div>
  );
}
